//! Typed HTTP client plus daemon discovery and startup.
//!
//! [`LightflowClient::ensure_daemon`] reuses a healthy daemon for the data dir
//! when one is running and otherwise spawns a detached child in its own process
//! group, redirecting output to `<data_dir>/daemon.log`.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use reqwest::header::CONTENT_TYPE;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use url::Url;

use crate::config::{Config, RuntimeFile};
use crate::error::ValidationError;
use crate::http::dto::{Health, ShutdownResponse};
use crate::model::run::{RunDetail, RunFilter, RunSummary, StartRunRequest};
use crate::model::task::{
    CompleteTaskRequest, CompleteTaskResult, TaskDetail, TaskFilter, TaskSummary,
};
use crate::model::workflow::{
    DefineResult, WorkflowDetail, WorkflowSummary, WorkflowVersionDetail,
};

pub const DEFAULT_START_TIMEOUT: Duration = Duration::from_secs(10);
const POLL_INTERVAL: Duration = Duration::from_millis(50);
const LOG_TAIL_BYTES: u64 = 8 * 1024;
const BINARY_NAME: &str = if cfg!(windows) {
    "lightflow.exe"
} else {
    "lightflow"
};

/// Options for [`LightflowClient::ensure_daemon`]. Missing values fall back to
/// the same defaults and environment variables as the daemon itself.
#[derive(Debug, Clone, Default)]
pub struct DaemonOptions {
    pub data_dir: Option<PathBuf>,
    pub port: Option<u16>,
    pub binary: Option<PathBuf>,
    pub start_timeout: Option<Duration>,
}

#[derive(Debug, thiserror::Error)]
pub enum ClientError {
    #[error("invalid base URL `{base_url}`: {message}")]
    InvalidBaseUrl { base_url: String, message: String },

    #[error("failed to build HTTP client: {source}")]
    HttpClient {
        #[source]
        source: reqwest::Error,
    },

    #[error("HTTP request to {url} failed: {source}")]
    Transport {
        url: String,
        #[source]
        source: reqwest::Error,
    },

    #[error("API error {status} ({code}): {message}")]
    Api {
        status: u16,
        code: String,
        message: String,
        details: Vec<ValidationError>,
    },

    #[error("failed to decode response from {url}: {source}")]
    Decode {
        url: String,
        #[source]
        source: serde_json::Error,
    },

    #[error("configuration error: {message}")]
    Config { message: String },

    #[error(
        "lightflow binary not found (checked LIGHTFLOW_BIN, the current \
             executable's directory, and PATH)"
    )]
    BinaryNotFound,

    #[error("configured lightflow binary does not exist or is not a file: {path}")]
    InvalidBinary { path: PathBuf },

    #[error("failed to spawn `{binary}`: {source}")]
    Spawn {
        binary: PathBuf,
        #[source]
        source: std::io::Error,
    },

    #[error("daemon failed to start: {message}\n{log_tail}")]
    DaemonStart { message: String, log_tail: String },

    #[error(transparent)]
    Io(#[from] std::io::Error),
}

/// Typed client for one daemon base URL.
#[derive(Debug, Clone)]
pub struct LightflowClient {
    base: Url,
    http: reqwest::Client,
}

impl LightflowClient {
    pub fn connect(base_url: impl Into<String>) -> Result<Self, ClientError> {
        let raw = base_url.into();
        let trimmed = raw.trim().trim_end_matches('/');
        if trimmed.is_empty() {
            return Err(ClientError::InvalidBaseUrl {
                base_url: raw,
                message: "base URL must not be empty".to_string(),
            });
        }
        let base = Url::parse(trimmed).map_err(|error| ClientError::InvalidBaseUrl {
            base_url: raw.clone(),
            message: error.to_string(),
        })?;
        if !matches!(base.scheme(), "http" | "https") || base.host().is_none() {
            return Err(ClientError::InvalidBaseUrl {
                base_url: raw,
                message: "expected an http(s) URL with a host".to_string(),
            });
        }
        let http = reqwest::Client::builder()
            .no_proxy()
            .build()
            .map_err(|source| ClientError::HttpClient { source })?;
        Ok(Self { base, http })
    }

    pub fn base_url(&self) -> &str {
        self.base.as_str()
    }

    /// Reuse a healthy daemon for the resolved data dir, or spawn one and wait
    /// for its runtime file and `/api/health`.
    pub async fn ensure_daemon(options: DaemonOptions) -> Result<Self, ClientError> {
        let config = Config::resolve(options.data_dir.clone(), options.port).map_err(|error| {
            ClientError::Config {
                message: error.to_string(),
            }
        })?;

        if let Some(client) = connect_if_healthy(&config).await {
            tracing::debug!(url = client.base_url(), "reusing running daemon");
            return Ok(client);
        }

        let binary = resolve_binary(options.binary.as_deref())?;
        let timeout = options.start_timeout.unwrap_or(DEFAULT_START_TIMEOUT);
        config
            .create_data_dir()
            .map_err(|error| ClientError::Config {
                message: error.to_string(),
            })?;

        let log_path = config.log_path();
        let log = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)?;
        let stdout = log.try_clone()?;

        let mut command = Command::new(&binary);
        command
            .arg("serve")
            .arg("--data-dir")
            .arg(config.data_dir())
            .arg("--port")
            .arg(config.port().to_string())
            .stdin(Stdio::null())
            .stdout(Stdio::from(stdout))
            .stderr(Stdio::from(log));
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            // Detach the daemon from the caller's process group so it survives
            // the shell or CLI process exiting.
            command.process_group(0);
        }

        tracing::info!(
            binary = %binary.display(),
            port = config.port(),
            data_dir = %config.data_dir().display(),
            "starting lightflow daemon"
        );
        let mut child = command.spawn().map_err(|source| ClientError::Spawn {
            binary: binary.clone(),
            source,
        })?;
        let pid = child.id();
        let deadline = tokio::time::Instant::now() + timeout;

        loop {
            if let Some(status) = child.try_wait()? {
                let _ = RuntimeFile::remove_if_pid(&config.runtime_path(), pid);
                return Err(daemon_start_error(
                    &config,
                    Some(pid),
                    format!("process exited with {status}"),
                ));
            }
            if let Some(client) = connect_if_healthy(&config).await {
                tracing::info!(url = client.base_url(), "lightflow daemon is healthy");
                return Ok(client);
            }
            if tokio::time::Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                let _ = RuntimeFile::remove_if_pid(&config.runtime_path(), pid);
                return Err(daemon_start_error(
                    &config,
                    Some(pid),
                    format!("did not become healthy within {} ms", timeout.as_millis()),
                ));
            }
            tokio::time::sleep(POLL_INTERVAL).await;
        }
    }

    pub async fn daemon_status(&self) -> Result<Health, ClientError> {
        let url = self.endpoint(&["api", "health"], &[])?;
        self.send(self.http.get(url)).await
    }

    pub async fn shutdown_daemon(&self) -> Result<(), ClientError> {
        let url = self.endpoint(&["api", "shutdown"], &[])?;
        let _: ShutdownResponse = self.send(self.http.post(url)).await?;
        Ok(())
    }

    pub async fn list_workflows(&self) -> Result<Vec<WorkflowSummary>, ClientError> {
        let url = self.endpoint(&["api", "workflows"], &[])?;
        self.send(self.http.get(url)).await
    }

    pub async fn define_workflow(&self, yaml: &str) -> Result<DefineResult, ClientError> {
        let url = self.endpoint(&["api", "workflows"], &[])?;
        self.send(
            self.http
                .post(url)
                .header(CONTENT_TYPE, "application/yaml")
                .body(yaml.to_string()),
        )
        .await
    }

    pub async fn get_workflow(&self, name: &str) -> Result<WorkflowDetail, ClientError> {
        let url = self.endpoint(&["api", "workflows", name], &[])?;
        self.send(self.http.get(url)).await
    }

    pub async fn get_workflow_version(
        &self,
        name: &str,
        version: u32,
    ) -> Result<WorkflowVersionDetail, ClientError> {
        let version = version.to_string();
        let url = self.endpoint(
            &["api", "workflows", name, "versions", version.as_str()],
            &[],
        )?;
        self.send(self.http.get(url)).await
    }

    pub async fn start_run(
        &self,
        name: &str,
        request: StartRunRequest,
    ) -> Result<RunSummary, ClientError> {
        let url = self.endpoint(&["api", "workflows", name, "runs"], &[])?;
        self.send(self.http.post(url).json(&request)).await
    }

    pub async fn list_runs(&self, filter: RunFilter) -> Result<Vec<RunSummary>, ClientError> {
        let mut query: Vec<(&str, String)> = Vec::new();
        if let Some(workflow) = &filter.workflow {
            query.push(("workflow", workflow.clone()));
        }
        if let Some(status) = filter.status {
            query.push(("status", status.as_str().to_string()));
        }
        if filter.limit > 0 {
            query.push(("limit", filter.limit.to_string()));
        }
        if filter.offset > 0 {
            query.push(("offset", filter.offset.to_string()));
        }
        let url = self.endpoint(&["api", "runs"], &query)?;
        self.send(self.http.get(url)).await
    }

    pub async fn get_run(&self, id: &str) -> Result<RunDetail, ClientError> {
        let url = self.endpoint(&["api", "runs", id], &[])?;
        self.send(self.http.get(url)).await
    }

    pub async fn cancel_run(&self, id: &str) -> Result<RunSummary, ClientError> {
        let url = self.endpoint(&["api", "runs", id, "cancel"], &[])?;
        self.send(self.http.post(url)).await
    }

    pub async fn list_tasks(&self, filter: TaskFilter) -> Result<Vec<TaskSummary>, ClientError> {
        let mut query: Vec<(&str, String)> = Vec::new();
        if let Some(workflow) = &filter.workflow {
            query.push(("workflow", workflow.clone()));
        }
        if let Some(run_id) = &filter.run_id {
            query.push(("run_id", run_id.clone()));
        }
        if filter.limit > 0 {
            query.push(("limit", filter.limit.to_string()));
        }
        if filter.offset > 0 {
            query.push(("offset", filter.offset.to_string()));
        }
        let url = self.endpoint(&["api", "tasks"], &query)?;
        self.send(self.http.get(url)).await
    }

    pub async fn get_task(&self, id: &str) -> Result<TaskDetail, ClientError> {
        let url = self.endpoint(&["api", "tasks", id], &[])?;
        self.send(self.http.get(url)).await
    }

    pub async fn complete_task(
        &self,
        id: &str,
        request: CompleteTaskRequest,
    ) -> Result<CompleteTaskResult, ClientError> {
        let url = self.endpoint(&["api", "tasks", id, "complete"], &[])?;
        self.send(self.http.post(url).json(&request)).await
    }

    fn endpoint(&self, segments: &[&str], query: &[(&str, String)]) -> Result<Url, ClientError> {
        let mut url = self.base.clone();
        {
            let mut path = url
                .path_segments_mut()
                .map_err(|_| ClientError::InvalidBaseUrl {
                    base_url: self.base.to_string(),
                    message: "base URL cannot have path segments".to_string(),
                })?;
            path.pop_if_empty();
            for segment in segments {
                path.push(segment);
            }
        }
        if !query.is_empty() {
            let mut pairs = url.query_pairs_mut();
            for (key, value) in query {
                pairs.append_pair(key, value);
            }
        }
        Ok(url)
    }

    async fn send<T: DeserializeOwned>(
        &self,
        request: reqwest::RequestBuilder,
    ) -> Result<T, ClientError> {
        let request = request.build().map_err(|source| ClientError::Transport {
            url: self.base.to_string(),
            source,
        })?;
        let url = request.url().to_string();
        let response =
            self.http
                .execute(request)
                .await
                .map_err(|source| ClientError::Transport {
                    url: url.clone(),
                    source,
                })?;
        let status = response.status();
        let bytes = response
            .bytes()
            .await
            .map_err(|source| ClientError::Transport {
                url: url.clone(),
                source,
            })?;
        if !status.is_success() {
            return Err(api_error(status.as_u16(), &url, &bytes));
        }
        serde_json::from_slice(&bytes).map_err(|source| ClientError::Decode { url, source })
    }
}

#[derive(Debug, Deserialize)]
struct ErrorEnvelope {
    error: ErrorBody,
}

#[derive(Debug, Deserialize)]
struct ErrorBody {
    code: String,
    message: String,
    #[serde(default)]
    details: Option<Vec<ValidationError>>,
}

fn api_error(status: u16, url: &str, body: &[u8]) -> ClientError {
    match serde_json::from_slice::<ErrorEnvelope>(body) {
        Ok(ErrorEnvelope { error }) => ClientError::Api {
            status,
            code: error.code,
            message: error.message,
            details: error.details.unwrap_or_default(),
        },
        Err(_) => {
            let text = String::from_utf8_lossy(body);
            let preview: String = text.chars().take(500).collect();
            ClientError::Api {
                status,
                code: "http_error".to_string(),
                message: format!("unexpected response from {url}: {preview}"),
                details: Vec::new(),
            }
        }
    }
}

/// Read the runtime file and confirm the daemon at that address is healthy and
/// serves the same data dir.
async fn connect_if_healthy(config: &Config) -> Option<LightflowClient> {
    let runtime = RuntimeFile::read(&config.runtime_path()).ok().flatten()?;
    let client = LightflowClient::connect(runtime.base_url()).ok()?;
    let health = client.daemon_status().await.ok()?;
    if health.data_dir == config.data_dir().display().to_string() {
        Some(client)
    } else {
        None
    }
}

fn resolve_binary(explicit: Option<&Path>) -> Result<PathBuf, ClientError> {
    if let Some(path) = explicit {
        return if path.is_file() {
            Ok(path.to_path_buf())
        } else {
            Err(ClientError::InvalidBinary {
                path: path.to_path_buf(),
            })
        };
    }
    if let Some(raw) = std::env::var_os("LIGHTFLOW_BIN") {
        let path = PathBuf::from(raw);
        return if path.is_file() {
            Ok(path)
        } else {
            Err(ClientError::InvalidBinary { path })
        };
    }
    if let Ok(current) = std::env::current_exe() {
        if let Some(parent) = current.parent() {
            let candidate = parent.join(BINARY_NAME);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }
    if let Some(paths) = std::env::var_os("PATH") {
        for directory in std::env::split_paths(&paths) {
            let candidate = directory.join(BINARY_NAME);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }
    Err(ClientError::BinaryNotFound)
}

fn daemon_start_error(config: &Config, pid: Option<u32>, message: String) -> ClientError {
    let log_path = config.log_path();
    let pid = pid.map(|pid| format!("pid {pid}: ")).unwrap_or_default();
    ClientError::DaemonStart {
        message: format!("{pid}{message}"),
        log_tail: format!(
            "--- tail of {} ---\n{}",
            log_path.display(),
            read_log_tail(&log_path)
        ),
    }
}

fn read_log_tail(path: &Path) -> String {
    use std::io::{Read, Seek, SeekFrom};

    let read = || -> std::io::Result<String> {
        let mut file = std::fs::File::open(path)?;
        let length = file.metadata()?.len();
        file.seek(SeekFrom::Start(length.saturating_sub(LOG_TAIL_BYTES)))?;
        let mut buffer = Vec::new();
        file.read_to_end(&mut buffer)?;
        Ok(String::from_utf8_lossy(&buffer).into_owned())
    };

    match read() {
        Ok(text) if text.is_empty() => "(log is empty)".to_string(),
        Ok(text) => text,
        Err(error) => format!("(failed to read log: {error})"),
    }
}

//! Static configuration: data dir, fixed host, port, and derived file paths.
//!
//! Precedence for every value is: explicit flag/argument, then environment
//! variable, then the built-in default.

use std::path::{Path, PathBuf};

use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};

use crate::error::AppError;

pub const DEFAULT_PORT: u16 = 8787;
pub const HOST: &str = "127.0.0.1";
pub const DEFAULT_DATA_DIR_NAME: &str = ".lightflow";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    data_dir: PathBuf,
    port: u16,
}

impl Config {
    /// Resolve configuration. `data_dir` and `port` are the resolved CLI flags
    /// (if any); environment variables are consulted when they are absent.
    pub fn resolve(data_dir: Option<PathBuf>, port: Option<u16>) -> Result<Self, AppError> {
        let data_dir = match data_dir {
            Some(path) => validate_data_dir(path)?,
            None => match std::env::var_os("LIGHTFLOW_HOME") {
                Some(value) => {
                    let path = PathBuf::from(&value);
                    if value.is_empty() {
                        return Err(AppError::Config {
                            message: "LIGHTFLOW_HOME must not be empty".to_string(),
                        });
                    }
                    validate_data_dir(path)?
                }
                None => default_data_dir()?,
            },
        };

        let port = match port {
            Some(port) => port,
            None => match std::env::var_os("LIGHTFLOW_PORT") {
                Some(value) => {
                    let raw = value.to_str().ok_or_else(|| AppError::Config {
                        message: "LIGHTFLOW_PORT must be valid UTF-8".to_string(),
                    })?;
                    raw.parse::<u16>().map_err(|_| AppError::Config {
                        message: format!(
                            "LIGHTFLOW_PORT must be an integer between 0 and 65535, got {raw:?}"
                        ),
                    })?
                }
                None => DEFAULT_PORT,
            },
        };

        Ok(Self { data_dir, port })
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn host(&self) -> &'static str {
        HOST
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn db_path(&self) -> PathBuf {
        self.data_dir.join("lightflow.db")
    }

    /// The daemon runtime file (`daemon.json`).
    pub fn runtime_path(&self) -> PathBuf {
        self.data_dir.join("daemon.json")
    }

    pub fn lock_path(&self) -> PathBuf {
        self.data_dir.join("daemon.lock")
    }

    pub fn log_path(&self) -> PathBuf {
        self.data_dir.join("daemon.log")
    }

    /// Create the data directory if it does not exist yet.
    pub fn create_data_dir(&self) -> Result<(), AppError> {
        std::fs::create_dir_all(&self.data_dir)?;
        Ok(())
    }
}

fn default_data_dir() -> Result<PathBuf, AppError> {
    let home = dirs::home_dir().ok_or_else(|| AppError::Config {
        message: "cannot determine the home directory; set LIGHTFLOW_HOME".to_string(),
    })?;
    Ok(home.join(DEFAULT_DATA_DIR_NAME))
}

fn validate_data_dir(path: PathBuf) -> Result<PathBuf, AppError> {
    if path.as_os_str().is_empty() {
        return Err(AppError::Config {
            message: "data dir must not be empty".to_string(),
        });
    }
    Ok(path)
}

/// Contents of `daemon.json`. Written by the daemon after a successful bind
/// and used by clients/CLIs to discover a running instance.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RuntimeFile {
    pub pid: u32,
    pub host: String,
    pub port: u16,
    pub version: String,
    pub started_at: String,
    pub data_dir: String,
}

impl RuntimeFile {
    pub fn new(config: &Config, port: u16) -> Self {
        Self {
            pid: std::process::id(),
            host: HOST.to_string(),
            port,
            version: env!("CARGO_PKG_VERSION").to_string(),
            started_at: Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
            data_dir: config.data_dir().display().to_string(),
        }
    }

    pub fn base_url(&self) -> String {
        format!("http://{}:{}", self.host, self.port)
    }

    /// Read and parse a runtime file. Returns `Ok(None)` when the file does
    /// not exist (for example after a clean shutdown).
    pub fn read(path: &Path) -> Result<Option<Self>, AppError> {
        match std::fs::read(path) {
            Ok(bytes) => {
                serde_json::from_slice(&bytes)
                    .map(Some)
                    .map_err(|error| AppError::Config {
                        message: format!("invalid runtime file {}: {error}", path.display()),
                    })
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    /// Atomically replace `path` with this runtime file (`tmp` + rename).
    pub fn write_atomic(&self, path: &Path) -> Result<(), AppError> {
        let bytes = serde_json::to_vec(self).map_err(|error| {
            AppError::internal(format!("failed to encode runtime file: {error}"))
        })?;
        let tmp = tmp_path(path);
        std::fs::write(&tmp, bytes)?;
        std::fs::rename(&tmp, path)?;
        Ok(())
    }

    /// Remove `path` only when it still describes `pid`. Used on graceful
    /// shutdown so a newer daemon's runtime file is never deleted.
    pub fn remove_if_pid(path: &Path, pid: u32) -> Result<bool, AppError> {
        match Self::read(path)? {
            Some(runtime) if runtime.pid == pid => {
                std::fs::remove_file(path)?;
                Ok(true)
            }
            _ => Ok(false),
        }
    }
}

fn tmp_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().map(ToOwned::to_owned).unwrap_or_default();
    name.push(".tmp");
    path.with_file_name(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_values_and_paths() {
        let config = Config::resolve(Some(PathBuf::from("/tmp/lightflow-test")), Some(0))
            .expect("config resolves");
        assert_eq!(config.data_dir(), Path::new("/tmp/lightflow-test"));
        assert_eq!(config.port(), 0);
        assert_eq!(config.host(), HOST);
        assert_eq!(
            config.db_path(),
            PathBuf::from("/tmp/lightflow-test/lightflow.db")
        );
        assert_eq!(
            config.runtime_path(),
            PathBuf::from("/tmp/lightflow-test/daemon.json")
        );
        assert_eq!(
            config.lock_path(),
            PathBuf::from("/tmp/lightflow-test/daemon.lock")
        );
        assert_eq!(
            config.log_path(),
            PathBuf::from("/tmp/lightflow-test/daemon.log")
        );
    }

    #[test]
    fn runtime_file_contains_process_info() {
        let config =
            Config::resolve(Some(PathBuf::from("/tmp/lightflow-test")), Some(8787)).unwrap();
        let runtime = RuntimeFile::new(&config, 8787);
        assert_eq!(runtime.pid, std::process::id());
        assert_eq!(runtime.host, HOST);
        assert_eq!(runtime.port, 8787);
        assert_eq!(runtime.data_dir, "/tmp/lightflow-test");
        assert_eq!(runtime.base_url(), "http://127.0.0.1:8787");
        assert!(runtime.started_at.ends_with('Z'));
    }
}

//! Command-line interface for the Lightflow daemon (SPEC section 9).
//!
//! Every command except `serve`, `status`, and `stop` talks to the daemon
//! through [`LightflowClient`]; nothing here reimplements HTTP. Output is JSON
//! when `--json` is passed or stdout is not a TTY, and human-readable tables
//! otherwise. Errors always go to stderr, as structured JSON in JSON mode.

use std::collections::BTreeMap;
use std::io::{IsTerminal, Read, Write};
use std::path::PathBuf;
use std::time::Duration;

use anyhow::{anyhow, bail, Context};
use clap::{Parser, Subcommand, ValueEnum};
use serde::Serialize;
use serde_json::{json, Value};

use crate::client::{ClientError, DaemonOptions, LightflowClient};
use crate::config::{Config, RuntimeFile};
use crate::error::AppError;
use crate::model::definition::{NodeType, WorkflowDefinition};
use crate::model::run::{
    NodeStatus, RunDetail, RunFilter, RunNode, RunProgress, RunStatus, RunSummary, StartRunRequest,
};
use crate::model::task::{CompleteTaskRequest, Decision, TaskDetail, TaskFilter};
use crate::model::workflow::{WorkflowDetail, WorkflowVersionDetail};

const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(5);
const SIGTERM_TIMEOUT: Duration = Duration::from_secs(3);
const STOP_POLL_INTERVAL: Duration = Duration::from_millis(100);
const DEFAULT_WATCH_INTERVAL_MS: u64 = 1000;
const MIN_WATCH_INTERVAL_MS: u64 = 100;

/// How command results are written to stdout.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OutputMode {
    Json,
    Table,
}

/// Global options shared by every subcommand.
#[derive(Debug, Parser)]
#[command(
    name = "lightflow",
    version,
    about = "Local YAML DAG workflow daemon",
    after_help = "Output is JSON when --json is set or stdout is not a TTY.\n\
                  Exit codes: 0 success, 1 runtime error, 2 usage error."
)]
pub struct Cli {
    /// Force JSON output (also the default when stdout is not a TTY)
    #[arg(long, global = true)]
    pub json: bool,

    /// Do not auto-start a daemon; connect to a running one
    #[arg(long, global = true)]
    pub no_start: bool,

    /// Data directory for the database, runtime file, lock, and log
    #[arg(long, global = true, value_name = "PATH")]
    pub data_dir: Option<PathBuf>,

    /// Port used when auto-starting the daemon
    #[arg(long, global = true, value_name = "PORT")]
    pub port: Option<u16>,

    #[command(subcommand)]
    pub command: Command,
}

impl Cli {
    pub fn output_mode(&self) -> OutputMode {
        if self.json || !std::io::stdout().is_terminal() {
            OutputMode::Json
        } else {
            OutputMode::Table
        }
    }
}

#[derive(Debug, Subcommand)]
pub enum Command {
    /// Run the daemon in the foreground (logs to stderr)
    Serve,
    /// Show daemon status for the configured data dir
    Status,
    /// Gracefully stop the daemon
    Stop,
    /// Manage workflow definitions
    Workflow {
        #[command(subcommand)]
        command: WorkflowCommand,
    },
    /// Inspect and cancel runs
    Run {
        #[command(subcommand)]
        command: RunCommand,
    },
    /// Inspect and complete agent tasks
    Task {
        #[command(subcommand)]
        command: TaskCommand,
    },
}

#[derive(Debug, Subcommand)]
pub enum WorkflowCommand {
    /// List workflows with their latest version and run counts
    List,
    /// Show one workflow (latest version unless --version is given)
    Show {
        name: String,
        /// Workflow version to show
        #[arg(long, value_name = "N")]
        version: Option<u32>,
        /// Print only the stored YAML
        #[arg(long)]
        yaml: bool,
    },
    /// List every stored version of a workflow
    Versions { name: String },
    /// Define a workflow from a YAML file, or `-` for stdin
    Define {
        #[arg(value_name = "FILE|-")]
        source: String,
    },
    /// Start a run of a workflow
    Run {
        name: String,
        /// Pin a workflow version instead of using the latest
        #[arg(long, value_name = "N")]
        version: Option<u32>,
        /// JSON object input file, or `-` for stdin
        #[arg(long, value_name = "FILE|-")]
        input: Option<String>,
    },
}

#[derive(Debug, Subcommand)]
pub enum RunCommand {
    /// List runs, newest first
    List {
        /// Filter by workflow name
        #[arg(long, value_name = "NAME")]
        workflow: Option<String>,
        /// Filter by run status
        #[arg(long, value_enum, value_name = "STATUS")]
        status: Option<RunStatusArg>,
    },
    /// Show a run with its nodes and events
    Show { run_id: String },
    /// Cancel a running run
    Cancel { run_id: String },
    /// Follow a run as read-only compact NDJSON until it reaches a terminal state
    Watch {
        run_id: String,
        /// Poll interval in milliseconds (min 100)
        #[arg(
            long,
            value_name = "MS",
            default_value_t = DEFAULT_WATCH_INTERVAL_MS,
            value_parser = parse_watch_interval
        )]
        interval_ms: u64,
        /// Do not emit task_waiting for tasks that were already waiting when the watch started; use `task list` to find them
        #[arg(long)]
        skip_initial_waiting: bool,
    },
}

/// Parse `--interval-ms`, rejecting values below the poll floor.
fn parse_watch_interval(raw: &str) -> Result<u64, String> {
    let value: u64 = raw
        .parse()
        .map_err(|_| format!("`{raw}` is not a whole number of milliseconds"))?;
    if value < MIN_WATCH_INTERVAL_MS {
        return Err(format!(
            "interval must be at least {MIN_WATCH_INTERVAL_MS} ms (got {value})"
        ));
    }
    Ok(value)
}

#[derive(Debug, Subcommand)]
pub enum TaskCommand {
    /// List waiting agent tasks, oldest first
    List {
        /// Filter by workflow name
        #[arg(long, value_name = "NAME")]
        workflow: Option<String>,
        /// Filter by run id
        #[arg(long = "run", value_name = "RUN_ID")]
        run_id: Option<String>,
    },
    /// Show a task with instructions, upstream nodes, and reply spec
    Show { task_id: String },
    /// Complete a waiting task with flags or a JSON reply envelope
    Complete {
        task_id: String,
        /// Decision for the task
        #[arg(
            long,
            value_enum,
            value_name = "DECISION",
            required_unless_present = "reply",
            conflicts_with = "reply"
        )]
        decision: Option<DecisionArg>,
        /// Completion summary (trimmed, non-empty)
        #[arg(
            long,
            value_name = "TEXT",
            required_unless_present = "reply",
            conflicts_with = "reply"
        )]
        summary: Option<String>,
        /// JSON object with output fields, or `-` for stdin
        #[arg(long, value_name = "FILE|-", conflicts_with = "reply")]
        output: Option<String>,
        /// Free-form completion text file, or `-` for stdin
        #[arg(long, value_name = "FILE|-", conflicts_with = "reply")]
        content: Option<String>,
        /// Actor name recorded with the completion
        #[arg(long, value_name = "NAME", conflicts_with = "reply")]
        actor: Option<String>,
        /// JSON completion envelope file, or `-` for stdin
        #[arg(
            long,
            value_name = "FILE|-",
            conflicts_with_all = ["decision", "summary", "output", "content", "actor"]
        )]
        reply: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, ValueEnum)]
#[value(rename_all = "snake_case")]
pub enum RunStatusArg {
    Running,
    Succeeded,
    Failed,
    Cancelled,
}

impl From<RunStatusArg> for RunStatus {
    fn from(value: RunStatusArg) -> Self {
        match value {
            RunStatusArg::Running => Self::Running,
            RunStatusArg::Succeeded => Self::Succeeded,
            RunStatusArg::Failed => Self::Failed,
            RunStatusArg::Cancelled => Self::Cancelled,
        }
    }
}

#[derive(Debug, Clone, Copy, ValueEnum)]
#[value(rename_all = "snake_case")]
pub enum DecisionArg {
    Approve,
    Reject,
}

impl From<DecisionArg> for Decision {
    fn from(value: DecisionArg) -> Self {
        match value {
            DecisionArg::Approve => Self::Approve,
            DecisionArg::Reject => Self::Reject,
        }
    }
}

/// Dispatch a parsed command.
pub async fn run(cli: Cli) -> anyhow::Result<()> {
    let Cli {
        json,
        no_start,
        data_dir,
        port,
        command,
    } = cli;
    let out = Output::new(json);

    match command {
        Command::Serve => {
            let config = Config::resolve(data_dir, port).context("invalid configuration")?;
            crate::daemon::serve(config)
                .await
                .context("daemon failed")?;
            Ok(())
        }
        Command::Status => status(data_dir, port, &out).await,
        Command::Stop => stop(data_dir, port, &out).await,
        Command::Workflow { command } => {
            let client = connect(&data_dir, port, no_start).await?;
            workflow_command(command, &client, &out).await
        }
        Command::Run { command } => {
            let client = connect(&data_dir, port, no_start).await?;
            run_command(command, &client, &out).await
        }
        Command::Task { command } => {
            let client = connect(&data_dir, port, no_start).await?;
            task_command(command, &client, &out).await
        }
    }
}

/// Write a runtime error to stderr in the mode selected for this invocation.
pub fn report_error(error: &anyhow::Error, mode: OutputMode) {
    let stderr = std::io::stderr();
    let mut handle = stderr.lock();
    if mode == OutputMode::Json {
        if let Ok(text) = serde_json::to_string(&error_envelope(error)) {
            let _ = writeln!(handle, "{text}");
            return;
        }
    }
    let _ = writeln!(handle, "error: {error:#}");
}

fn error_envelope(error: &anyhow::Error) -> Value {
    if let Some(client) = error.downcast_ref::<ClientError>() {
        return match client {
            ClientError::Api {
                status,
                code,
                message,
                details,
            } => json!({
                "error": {
                    "code": code,
                    "message": message,
                    "status": status,
                    "details": details,
                }
            }),
            other => json!({
                "error": {
                    "code": "client_error",
                    "message": other.to_string(),
                }
            }),
        };
    }
    if let Some(app) = error.downcast_ref::<AppError>() {
        return json!({
            "error": {
                "code": app.code(),
                "message": app.to_string(),
            }
        });
    }
    json!({
        "error": {
            "code": "error",
            "message": format!("{error:#}"),
        }
    })
}

async fn connect(
    data_dir: &Option<PathBuf>,
    port: Option<u16>,
    no_start: bool,
) -> anyhow::Result<LightflowClient> {
    if no_start {
        return connect_existing(data_dir, port).await;
    }
    let options = DaemonOptions {
        data_dir: data_dir.clone(),
        port,
        binary: None,
        start_timeout: None,
    };
    LightflowClient::ensure_daemon(options)
        .await
        .map_err(Into::into)
}

async fn connect_existing(
    data_dir: &Option<PathBuf>,
    port: Option<u16>,
) -> anyhow::Result<LightflowClient> {
    let config = Config::resolve(data_dir.clone(), port).context("invalid configuration")?;
    let runtime = RuntimeFile::read(&config.runtime_path())
        .context("failed to read the daemon runtime file")?
        .ok_or_else(|| {
            anyhow!(
                "no lightflow daemon is running for {}",
                config.data_dir().display()
            )
        })?;
    let client = LightflowClient::connect(runtime.base_url())?;
    client.daemon_status().await?;
    Ok(client)
}

async fn status(data_dir: Option<PathBuf>, port: Option<u16>, out: &Output) -> anyhow::Result<()> {
    let config = Config::resolve(data_dir, port).context("invalid configuration")?;
    let runtime = RuntimeFile::read(&config.runtime_path())
        .context("failed to read the daemon runtime file")?
        .ok_or_else(|| {
            anyhow!(
                "daemon is not running (no runtime file at {})",
                config.runtime_path().display()
            )
        })?;
    let client = LightflowClient::connect(runtime.base_url())?;
    let health = client.daemon_status().await?;

    if out.json {
        out.write_json(&health)
    } else {
        out.key_values(&[
            ("status", health.status),
            ("version", health.version),
            ("pid", health.pid.to_string()),
            ("address", format!("{}:{}", health.host, health.port)),
            ("started_at", health.started_at),
            ("data_dir", health.data_dir),
        ])
    }
}

async fn stop(data_dir: Option<PathBuf>, port: Option<u16>, out: &Output) -> anyhow::Result<()> {
    let config = Config::resolve(data_dir, port).context("invalid configuration")?;
    let runtime = RuntimeFile::read(&config.runtime_path())
        .context("failed to read the daemon runtime file")?
        .ok_or_else(|| {
            anyhow!(
                "daemon is not running (no runtime file at {})",
                config.runtime_path().display()
            )
        })?;
    let client = LightflowClient::connect(runtime.base_url())?;
    client
        .daemon_status()
        .await
        .context("the daemon runtime file points to an unresponsive daemon")?;
    client
        .shutdown_daemon()
        .await
        .context("failed to request daemon shutdown")?;

    let mut stopped = wait_for_stop(&config, SHUTDOWN_TIMEOUT).await;
    if !stopped {
        terminate_process(runtime.pid).context("failed to send SIGTERM to the daemon")?;
        stopped = wait_for_stop(&config, SIGTERM_TIMEOUT).await;
    }
    if !stopped {
        bail!(
            "daemon pid {} did not stop within {} s",
            runtime.pid,
            SHUTDOWN_TIMEOUT.as_secs() + SIGTERM_TIMEOUT.as_secs()
        );
    }

    if out.json {
        out.write_json(&json!({
            "status": "stopped",
            "pid": runtime.pid,
            "data_dir": runtime.data_dir,
        }))
    } else {
        out.write_text(&format!(
            "daemon stopped (pid {}, {})",
            runtime.pid, runtime.data_dir
        ))
    }
}

async fn wait_for_stop(config: &Config, timeout: Duration) -> bool {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        match RuntimeFile::read(&config.runtime_path()) {
            Ok(None) => return true,
            Ok(Some(runtime)) => match LightflowClient::connect(runtime.base_url()) {
                Ok(client) => {
                    if client.daemon_status().await.is_err() {
                        return true;
                    }
                }
                Err(_) => return true,
            },
            Err(_) => return true,
        }
        if tokio::time::Instant::now() >= deadline {
            return false;
        }
        tokio::time::sleep(STOP_POLL_INTERVAL).await;
    }
}

#[cfg(unix)]
fn terminate_process(pid: u32) -> anyhow::Result<()> {
    if pid == 0 {
        bail!("refusing to send SIGTERM to pid 0");
    }
    let pid = i32::try_from(pid).context("daemon pid does not fit in i32")?;
    // SAFETY: sending SIGTERM to the pid recorded in the daemon's runtime file
    // is the documented fallback when a graceful shutdown does not finish.
    let result = unsafe { libc::kill(pid, libc::SIGTERM) };
    if result == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error().into())
    }
}

#[cfg(not(unix))]
fn terminate_process(_pid: u32) -> anyhow::Result<()> {
    bail!("the SIGTERM fallback is only supported on Unix")
}

async fn workflow_command(
    command: WorkflowCommand,
    client: &LightflowClient,
    out: &Output,
) -> anyhow::Result<()> {
    match command {
        WorkflowCommand::List => {
            let workflows = client.list_workflows().await?;
            if out.json {
                return out.write_json(&workflows);
            }
            if workflows.is_empty() {
                return out.write_text("no workflows defined");
            }
            let rows = workflows
                .iter()
                .map(|workflow| {
                    vec![
                        workflow.name.clone(),
                        workflow.latest_version.to_string(),
                        workflow.node_count.to_string(),
                        workflow.run_counts.running.to_string(),
                        workflow.run_counts.succeeded.to_string(),
                        workflow.run_counts.failed.to_string(),
                        workflow.run_counts.cancelled.to_string(),
                        workflow.updated_at.clone(),
                        workflow.description.clone().unwrap_or_default(),
                    ]
                })
                .collect::<Vec<_>>();
            out.table(
                &[
                    "NAME",
                    "VERSION",
                    "NODES",
                    "RUNNING",
                    "SUCCEEDED",
                    "FAILED",
                    "CANCELLED",
                    "UPDATED",
                    "DESCRIPTION",
                ],
                &rows,
            )
        }
        WorkflowCommand::Show {
            name,
            version,
            yaml,
        } => {
            if let Some(version) = version {
                let detail = client.get_workflow_version(&name, version).await?;
                if yaml {
                    out.write_text(&detail.yaml)
                } else if out.json {
                    out.write_json(&detail)
                } else {
                    print_workflow_version(&detail, out)
                }
            } else {
                let detail = client.get_workflow(&name).await?;
                if yaml {
                    out.write_text(&detail.yaml)
                } else if out.json {
                    out.write_json(&detail)
                } else {
                    print_workflow_detail(&detail, out)
                }
            }
        }
        WorkflowCommand::Versions { name } => {
            let detail = client.get_workflow(&name).await?;
            if out.json {
                return out.write_json(&detail.versions);
            }
            if detail.versions.is_empty() {
                return out.write_text("no versions recorded");
            }
            let rows = detail
                .versions
                .iter()
                .map(|version| {
                    vec![
                        version.version.to_string(),
                        version.hash.clone(),
                        version.node_count.to_string(),
                        version.created_at.clone(),
                    ]
                })
                .collect::<Vec<_>>();
            out.table(&["VERSION", "HASH", "NODES", "CREATED"], &rows)
        }
        WorkflowCommand::Define { source } => {
            let yaml = read_source(&source)?;
            let result = client.define_workflow(&yaml).await?;
            if out.json {
                return out.write_json(&result);
            }
            out.key_values(&[
                ("name", result.name),
                ("version", result.version.to_string()),
                (
                    "status",
                    if result.created {
                        "created".to_string()
                    } else {
                        "unchanged (same content as latest)".to_string()
                    },
                ),
                ("nodes", result.node_count.to_string()),
                ("hash", result.hash),
            ])
        }
        WorkflowCommand::Run {
            name,
            version,
            input,
        } => {
            let input = match input {
                Some(source) => read_json_object(&source)?,
                None => json!({}),
            };
            let run = client
                .start_run(&name, StartRunRequest { version, input })
                .await?;
            print_run_summary(&run, out)
        }
    }
}

async fn run_command(
    command: RunCommand,
    client: &LightflowClient,
    out: &Output,
) -> anyhow::Result<()> {
    match command {
        RunCommand::List { workflow, status } => {
            let filter = RunFilter {
                workflow,
                status: status.map(Into::into),
                limit: 0,
                offset: 0,
            };
            let runs = client.list_runs(filter).await?;
            if out.json {
                return out.write_json(&runs);
            }
            if runs.is_empty() {
                return out.write_text("no runs");
            }
            let rows = runs
                .iter()
                .map(|run| {
                    vec![
                        run.id.clone(),
                        run.workflow.clone(),
                        run.workflow_version.to_string(),
                        run.status.as_str().to_string(),
                        progress_text(&run.progress),
                        run.created_at.clone(),
                        optional(&run.ended_at),
                    ]
                })
                .collect::<Vec<_>>();
            out.table(
                &[
                    "RUN_ID", "WORKFLOW", "VERSION", "STATUS", "PROGRESS", "CREATED", "ENDED",
                ],
                &rows,
            )
        }
        RunCommand::Show { run_id } => {
            let detail = client.get_run(&run_id).await?;
            if out.json {
                out.write_json(&detail)
            } else {
                print_run_detail(&detail, out)
            }
        }
        RunCommand::Cancel { run_id } => {
            let run = client.cancel_run(&run_id).await?;
            print_run_summary(&run, out)
        }
        RunCommand::Watch {
            run_id,
            interval_ms,
            skip_initial_waiting,
        } => watch_run(&run_id, interval_ms, skip_initial_waiting, client).await,
    }
}

/// Compact NDJSON event emitted by `run watch`.
///
/// The shape is part of the CLI contract: one object per line, no
/// pretty-printing, and a fixed set of keys per event type. Nullable fields are
/// serialized as `null` rather than omitted so consumers can rely on the keys.
#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum WatchEvent<'a> {
    Snapshot {
        run_id: &'a str,
        workflow: &'a str,
        workflow_version: u32,
        status: RunStatus,
        progress: &'a RunProgress,
    },
    Node {
        run_id: &'a str,
        node_id: &'a str,
        task_id: &'a str,
        node_type: NodeType,
        title: &'a str,
        status: NodeStatus,
        previous: Option<NodeStatus>,
        decision: Option<Decision>,
        summary: Option<&'a str>,
        actor: Option<&'a str>,
        completed_at: Option<&'a str>,
    },
    TaskWaiting {
        run_id: &'a str,
        task_id: &'a str,
        node_id: &'a str,
        title: &'a str,
        waiting_since: Option<&'a str>,
    },
    Run {
        run_id: &'a str,
        status: RunStatus,
        progress: &'a RunProgress,
        ended_at: Option<&'a str>,
        error: Option<&'a str>,
    },
}

/// Borrowed view of the run fields that `run watch` reports.
struct WatchSnapshot<'a> {
    run_id: &'a str,
    workflow: &'a str,
    workflow_version: u32,
    status: RunStatus,
    progress: RunProgress,
    ended_at: Option<&'a str>,
    error: Option<&'a str>,
    nodes: Vec<WatchNode<'a>>,
}

impl<'a> WatchSnapshot<'a> {
    fn from_detail(detail: &'a RunDetail) -> Self {
        Self {
            run_id: &detail.run.id,
            workflow: &detail.run.workflow,
            workflow_version: detail.run.workflow_version,
            status: detail.run.status,
            progress: detail.run.progress.clone(),
            ended_at: detail.run.ended_at.as_deref(),
            error: detail.run.error.as_deref(),
            nodes: detail.nodes.iter().map(WatchNode::from_node).collect(),
        }
    }
}

/// Borrowed subset of [`RunNode`] used by the event diff.
struct WatchNode<'a> {
    node_id: &'a str,
    task_id: &'a str,
    node_type: NodeType,
    title: &'a str,
    status: NodeStatus,
    decision: Option<Decision>,
    summary: Option<&'a str>,
    actor: Option<&'a str>,
    completed_at: Option<&'a str>,
    waiting_since: Option<&'a str>,
}

impl<'a> WatchNode<'a> {
    fn from_node(node: &'a RunNode) -> Self {
        Self {
            node_id: &node.node_id,
            task_id: &node.task_id,
            node_type: node.node_type,
            title: &node.title,
            status: node.status,
            decision: node.decision,
            summary: node.summary.as_deref(),
            actor: node.actor.as_deref(),
            completed_at: node.completed_at.as_deref(),
            waiting_since: node.waiting_since.as_deref(),
        }
    }
}

/// What the previous poll observed, used to suppress unchanged lines.
#[derive(Debug, Default)]
struct WatchState {
    run_status: Option<RunStatus>,
    nodes: BTreeMap<String, NodeStatus>,
}

/// Pure event diff: compare the previous poll (if any) with the current
/// snapshot.
///
/// The first poll emits one `snapshot` line, one `node` line per node, and a
/// `task_waiting` line for every agent node that is already waiting. Later
/// polls only emit lines for nodes or the run whose status changed. A terminal
/// run always emits a final `run` line, including on the first poll.
///
/// With `skip_initial_waiting`, an agent task that is already waiting in the
/// first poll is treated as if its previous status were `waiting`, so it still
/// appears as a `node` line but is not announced again as `task_waiting`.
/// Tasks that start waiting after the watch began are reported normally.
fn watch_events<'a>(
    previous: Option<&WatchState>,
    current: &'a WatchSnapshot<'a>,
    skip_initial_waiting: bool,
) -> (Vec<WatchEvent<'a>>, WatchState) {
    let mut events = Vec::new();
    let first_poll = previous.is_none();

    if first_poll {
        events.push(WatchEvent::Snapshot {
            run_id: current.run_id,
            workflow: current.workflow,
            workflow_version: current.workflow_version,
            status: current.status,
            progress: &current.progress,
        });
    }

    let mut nodes = BTreeMap::new();
    let mut waiting = Vec::new();
    for node in &current.nodes {
        let prior = previous.and_then(|state| state.nodes.get(node.node_id).copied());
        let changed = match previous {
            None => true,
            Some(_) => prior != Some(node.status),
        };

        if changed {
            events.push(WatchEvent::Node {
                run_id: current.run_id,
                node_id: node.node_id,
                task_id: node.task_id,
                node_type: node.node_type,
                title: node.title,
                status: node.status,
                previous: prior,
                decision: node.decision,
                summary: node.summary,
                actor: node.actor,
                completed_at: node.completed_at,
            });
        }

        // Only agent nodes are actionable tasks; delay nodes also use the
        // `waiting` status but would lead an agent to a task that `task show`
        // cannot resolve. Preheating the baseline to `waiting` for tasks that
        // were already waiting at startup keeps `snapshot`/`node` lines intact
        // while suppressing a repeated `task_waiting` for them.
        let waiting_baseline = if first_poll
            && skip_initial_waiting
            && node.node_type == NodeType::Agent
            && node.status == NodeStatus::Waiting
        {
            Some(NodeStatus::Waiting)
        } else {
            prior
        };
        if current.status == RunStatus::Running
            && node.status == NodeStatus::Waiting
            && node.node_type == NodeType::Agent
            && waiting_baseline != Some(NodeStatus::Waiting)
        {
            waiting.push(WatchEvent::TaskWaiting {
                run_id: current.run_id,
                task_id: node.task_id,
                node_id: node.node_id,
                title: node.title,
                waiting_since: node.waiting_since,
            });
        }

        nodes.insert(node.node_id.to_string(), node.status);
    }
    // Keep node lines together so a first snapshot reads as "run, all nodes,
    // then the tasks that currently need attention".
    events.extend(waiting);

    let run_changed = match previous {
        None => current.status.is_terminal(),
        Some(state) => state.run_status != Some(current.status),
    };
    if run_changed {
        events.push(WatchEvent::Run {
            run_id: current.run_id,
            status: current.status,
            progress: &current.progress,
            ended_at: current.ended_at,
            error: current.error,
        });
    }

    (
        events,
        WatchState {
            run_status: Some(current.status),
            nodes,
        },
    )
}

/// Poll one run and stream compact NDJSON lines until it is terminal.
///
/// This only calls `GET /api/runs/{id}`; it never mutates the run.
async fn watch_run(
    run_id: &str,
    interval_ms: u64,
    skip_initial_waiting: bool,
    client: &LightflowClient,
) -> anyhow::Result<()> {
    let mut previous: Option<WatchState> = None;
    loop {
        let detail = client.get_run(run_id).await?;
        let snapshot = WatchSnapshot::from_detail(&detail);
        let (events, state) = watch_events(previous.as_ref(), &snapshot, skip_initial_waiting);
        for event in &events {
            emit_watch_event(event)?;
        }

        let terminal = snapshot.status.is_terminal();
        previous = Some(state);
        if terminal {
            return Ok(());
        }

        tokio::time::sleep(Duration::from_millis(interval_ms)).await;
    }
}

/// Write one compact JSON object followed by a newline and flush it so a
/// monitor reading the pipe sees the event immediately.
fn emit_watch_event(event: &WatchEvent<'_>) -> anyhow::Result<()> {
    let stdout = std::io::stdout();
    let mut handle = stdout.lock();
    serde_json::to_writer(&mut handle, event).context("failed to encode watch event")?;
    writeln!(handle).context("failed to write watch event")?;
    handle.flush().context("failed to flush watch output")?;
    Ok(())
}

async fn task_command(
    command: TaskCommand,
    client: &LightflowClient,
    out: &Output,
) -> anyhow::Result<()> {
    match command {
        TaskCommand::List { workflow, run_id } => {
            let filter = TaskFilter {
                workflow,
                run_id,
                limit: 0,
                offset: 0,
            };
            let tasks = client.list_tasks(filter).await?;
            if out.json {
                return out.write_json(&tasks);
            }
            if tasks.is_empty() {
                return out.write_text("no pending tasks");
            }
            let rows = tasks
                .iter()
                .map(|task| {
                    vec![
                        task.task_id.clone(),
                        task.workflow.clone(),
                        task.run_id.clone(),
                        task.node_id.clone(),
                        task.title.clone(),
                        task.waiting_since.clone(),
                    ]
                })
                .collect::<Vec<_>>();
            out.table(
                &[
                    "TASK_ID",
                    "WORKFLOW",
                    "RUN_ID",
                    "NODE",
                    "TITLE",
                    "WAITING_SINCE",
                ],
                &rows,
            )
        }
        TaskCommand::Show { task_id } => {
            let detail = client.get_task(&task_id).await?;
            if out.json {
                out.write_json(&detail)
            } else {
                print_task_detail(&detail, out)
            }
        }
        TaskCommand::Complete {
            task_id,
            decision,
            summary,
            output,
            content,
            actor,
            reply,
        } => {
            let request = if let Some(source) = reply {
                let text = read_source(&source)?;
                serde_json::from_str::<CompleteTaskRequest>(&text)
                    .context("invalid completion reply JSON")?
            } else {
                let decision =
                    decision.ok_or_else(|| anyhow!("--decision is required without --reply"))?;
                let summary =
                    summary.ok_or_else(|| anyhow!("--summary is required without --reply"))?;
                if output.as_deref() == Some("-") && content.as_deref() == Some("-") {
                    bail!(
                        "--output - and --content - cannot both read stdin; \
                         use --reply - instead"
                    );
                }
                let output = match output {
                    Some(source) => read_json_object(&source)?,
                    None => json!({}),
                };
                let content = match content {
                    Some(source) => Some(read_source(&source)?),
                    None => None,
                };
                CompleteTaskRequest {
                    decision: decision.into(),
                    summary,
                    output,
                    content,
                    actor,
                }
            };
            let result = client.complete_task(&task_id, request).await?;
            if out.json {
                return out.write_json(&result);
            }
            out.key_values(&[
                ("task_id", result.task_id),
                ("run_id", result.run_id),
                ("node_id", result.node_id),
                ("node_status", result.node_status.as_str().to_string()),
                ("run_status", result.run_status.as_str().to_string()),
                ("idempotent", result.idempotent.to_string()),
            ])
        }
    }
}

fn print_workflow_detail(detail: &WorkflowDetail, out: &Output) -> anyhow::Result<()> {
    out.key_values(&[
        ("name", detail.name.clone()),
        (
            "description",
            detail
                .description
                .clone()
                .unwrap_or_else(|| "-".to_string()),
        ),
        ("latest_version", detail.latest_version.to_string()),
        ("nodes", detail.definition.nodes.len().to_string()),
    ])?;
    out.write_text("")?;
    out.write_text("versions:")?;
    if detail.versions.is_empty() {
        out.write_text("  (none)")?;
    } else {
        let rows = detail
            .versions
            .iter()
            .map(|version| {
                vec![
                    version.version.to_string(),
                    version.hash.clone(),
                    version.node_count.to_string(),
                    version.created_at.clone(),
                ]
            })
            .collect::<Vec<_>>();
        out.table(&["VERSION", "HASH", "NODES", "CREATED"], &rows)?;
    }
    out.write_text("")?;
    out.write_text("nodes:")?;
    out.table(
        &["ID", "TYPE", "TITLE", "NEEDS", "JOIN", "ON_FAILURE"],
        &node_rows(&detail.definition),
    )?;
    print_input_fields(&detail.definition, out)
}

fn print_workflow_version(detail: &WorkflowVersionDetail, out: &Output) -> anyhow::Result<()> {
    out.key_values(&[
        ("name", detail.name.clone()),
        ("version", detail.version.to_string()),
        ("hash", detail.hash.clone()),
        ("nodes", detail.node_count.to_string()),
        ("created_at", detail.created_at.clone()),
    ])?;
    out.write_text("")?;
    out.write_text("nodes:")?;
    out.table(
        &["ID", "TYPE", "TITLE", "NEEDS", "JOIN", "ON_FAILURE"],
        &node_rows(&detail.definition),
    )?;
    print_input_fields(&detail.definition, out)
}

fn node_rows(definition: &WorkflowDefinition) -> Vec<Vec<String>> {
    definition
        .nodes
        .iter()
        .map(|node| {
            vec![
                node.id.clone(),
                node.node_type.as_str().to_string(),
                node.title.clone(),
                join_list(&node.needs),
                node.join
                    .map(|join| join.as_str().to_string())
                    .unwrap_or_else(|| "(policy)".to_string()),
                node.on_failure
                    .map(|policy| policy.as_str().to_string())
                    .unwrap_or_else(|| "(policy)".to_string()),
            ]
        })
        .collect()
}

fn print_input_fields(definition: &WorkflowDefinition, out: &Output) -> anyhow::Result<()> {
    let Some(input) = &definition.input else {
        return Ok(());
    };
    if input.fields.is_empty() {
        return Ok(());
    }
    let rows = input
        .fields
        .iter()
        .map(|(name, spec)| {
            vec![
                name.clone(),
                spec.field_type.as_str().to_string(),
                if spec.required { "yes" } else { "no" }.to_string(),
                spec.description.clone().unwrap_or_default(),
            ]
        })
        .collect::<Vec<_>>();
    out.write_text("")?;
    out.write_text("input fields:")?;
    out.table(&["NAME", "TYPE", "REQUIRED", "DESCRIPTION"], &rows)
}

fn print_run_summary(run: &RunSummary, out: &Output) -> anyhow::Result<()> {
    if out.json {
        return out.write_json(run);
    }
    out.key_values(&[
        ("run_id", run.id.clone()),
        ("workflow", run.workflow.clone()),
        ("version", run.workflow_version.to_string()),
        ("status", run.status.as_str().to_string()),
        ("created_at", run.created_at.clone()),
        ("ended_at", optional(&run.ended_at)),
        ("error", optional(&run.error)),
        ("progress", progress_text(&run.progress)),
    ])
}

fn print_run_detail(detail: &RunDetail, out: &Output) -> anyhow::Result<()> {
    print_run_summary(&detail.run, out)?;
    out.write_text("")?;
    out.write_text("input:")?;
    out.write_text(&pretty_json(&detail.input)?)?;
    out.write_text("")?;
    out.write_text("nodes:")?;
    let node_table = detail
        .nodes
        .iter()
        .map(|node| {
            vec![
                node.node_id.clone(),
                node.node_type.as_str().to_string(),
                node.status.as_str().to_string(),
                node.decision
                    .map(|decision| decision.as_str().to_string())
                    .unwrap_or_else(|| "-".to_string()),
                node.task_id.clone(),
                node.title.clone(),
            ]
        })
        .collect::<Vec<_>>();
    out.table(
        &["NODE", "TYPE", "STATUS", "DECISION", "TASK_ID", "TITLE"],
        &node_table,
    )?;
    out.write_text("")?;
    out.write_text("events:")?;
    if detail.events.is_empty() {
        return out.write_text("  (none)");
    }
    let event_table = detail
        .events
        .iter()
        .map(|event| {
            vec![
                event.id.to_string(),
                event.created_at.clone(),
                event.kind.clone(),
                event.node_id.clone().unwrap_or_else(|| "-".to_string()),
                compact_json(&event.payload),
            ]
        })
        .collect::<Vec<_>>();
    out.table(&["ID", "WHEN", "KIND", "NODE", "PAYLOAD"], &event_table)
}

fn print_task_detail(detail: &TaskDetail, out: &Output) -> anyhow::Result<()> {
    out.key_values(&[
        ("task_id", detail.task_id.clone()),
        ("run_id", detail.run_id.clone()),
        ("workflow", detail.workflow.clone()),
        ("version", detail.workflow_version.to_string()),
        ("node_id", detail.node_id.clone()),
        ("node_type", detail.node_type.as_str().to_string()),
        ("title", detail.title.clone()),
        ("status", detail.status.as_str().to_string()),
        ("waiting_since", optional(&detail.waiting_since)),
    ])?;
    out.write_text("")?;
    out.write_text("instructions:")?;
    if detail.instructions.is_empty() {
        out.write_text("  (none)")?;
    } else {
        out.write_text(&detail.instructions)?;
    }
    out.write_text("")?;
    out.write_text("run:")?;
    out.write_text(&pretty_json(&detail.run)?)?;
    out.write_text("")?;
    out.write_text("reply_spec:")?;
    out.write_text(&pretty_json(&detail.reply_spec)?)?;
    out.write_text("")?;
    out.write_text("upstream:")?;
    if detail.upstream.is_empty() {
        out.write_text("  (none)")?;
    } else {
        let rows = detail
            .upstream
            .iter()
            .map(|(node_id, node)| {
                vec![
                    node_id.clone(),
                    node.node_type.as_str().to_string(),
                    node.status.as_str().to_string(),
                    node.decision
                        .map(|decision| decision.as_str().to_string())
                        .unwrap_or_else(|| "-".to_string()),
                    node.summary.clone().unwrap_or_else(|| "-".to_string()),
                ]
            })
            .collect::<Vec<_>>();
        out.table(&["NODE", "TYPE", "STATUS", "DECISION", "SUMMARY"], &rows)?;
    }
    out.write_text("")?;
    out.write_text("completion:")?;
    match &detail.completion {
        Some(completion) => out.write_text(&pretty_json(completion)?),
        None => out.write_text("  (waiting)"),
    }
}

fn progress_text(progress: &RunProgress) -> String {
    format!(
        "total={} pending={} waiting={} succeeded={} failed={} skipped={} cancelled={}",
        progress.total,
        progress.pending,
        progress.waiting,
        progress.succeeded,
        progress.failed,
        progress.skipped,
        progress.cancelled
    )
}

fn join_list(items: &[String]) -> String {
    if items.is_empty() {
        "-".to_string()
    } else {
        items.join(", ")
    }
}

fn optional(value: &Option<String>) -> String {
    value.clone().unwrap_or_else(|| "-".to_string())
}

fn compact_json(value: &Value) -> String {
    let text = value.to_string();
    if text.chars().count() <= 160 {
        text
    } else {
        let truncated = text.chars().take(157).collect::<String>();
        format!("{truncated}...")
    }
}

fn pretty_json<T: Serialize + ?Sized>(value: &T) -> anyhow::Result<String> {
    serde_json::to_string_pretty(value).context("failed to encode JSON")
}

fn read_source(source: &str) -> anyhow::Result<String> {
    if source == "-" {
        let mut buffer = String::new();
        std::io::stdin()
            .read_to_string(&mut buffer)
            .context("failed to read stdin")?;
        Ok(buffer)
    } else {
        std::fs::read_to_string(source).with_context(|| format!("failed to read {source}"))
    }
}

fn read_json_object(source: &str) -> anyhow::Result<Value> {
    let text = read_source(source)?;
    let value: Value = serde_json::from_str(&text).context("input is not valid JSON")?;
    if !value.is_object() {
        bail!("input must be a JSON object");
    }
    Ok(value)
}

/// Output sink honoring the JSON/table decision made once per invocation.
struct Output {
    json: bool,
}

impl Output {
    fn new(force_json: bool) -> Self {
        Self {
            json: force_json || !std::io::stdout().is_terminal(),
        }
    }

    fn write_json<T: Serialize + ?Sized>(&self, value: &T) -> anyhow::Result<()> {
        let stdout = std::io::stdout();
        let mut handle = stdout.lock();
        serde_json::to_writer_pretty(&mut handle, value).context("failed to encode JSON output")?;
        writeln!(handle)?;
        Ok(())
    }

    fn write_text(&self, text: &str) -> anyhow::Result<()> {
        let stdout = std::io::stdout();
        let mut handle = stdout.lock();
        handle.write_all(text.as_bytes())?;
        if !text.ends_with('\n') {
            handle.write_all(b"\n")?;
        }
        Ok(())
    }

    fn key_values(&self, pairs: &[(&str, String)]) -> anyhow::Result<()> {
        let width = pairs.iter().map(|(key, _)| key.len()).max().unwrap_or(0);
        let stdout = std::io::stdout();
        let mut handle = stdout.lock();
        for (key, value) in pairs {
            writeln!(handle, "{key:<width$}  {value}")?;
        }
        Ok(())
    }

    fn table(&self, headers: &[&str], rows: &[Vec<String>]) -> anyhow::Result<()> {
        let mut widths = headers
            .iter()
            .map(|header| header.chars().count())
            .collect::<Vec<_>>();
        for row in rows {
            for (index, cell) in row.iter().enumerate() {
                if let Some(width) = widths.get_mut(index) {
                    *width = (*width).max(cell.chars().count());
                }
            }
        }
        let stdout = std::io::stdout();
        let mut handle = stdout.lock();
        write_row(&mut handle, headers, &widths)?;
        let separators = widths
            .iter()
            .map(|width| "-".repeat(*width))
            .collect::<Vec<_>>();
        let separator_refs = separators.iter().map(String::as_str).collect::<Vec<_>>();
        write_row(&mut handle, &separator_refs, &widths)?;
        for row in rows {
            let cells = row.iter().map(String::as_str).collect::<Vec<_>>();
            write_row(&mut handle, &cells, &widths)?;
        }
        Ok(())
    }
}

fn write_row(writer: &mut impl Write, cells: &[&str], widths: &[usize]) -> std::io::Result<()> {
    for (index, cell) in cells.iter().enumerate() {
        if index > 0 {
            writer.write_all(b"  ")?;
        }
        let width = widths.get(index).copied().unwrap_or(0);
        write!(writer, "{cell:<width$}")?;
    }
    writeln!(writer)
}

#[cfg(test)]
mod watch_tests {
    use super::*;

    fn progress(total: u32, pending: u32, waiting: u32, succeeded: u32) -> RunProgress {
        RunProgress {
            total,
            pending,
            waiting,
            succeeded,
            failed: 0,
            skipped: 0,
            cancelled: 0,
        }
    }

    fn node(id: &str, node_type: NodeType, status: NodeStatus) -> WatchNode<'_> {
        WatchNode {
            node_id: id,
            task_id: id,
            node_type,
            title: id,
            status,
            decision: None,
            summary: None,
            actor: None,
            completed_at: None,
            waiting_since: (status == NodeStatus::Waiting).then_some("2026-01-01T00:00:00.000Z"),
        }
    }

    fn snapshot<'a>(
        status: RunStatus,
        progress: RunProgress,
        nodes: Vec<WatchNode<'a>>,
    ) -> WatchSnapshot<'a> {
        WatchSnapshot {
            run_id: "run-1",
            workflow: "review-pr",
            workflow_version: 1,
            status,
            progress,
            ended_at: status.is_terminal().then_some("2026-01-01T00:00:01.000Z"),
            error: None,
            nodes,
        }
    }

    fn json_lines(events: &[WatchEvent<'_>]) -> Vec<Value> {
        events
            .iter()
            .map(|event| serde_json::to_value(event).expect("serialize event"))
            .collect()
    }

    #[test]
    fn first_poll_emits_snapshot_nodes_and_waiting_tasks() {
        let run = snapshot(
            RunStatus::Running,
            progress(4, 0, 3, 1),
            vec![
                node("start", NodeType::Noop, NodeStatus::Succeeded),
                node("review-api", NodeType::Agent, NodeStatus::Waiting),
                node("review-ui", NodeType::Agent, NodeStatus::Waiting),
                node("cooldown", NodeType::Delay, NodeStatus::Waiting),
            ],
        );

        let (events, state) = watch_events(None, &run, false);
        let lines = json_lines(&events);

        assert_eq!(lines.len(), 7, "snapshot + 4 nodes + 2 waiting tasks");
        assert_eq!(lines[0]["type"], "snapshot");
        assert_eq!(lines[0]["run_id"], "run-1");
        assert_eq!(lines[0]["workflow"], "review-pr");
        assert_eq!(lines[0]["workflow_version"], 1);
        assert_eq!(lines[0]["status"], "running");
        assert_eq!(lines[0]["progress"]["waiting"], 3);

        let first_node = &lines[1];
        assert_eq!(first_node["type"], "node");
        assert_eq!(first_node["node_id"], "start");
        assert_eq!(first_node["previous"], Value::Null);
        assert_eq!(first_node["decision"], Value::Null);
        assert_eq!(first_node["summary"], Value::Null);
        assert_eq!(first_node["actor"], Value::Null);
        assert_eq!(first_node["completed_at"], Value::Null);

        let waiting = lines
            .iter()
            .filter(|line| line["type"] == "task_waiting")
            .map(|line| line["node_id"].as_str().expect("node id"))
            .collect::<Vec<_>>();
        assert_eq!(
            waiting,
            ["review-api", "review-ui"],
            "delay nodes are not actionable tasks"
        );
        let first_waiting = lines
            .iter()
            .position(|line| line["type"] == "task_waiting")
            .expect("task_waiting line");
        assert!(
            lines[first_waiting..]
                .iter()
                .all(|line| line["type"] == "task_waiting"),
            "waiting lines follow all snapshot node lines"
        );
        assert_eq!(state.nodes.get("review-api"), Some(&NodeStatus::Waiting));

        // Compact NDJSON: no embedded newlines and no pretty-print spacing.
        for event in &events {
            let text = serde_json::to_string(event).expect("serialize event");
            assert!(text.starts_with('{'));
            assert!(!text.contains('\n'));
            assert!(!text.contains(": "));
        }
    }

    #[test]
    fn skip_initial_waiting_keeps_later_waiting_tasks() {
        let first = snapshot(
            RunStatus::Running,
            progress(4, 1, 2, 1),
            vec![
                node("start", NodeType::Noop, NodeStatus::Succeeded),
                node("review-api", NodeType::Agent, NodeStatus::Waiting),
                node("review-ui", NodeType::Agent, NodeStatus::Waiting),
                node("signoff", NodeType::Agent, NodeStatus::Pending),
            ],
        );

        let (events, state) = watch_events(None, &first, true);
        let lines = json_lines(&events);
        assert_eq!(lines.len(), 5, "snapshot + 4 nodes, no waiting lines");
        assert_eq!(lines[0]["type"], "snapshot");
        let review = lines
            .iter()
            .find(|line| line["type"] == "node" && line["node_id"] == "review-api")
            .expect("review-api node line");
        assert_eq!(review["status"], "waiting");
        assert_eq!(
            review["previous"],
            Value::Null,
            "node lines keep their first-poll shape"
        );
        assert!(
            lines.iter().all(|line| line["type"] != "task_waiting"),
            "pre-existing waiting tasks are not announced: {lines:?}"
        );
        assert!(lines.iter().all(|line| line["type"] != "run"));

        // Both initial tasks finish and the next agent node starts waiting
        // after the watch began; only that transition is a task_waiting line.
        let second = snapshot(
            RunStatus::Running,
            progress(4, 0, 1, 3),
            vec![
                node("start", NodeType::Noop, NodeStatus::Succeeded),
                node("review-api", NodeType::Agent, NodeStatus::Succeeded),
                node("review-ui", NodeType::Agent, NodeStatus::Succeeded),
                node("signoff", NodeType::Agent, NodeStatus::Waiting),
            ],
        );

        let (events, _) = watch_events(Some(&state), &second, true);
        let waiting = events
            .iter()
            .filter_map(|event| match event {
                WatchEvent::TaskWaiting { node_id, .. } => Some(*node_id),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(
            waiting,
            ["signoff"],
            "tasks waiting after startup still trigger task_waiting"
        );
    }

    #[test]
    fn node_transition_reports_previous_status_and_completion_fields() {
        let first = snapshot(
            RunStatus::Running,
            progress(1, 0, 1, 0),
            vec![node("review-api", NodeType::Agent, NodeStatus::Waiting)],
        );
        let (_, state) = watch_events(None, &first, false);

        let mut done = node("review-api", NodeType::Agent, NodeStatus::Succeeded);
        done.decision = Some(Decision::Approve);
        done.summary = Some("LGTM");
        done.actor = Some("agent");
        done.completed_at = Some("2026-01-01T00:00:02.000Z");
        let second = snapshot(RunStatus::Running, progress(1, 0, 0, 1), vec![done]);

        let (events, next_state) = watch_events(Some(&state), &second, false);
        assert_eq!(events.len(), 1, "no snapshot and no repeated task_waiting");
        let value = serde_json::to_value(&events[0]).expect("serialize event");
        assert_eq!(value["type"], "node");
        assert_eq!(value["run_id"], "run-1");
        assert_eq!(value["node_id"], "review-api");
        assert_eq!(value["node_type"], "agent");
        assert_eq!(value["status"], "succeeded");
        assert_eq!(value["previous"], "waiting");
        assert_eq!(value["decision"], "approve");
        assert_eq!(value["summary"], "LGTM");
        assert_eq!(value["actor"], "agent");
        assert_eq!(value["completed_at"], "2026-01-01T00:00:02.000Z");
        assert_eq!(
            next_state.nodes.get("review-api"),
            Some(&NodeStatus::Succeeded)
        );
    }

    #[test]
    fn terminal_run_emits_final_run_line() {
        let running = snapshot(
            RunStatus::Running,
            progress(2, 1, 0, 1),
            vec![
                node("start", NodeType::Noop, NodeStatus::Succeeded),
                node("cooldown", NodeType::Delay, NodeStatus::Pending),
            ],
        );
        let (_, state) = watch_events(None, &running, false);

        let finished = snapshot(
            RunStatus::Succeeded,
            progress(2, 0, 0, 2),
            vec![
                node("start", NodeType::Noop, NodeStatus::Succeeded),
                node("cooldown", NodeType::Delay, NodeStatus::Succeeded),
            ],
        );

        let (events, _) = watch_events(Some(&state), &finished, false);
        assert_eq!(events.len(), 2, "cooldown node change plus run line");
        let value = serde_json::to_value(events.last().expect("run event")).expect("serialize");
        assert_eq!(value["type"], "run");
        assert_eq!(value["run_id"], "run-1");
        assert_eq!(value["status"], "succeeded");
        assert_eq!(value["progress"]["succeeded"], 2);
        assert_eq!(value["ended_at"], "2026-01-01T00:00:01.000Z");
        assert_eq!(value["error"], Value::Null);

        // An already-terminal run still gets a snapshot and a final run line.
        let (events, _) = watch_events(None, &finished, false);
        assert_eq!(
            events
                .first()
                .map(|event| matches!(event, WatchEvent::Snapshot { .. })),
            Some(true)
        );
        assert_eq!(
            events
                .last()
                .map(|event| matches!(event, WatchEvent::Run { .. })),
            Some(true)
        );
    }

    #[test]
    fn unchanged_polls_emit_nothing() {
        let run = snapshot(
            RunStatus::Running,
            progress(1, 0, 1, 0),
            vec![node("review-api", NodeType::Agent, NodeStatus::Waiting)],
        );
        let (_, state) = watch_events(None, &run, false);

        let (events, _) = watch_events(Some(&state), &run, false);
        assert!(events.is_empty(), "unchanged poll must not repeat lines");
    }
}

//! End-to-end test for `lightflow run watch` against a real daemon.
//!
//! The watch process is spawned with piped stdout while this test completes
//! tasks as the `task_waiting` lines arrive, mirroring an agent monitor loop.
//! The test also checks a terminal run, a missing run, and the interval floor.

use std::collections::HashSet;
use std::path::PathBuf;
use std::time::Duration;

use serde_json::{json, Value};
use tempfile::TempDir;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::mpsc;
use tokio::time::timeout;

use lightflow::client::{DaemonOptions, LightflowClient};
use lightflow::config::RuntimeFile;
use lightflow::model::run::{NodeStatus, StartRunRequest};
use lightflow::model::task::{CompleteTaskRequest, Decision};

const WATCH_YAML: &str = r#"
name: watch-flow
description: Watch CLI integration flow
nodes:
  - id: start
    type: noop
    title: Start
  - id: review-api
    type: agent
    title: Review API
    instructions: Review the API.
    needs: [start]
  - id: review-ui
    type: agent
    title: Review UI
    instructions: Review the UI.
    needs: [start]
  - id: merge
    type: join
    title: Merge reviews
    needs: [review-api, review-ui]
  - id: signoff
    type: agent
    title: Sign off
    instructions: Give the final sign-off.
    needs: [merge]
  - id: cooldown
    type: delay
    title: Cooldown
    duration: 500ms
    needs: [signoff]
"#;

/// Best-effort cleanup so a panicking test does not leave the daemon running.
struct DaemonGuard {
    pid: i32,
}

impl DaemonGuard {
    fn new(pid: u32) -> Self {
        Self {
            pid: i32::try_from(pid).unwrap_or(0),
        }
    }

    fn disarm(&mut self) {
        self.pid = 0;
    }
}

impl Drop for DaemonGuard {
    fn drop(&mut self) {
        if self.pid > 0 {
            // SAFETY: `kill` with SIGTERM is a best-effort cleanup of the
            // daemon this test started; the daemon handles SIGTERM gracefully.
            unsafe {
                libc::kill(self.pid, libc::SIGTERM);
            }
        }
    }
}

fn binary() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_lightflow"))
}

fn parse_line(line: &str) -> Value {
    let value: Value = serde_json::from_str(line)
        .unwrap_or_else(|error| panic!("watch line is not JSON (`{line}`): {error}"));
    assert_eq!(line.trim(), line, "watch line must not be padded");
    assert!(
        !line.contains(": "),
        "watch output must be compact NDJSON: {line}"
    );
    value
}

#[tokio::test]
async fn watch_streams_waiting_tasks_and_exits_after_success() {
    let dir = TempDir::new().expect("temp dir");
    let data_dir = dir.path().to_path_buf();
    let runtime_path = data_dir.join("daemon.json");
    let binary = binary();

    let client = LightflowClient::ensure_daemon(DaemonOptions {
        data_dir: Some(data_dir.clone()),
        port: Some(0),
        binary: Some(binary.clone()),
        start_timeout: Some(Duration::from_secs(20)),
    })
    .await
    .expect("ensure_daemon starts the daemon");
    let health = client.daemon_status().await.expect("health");
    let mut guard = DaemonGuard::new(health.pid);

    client
        .define_workflow(WATCH_YAML)
        .await
        .expect("define watch workflow");
    let run = client
        .start_run("watch-flow", StartRunRequest::default())
        .await
        .expect("start watch run");

    let mut child = Command::new(&binary)
        .arg("--no-start")
        .arg("--data-dir")
        .arg(&data_dir)
        .arg("run")
        .arg("watch")
        .arg(&run.id)
        .arg("--interval-ms")
        .arg("100")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::inherit())
        .kill_on_drop(true)
        .spawn()
        .expect("spawn watch");

    let stdout = child.stdout.take().expect("watch stdout");
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let reader = tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Some(line) = lines.next_line().await.expect("read watch stdout") {
            if tx.send(line).is_err() {
                break;
            }
        }
    });

    let mut raw_lines = Vec::new();
    let mut completed = HashSet::new();
    let mut saw_run_line = false;
    while !saw_run_line {
        let line = timeout(Duration::from_secs(30), rx.recv())
            .await
            .expect("watch produced no terminal run line")
            .expect("watch stdout closed before a run line");
        let value = parse_line(&line);

        match value["type"].as_str() {
            Some("task_waiting") => {
                let task_id = value["task_id"].as_str().expect("task_id").to_string();
                if completed.insert(task_id.clone()) {
                    client
                        .complete_task(
                            &task_id,
                            CompleteTaskRequest {
                                decision: Decision::Approve,
                                summary: "watch-test approved".to_string(),
                                output: json!({}),
                                content: None,
                                actor: Some("watch-test".to_string()),
                            },
                        )
                        .await
                        .expect("complete waiting task");
                }
            }
            Some("run") => {
                assert_eq!(value["status"], "succeeded", "unexpected run line: {value}");
                saw_run_line = true;
            }
            _ => {}
        }
        raw_lines.push(line);
    }

    let status = timeout(Duration::from_secs(10), child.wait())
        .await
        .expect("watch did not exit after the run line")
        .expect("wait watch");
    assert!(status.success(), "watch exited with {status}");
    reader.await.expect("reader task");
    while let Ok(line) = rx.try_recv() {
        raw_lines.push(line);
    }

    let events = raw_lines
        .iter()
        .map(|line| parse_line(line))
        .collect::<Vec<_>>();

    assert_eq!(events[0]["type"], "snapshot");
    assert_eq!(events[0]["run_id"], run.id);
    assert_eq!(events[0]["workflow"], "watch-flow");

    let waiting_nodes = events
        .iter()
        .filter(|event| event["type"] == "task_waiting")
        .map(|event| event["node_id"].as_str().expect("node_id"))
        .collect::<HashSet<_>>();
    assert_eq!(
        waiting_nodes,
        HashSet::from(["review-api", "review-ui", "signoff"]),
        "watch should report every agent task once"
    );

    let review_done = events
        .iter()
        .find(|event| {
            event["type"] == "node"
                && event["node_id"] == "review-api"
                && event["status"] == "succeeded"
        })
        .expect("review-api succeeded node line");
    assert_eq!(review_done["previous"], "waiting");
    assert_eq!(review_done["decision"], "approve");
    assert_eq!(review_done["summary"], "watch-test approved");
    assert_eq!(review_done["actor"], "watch-test");
    assert!(
        review_done["completed_at"].is_string(),
        "completed nodes carry completed_at: {review_done}"
    );

    assert!(
        events.iter().any(|event| {
            event["type"] == "node"
                && event["node_id"] == "cooldown"
                && event["status"] == "waiting"
        }),
        "delay node should surface as a node line, not a task trigger: {events:?}"
    );
    assert!(
        events
            .iter()
            .filter(|event| event["type"] == "task_waiting")
            .all(|event| event["node_id"] != "cooldown"),
        "delay nodes are not actionable tasks"
    );

    let last = events.last().expect("final event");
    assert_eq!(last["type"], "run");
    assert_eq!(last["status"], "succeeded");
    assert_eq!(last["progress"]["succeeded"], 6);
    assert!(last["ended_at"].is_string());
    assert_eq!(last["error"], Value::Null);

    // Watching an already-terminal run prints the snapshot and exits at once.
    let output = Command::new(&binary)
        .arg("--no-start")
        .arg("--data-dir")
        .arg(&data_dir)
        .arg("run")
        .arg("watch")
        .arg(&run.id)
        .arg("--interval-ms")
        .arg("100")
        .output()
        .await
        .expect("watch terminal run");
    assert!(output.status.success(), "terminal watch must exit 0");
    let terminal_stdout = String::from_utf8(output.stdout).expect("utf8 stdout");
    let terminal_lines = terminal_stdout.lines().collect::<Vec<_>>();
    assert!(terminal_lines.len() >= 2, "snapshot plus run line");
    assert_eq!(parse_line(terminal_lines[0])["type"], "snapshot");
    assert_eq!(
        parse_line(terminal_lines.last().copied().unwrap())["type"],
        "run"
    );

    // A missing run is a runtime error with a structured message.
    let output = Command::new(&binary)
        .arg("--no-start")
        .arg("--data-dir")
        .arg(&data_dir)
        .arg("run")
        .arg("watch")
        .arg("run-does-not-exist")
        .arg("--interval-ms")
        .arg("100")
        .output()
        .await
        .expect("watch missing run");
    assert!(!output.status.success(), "missing run must fail");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("not_found"), "stderr: {stderr}");

    client.shutdown_daemon().await.expect("shutdown accepted");
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while RuntimeFile::read(&runtime_path)
        .expect("read runtime file")
        .is_some()
    {
        assert!(
            tokio::time::Instant::now() < deadline,
            "daemon did not remove its runtime file"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    guard.disarm();
}

#[tokio::test]
async fn watch_skip_initial_waiting_only_reports_new_waiting_tasks() {
    let dir = TempDir::new().expect("temp dir");
    let data_dir = dir.path().to_path_buf();
    let runtime_path = data_dir.join("daemon.json");
    let binary = binary();

    let client = LightflowClient::ensure_daemon(DaemonOptions {
        data_dir: Some(data_dir.clone()),
        port: Some(0),
        binary: Some(binary.clone()),
        start_timeout: Some(Duration::from_secs(20)),
    })
    .await
    .expect("ensure_daemon starts the daemon");
    let health = client.daemon_status().await.expect("health");
    let mut guard = DaemonGuard::new(health.pid);

    client
        .define_workflow(WATCH_YAML)
        .await
        .expect("define watch workflow");
    let run = client
        .start_run("watch-flow", StartRunRequest::default())
        .await
        .expect("start watch run");

    // Wait until both review agents are already waiting, so the watch starts
    // in the reconnect scenario the flag exists for.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    let (review_api, review_ui) = loop {
        let detail = client.get_run(&run.id).await.expect("get run");
        let api = detail
            .nodes
            .iter()
            .find(|node| node.node_id == "review-api");
        let ui = detail.nodes.iter().find(|node| node.node_id == "review-ui");
        if let (Some(api), Some(ui)) = (api, ui) {
            if api.status == NodeStatus::Waiting && ui.status == NodeStatus::Waiting {
                break (api.task_id.clone(), ui.task_id.clone());
            }
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "review agents never started waiting"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    };

    let mut child = Command::new(&binary)
        .arg("--no-start")
        .arg("--data-dir")
        .arg(&data_dir)
        .arg("run")
        .arg("watch")
        .arg(&run.id)
        .arg("--skip-initial-waiting")
        .arg("--interval-ms")
        .arg("100")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::inherit())
        .kill_on_drop(true)
        .spawn()
        .expect("spawn watch");

    let stdout = child.stdout.take().expect("watch stdout");
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let reader = tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Some(line) = lines.next_line().await.expect("read watch stdout") {
            if tx.send(line).is_err() {
                break;
            }
        }
    });

    let complete = || CompleteTaskRequest {
        decision: Decision::Approve,
        summary: "skip-initial approved".to_string(),
        output: json!({}),
        content: None,
        actor: Some("skip-initial-test".to_string()),
    };

    let mut raw_lines = Vec::new();
    let mut completed = HashSet::new();
    let mut waiting_nodes = HashSet::new();
    let mut saw_run_line = false;
    while !saw_run_line {
        let line = timeout(Duration::from_secs(30), rx.recv())
            .await
            .expect("watch produced no terminal run line")
            .expect("watch stdout closed before a run line");
        let value = parse_line(&line);

        match value["type"].as_str() {
            Some("snapshot") => {
                // The first poll is complete, so these two tasks were already
                // waiting when the watch started and must stay quiet.
                for task_id in [&review_api, &review_ui] {
                    if completed.insert(task_id.clone()) {
                        client
                            .complete_task(task_id, complete())
                            .await
                            .expect("complete pre-existing task");
                    }
                }
            }
            Some("task_waiting") => {
                let node_id = value["node_id"].as_str().expect("node_id").to_string();
                let task_id = value["task_id"].as_str().expect("task_id").to_string();
                waiting_nodes.insert(node_id);
                if completed.insert(task_id.clone()) {
                    client
                        .complete_task(&task_id, complete())
                        .await
                        .expect("complete newly waiting task");
                }
            }
            Some("run") => {
                assert_eq!(value["status"], "succeeded", "unexpected run line: {value}");
                saw_run_line = true;
            }
            _ => {}
        }
        raw_lines.push(line);
    }

    let status = timeout(Duration::from_secs(10), child.wait())
        .await
        .expect("watch did not exit after the run line")
        .expect("wait watch");
    assert!(status.success(), "watch exited with {status}");
    reader.await.expect("reader task");
    while let Ok(line) = rx.try_recv() {
        raw_lines.push(line);
    }

    let events = raw_lines
        .iter()
        .map(|line| parse_line(line))
        .collect::<Vec<_>>();
    assert_eq!(events[0]["type"], "snapshot");
    assert!(
        events.iter().any(|event| event["type"] == "node"
            && event["node_id"] == "review-api"
            && event["status"] == "waiting"),
        "node lines still describe the pre-existing waiting tasks: {events:?}"
    );
    let task_waiting = events
        .iter()
        .filter(|event| event["type"] == "task_waiting")
        .collect::<Vec<_>>();
    assert!(
        task_waiting
            .iter()
            .all(|event| event["node_id"] != "review-api" && event["node_id"] != "review-ui"),
        "tasks already waiting at startup must not be announced: {events:?}"
    );
    assert_eq!(
        task_waiting.len(),
        1,
        "exactly one new task wait: {events:?}"
    );
    assert_eq!(task_waiting[0]["node_id"], "signoff");
    assert_eq!(
        waiting_nodes,
        HashSet::from(["signoff".to_string()]),
        "only tasks that start waiting after the watch began trigger task_waiting"
    );
    let last = events.last().expect("final event");
    assert_eq!(last["type"], "run");
    assert_eq!(last["status"], "succeeded");
    assert_eq!(last["progress"]["succeeded"], 6);

    client.shutdown_daemon().await.expect("shutdown accepted");
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while RuntimeFile::read(&runtime_path)
        .expect("read runtime file")
        .is_some()
    {
        assert!(
            tokio::time::Instant::now() < deadline,
            "daemon did not remove its runtime file"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    guard.disarm();
}

#[tokio::test]
async fn watch_rejects_interval_below_floor() {
    let output = Command::new(binary())
        .arg("run")
        .arg("watch")
        .arg("any-run")
        .arg("--interval-ms")
        .arg("50")
        .output()
        .await
        .expect("run watch with a low interval");

    assert_eq!(output.status.code(), Some(2), "clap usage error");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains("at least 100 ms"),
        "unexpected stderr: {stderr}"
    );
}

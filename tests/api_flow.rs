//! HTTP API integration tests: one happy path through define/run/task/complete
//! and one validation/conflict case. The daemon lifecycle test lives in
//! `tests/daemon_lifecycle.rs`.

use std::time::Duration;

use serde_json::{json, Value};
use tempfile::TempDir;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use lightflow::client::{ClientError, LightflowClient};
use lightflow::config::{Config, RuntimeFile};
use lightflow::db;
use lightflow::engine::{Engine, Scheduler};
use lightflow::http::{router, AppState, MAX_BODY_BYTES};
use lightflow::model::run::{NodeStatus, RunDetail, RunFilter, RunStatus, StartRunRequest};
use lightflow::model::task::{CompleteTaskRequest, Decision, TaskFilter};

const HAPPY_YAML: &str = r#"
name: api-happy
description: API happy path
input:
  fields:
    repo:
      type: string
      required: true
nodes:
  - id: start
    type: noop
    title: Start
  - id: review-api
    type: agent
    title: Review API
    instructions: Inspect the API diff.
    needs: [start]
    output:
      fields:
        risk:
          type: string
          required: true
          enum: [low, medium, high]
  - id: review-ui
    type: agent
    title: Review UI
    instructions: Inspect the UI diff.
    needs: [start]
  - id: merge
    type: join
    title: Both reviews done
    needs: [review-api, review-ui]
  - id: cooldown
    type: delay
    title: Cooldown
    duration: 150ms
    needs: [merge]
"#;

const CONFLICT_YAML: &str = r#"
name: api-conflict
nodes:
  - id: work
    type: agent
    title: Work
    instructions: Do the thing.
"#;

const INVALID_YAML: &str = r#"
name: Not-A-Valid-Name
nodes:
  - id: start
    type: noop
    title: Start
"#;

struct TestServer {
    _dir: TempDir,
    client: LightflowClient,
    base_url: String,
    shutdown: CancellationToken,
    tasks: Vec<JoinHandle<()>>,
}

impl TestServer {
    async fn start() -> Self {
        let dir = tempfile::tempdir().expect("temp dir");
        let pool = db::open_migrated(dir.path().join("lightflow.db"))
            .await
            .expect("open database");
        let engine = Engine::new(pool);
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .expect("bind listener");
        let address = listener.local_addr().expect("local address");
        let config = Config::resolve(Some(dir.path().to_path_buf()), Some(address.port()))
            .expect("resolve config");
        let runtime = RuntimeFile::new(&config, address.port());
        let shutdown = CancellationToken::new();

        let scheduler = Scheduler::with_shutdown(engine.clone(), shutdown.clone());
        let state = AppState::new(engine, config, runtime, scheduler.clone(), shutdown.clone());
        let scheduler_task = tokio::spawn(async move {
            let _ = scheduler.run().await;
        });

        let app = router(state);
        let server_shutdown = shutdown.clone();
        let server_task = tokio::spawn(async move {
            let _ = axum::serve(listener, app)
                .with_graceful_shutdown(server_shutdown.cancelled_owned())
                .await;
        });

        let client = LightflowClient::connect(format!("http://127.0.0.1:{}", address.port()))
            .expect("connect client");
        wait_for_health(&client).await;

        Self {
            _dir: dir,
            client,
            base_url: format!("http://127.0.0.1:{}", address.port()),
            shutdown,
            tasks: vec![scheduler_task, server_task],
        }
    }

    async fn stop(self) {
        self.shutdown.cancel();
        for task in self.tasks {
            let _ = tokio::time::timeout(Duration::from_secs(5), task).await;
        }
    }
}

async fn wait_for_health(client: &LightflowClient) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    loop {
        match client.daemon_status().await {
            Ok(_) => return,
            Err(error) => {
                assert!(
                    tokio::time::Instant::now() < deadline,
                    "server did not become healthy: {error}"
                );
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }
    }
}

async fn wait_for_run_status(
    client: &LightflowClient,
    run_id: &str,
    expected: RunStatus,
) -> RunDetail {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    loop {
        let detail = client.get_run(run_id).await.expect("run detail");
        if detail.run.status == expected {
            return detail;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "run `{run_id}` stayed `{}`",
            detail.run.status.as_str()
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

fn reply(decision: Decision, summary: &str, output: Value) -> CompleteTaskRequest {
    CompleteTaskRequest {
        decision,
        summary: summary.to_string(),
        output,
        content: None,
        actor: Some("api-test".to_string()),
    }
}

#[tokio::test]
async fn api_happy_path() {
    let server = TestServer::start().await;
    let client = &server.client;

    let defined = client.define_workflow(HAPPY_YAML).await.expect("define");
    assert_eq!(defined.name, "api-happy");
    assert_eq!(defined.version, 1);
    assert_eq!(defined.node_count, 5);
    assert!(defined.created);

    let run = client
        .start_run(
            "api-happy",
            StartRunRequest {
                version: None,
                input: json!({"repo": "acme/widgets"}),
            },
        )
        .await
        .expect("start run");
    assert_eq!(run.status, RunStatus::Running);
    assert_eq!(run.workflow_version, 1);
    assert_eq!(run.progress.waiting, 2);

    let tasks = client
        .list_tasks(TaskFilter {
            run_id: Some(run.id.clone()),
            limit: 50,
            ..TaskFilter::default()
        })
        .await
        .expect("list tasks");
    assert_eq!(tasks.len(), 2);
    let api_task = tasks
        .iter()
        .find(|task| task.node_id == "review-api")
        .expect("api task");
    let ui_task = tasks
        .iter()
        .find(|task| task.node_id == "review-ui")
        .expect("ui task");

    let task_detail = client
        .get_task(&api_task.task_id)
        .await
        .expect("task detail");
    assert_eq!(task_detail.status, NodeStatus::Waiting);
    assert_eq!(
        task_detail.upstream.get("start").expect("upstream").status,
        NodeStatus::Succeeded
    );
    assert!(task_detail.reply_spec.output.fields.contains_key("risk"));
    assert!(task_detail.completion.is_none());

    let completion = client
        .complete_task(
            &api_task.task_id,
            reply(Decision::Approve, "LGTM", json!({"risk": "low"})),
        )
        .await
        .expect("complete api task");
    assert_eq!(completion.node_status, NodeStatus::Succeeded);
    assert!(!completion.idempotent);

    let retry = client
        .complete_task(
            &api_task.task_id,
            reply(Decision::Approve, "LGTM", json!({"risk": "low"})),
        )
        .await
        .expect("idempotent retry");
    assert!(retry.idempotent);

    client
        .complete_task(
            &ui_task.task_id,
            reply(Decision::Approve, "UI looks fine", json!({})),
        )
        .await
        .expect("complete ui task");

    let detail = wait_for_run_status(client, &run.id, RunStatus::Succeeded).await;
    assert_eq!(detail.run.workflow, "api-happy");
    assert_eq!(detail.input, json!({"repo": "acme/widgets"}));
    assert_eq!(detail.nodes.len(), 5);
    assert!(detail
        .events
        .iter()
        .any(|event| event.kind == "run_succeeded"));
    let cooldown = detail
        .nodes
        .iter()
        .find(|node| node.node_id == "cooldown")
        .expect("cooldown node");
    assert_eq!(cooldown.status, NodeStatus::Succeeded);

    let workflows = client.list_workflows().await.expect("list workflows");
    assert_eq!(workflows.len(), 1);
    assert_eq!(workflows[0].name, "api-happy");
    assert_eq!(workflows[0].latest_version, 1);
    assert_eq!(workflows[0].run_counts.succeeded, 1);

    let runs = client
        .list_runs(RunFilter {
            workflow: Some("api-happy".to_string()),
            status: Some(RunStatus::Succeeded),
            limit: 50,
            offset: 0,
        })
        .await
        .expect("list runs");
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].id, run.id);

    let version = client
        .get_workflow_version("api-happy", 1)
        .await
        .expect("workflow version");
    assert_eq!(version.version, 1);
    assert!(version.yaml.contains("api-happy"));

    server.stop().await;
}

#[tokio::test]
async fn api_complete_with_content_returns_200_and_get_task_exposes_it() {
    let server = TestServer::start().await;
    let client = &server.client;

    client
        .define_workflow(CONFLICT_YAML)
        .await
        .expect("define content workflow");
    let run = client
        .start_run("api-conflict", StartRunRequest::default())
        .await
        .expect("start run");
    let tasks = client
        .list_tasks(TaskFilter {
            run_id: Some(run.id.clone()),
            ..TaskFilter::default()
        })
        .await
        .expect("list tasks");
    assert_eq!(tasks.len(), 1);
    let task_id = &tasks[0].task_id;

    let response = reqwest::Client::new()
        .post(format!("{}/api/tasks/{task_id}/complete", server.base_url))
        .json(&json!({
            "decision": "approve",
            "summary": "api content",
            "output": {},
            "content": "  API body\nline two  "
        }))
        .send()
        .await
        .expect("post completion");
    assert_eq!(response.status(), reqwest::StatusCode::OK);

    let detail = client.get_task(task_id).await.expect("get task");
    assert_eq!(
        detail.completion.expect("completion").content.as_deref(),
        Some("API body\nline two")
    );
    let run_detail = client.get_run(&run.id).await.expect("run detail");
    assert_eq!(
        run_detail
            .nodes
            .iter()
            .find(|node| node.node_id == "work")
            .expect("work node")
            .content
            .as_deref(),
        Some("API body\nline two")
    );

    server.stop().await;
}

#[tokio::test]
async fn api_validation_and_conflict_errors() {
    let server = TestServer::start().await;
    let client = &server.client;

    let error = client
        .define_workflow(INVALID_YAML)
        .await
        .expect_err("invalid name is rejected");
    match error {
        ClientError::Api {
            status,
            code,
            details,
            ..
        } => {
            assert_eq!(status, 400);
            assert_eq!(code, "validation_error");
            assert!(details.iter().any(|detail| detail.path == "name"));
        }
        other => panic!("expected 400 validation error, got {other:?}"),
    }

    let oversized = format!("name: too-big\n# {}\n", "x".repeat(MAX_BODY_BYTES + 1));
    let error = client
        .define_workflow(&oversized)
        .await
        .expect_err("oversized body is rejected");
    match error {
        ClientError::Api { status, code, .. } => {
            assert_eq!(status, 400);
            assert_eq!(code, "payload_too_large");
        }
        other => panic!("expected payload_too_large, got {other:?}"),
    }

    client
        .define_workflow(CONFLICT_YAML)
        .await
        .expect("define conflict workflow");
    let run = client
        .start_run("api-conflict", StartRunRequest::default())
        .await
        .expect("start run");
    let tasks = client
        .list_tasks(TaskFilter {
            run_id: Some(run.id.clone()),
            ..TaskFilter::default()
        })
        .await
        .expect("list tasks");
    assert_eq!(tasks.len(), 1);

    let cancelled = client.cancel_run(&run.id).await.expect("cancel run");
    assert_eq!(cancelled.status, RunStatus::Cancelled);

    let error = client
        .complete_task(
            &tasks[0].task_id,
            reply(Decision::Approve, "too late", json!({})),
        )
        .await
        .expect_err("late completion is rejected");
    match error {
        ClientError::Api { status, code, .. } => {
            assert_eq!(status, 409);
            assert_eq!(code, "task_not_waiting");
        }
        other => panic!("expected 409 conflict, got {other:?}"),
    }

    let remaining = client
        .list_tasks(TaskFilter {
            run_id: Some(run.id.clone()),
            ..TaskFilter::default()
        })
        .await
        .expect("list tasks after cancel");
    assert!(remaining.is_empty());

    let error = client
        .cancel_run(&run.id)
        .await
        .expect_err("cancel is only valid while running");
    match error {
        ClientError::Api { status, code, .. } => {
            assert_eq!(status, 409);
            assert_eq!(code, "run_not_running");
        }
        other => panic!("expected 409 conflict, got {other:?}"),
    }

    let error = client
        .get_run("missing-run")
        .await
        .expect_err("unknown run is not found");
    match error {
        ClientError::Api { status, code, .. } => {
            assert_eq!(status, 404);
            assert_eq!(code, "not_found");
        }
        other => panic!("expected 404 not found, got {other:?}"),
    }

    server.stop().await;
}

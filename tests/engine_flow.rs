use std::time::Duration;

use serde_json::{json, Value};
use tempfile::TempDir;

use lightflow::db;
use lightflow::engine::{Engine, Scheduler};
use lightflow::error::AppError;
use lightflow::model::definition::NodeType;
use lightflow::model::run::{NodeStatus, RunFilter, RunStatus, StartRunRequest};
use lightflow::model::task::{
    CompleteTaskRequest, Decision, TaskFilter, TaskSummary, CONTENT_MAX_LEN,
};

async fn setup() -> (TempDir, Engine) {
    let dir = tempfile::tempdir().expect("temp dir");
    let pool = db::open_migrated(dir.path().join("lightflow.db"))
        .await
        .expect("open database");
    (dir, Engine::new(pool))
}

fn reply(decision: Decision, summary: &str, output: Value) -> CompleteTaskRequest {
    CompleteTaskRequest {
        decision,
        summary: summary.to_string(),
        output,
        content: None,
        actor: Some("tester".to_string()),
    }
}

async fn task_id(engine: &Engine, run_id: &str, node_id: &str) -> String {
    engine
        .get_run(run_id)
        .await
        .expect("run detail")
        .nodes
        .into_iter()
        .find(|node| node.node_id == node_id)
        .expect("node present")
        .task_id
}

async fn tasks_for_run(engine: &Engine, run_id: &str) -> Vec<TaskSummary> {
    engine
        .list_tasks(&TaskFilter {
            run_id: Some(run_id.to_string()),
            limit: 500,
            ..TaskFilter::default()
        })
        .await
        .expect("task list")
}

fn validation_paths(error: AppError) -> Vec<String> {
    match error {
        AppError::Validation(report) => report.errors.into_iter().map(|error| error.path).collect(),
        other => panic!("expected validation error, got {other}"),
    }
}

fn conflict_code(error: AppError) -> &'static str {
    match error {
        AppError::Conflict { code, .. } => code,
        other => panic!("expected conflict, got {other}"),
    }
}

const HAPPY: &str = r#"
name: happy
description: core happy path
policy:
  join: all
  on_failure: fail_run
nodes:
  - id: start
    type: noop
    title: Start
  - id: api
    type: agent
    title: Review API
    instructions: |
      Inspect the API diff.
    needs: [start]
    output:
      fields:
        risk:
          type: string
          required: true
          enum: [low, medium, high]
  - id: ui
    type: agent
    title: Review UI
    instructions: Inspect the UI diff.
    needs: [start]
  - id: both
    type: join
    title: Both reviews
    needs: [api, ui]
  - id: cooldown
    type: delay
    title: Cooldown
    duration: 100ms
    needs: [both]
  - id: after
    type: agent
    title: After
    instructions: Finish up.
    needs: [cooldown]
"#;

#[tokio::test]
async fn happy_path_agents_join_delay_and_success() {
    let (_dir, engine) = setup().await;
    let defined = engine.define_workflow(HAPPY).await.expect("define");
    assert!(defined.created);
    assert_eq!(defined.version, 1);
    assert_eq!(defined.node_count, 6);
    assert_eq!(defined.hash.len(), 64);

    let again = engine
        .define_workflow(HAPPY)
        .await
        .expect("idempotent define");
    assert!(!again.created);
    assert_eq!(again.version, 1);
    assert_eq!(again.hash, defined.hash);

    let run = engine
        .start_run("happy", StartRunRequest::default())
        .await
        .expect("start run");
    assert_eq!(run.status, RunStatus::Running);
    assert_eq!(run.progress.total, 6);
    assert_eq!(run.progress.succeeded, 1);
    assert_eq!(run.progress.waiting, 2);
    assert_eq!(run.progress.pending, 3);

    let tasks = tasks_for_run(&engine, &run.id).await;
    assert_eq!(tasks.len(), 2);
    let api_task = tasks
        .iter()
        .find(|task| task.node_id == "api")
        .expect("api task")
        .clone();
    let ui_task = tasks
        .iter()
        .find(|task| task.node_id == "ui")
        .expect("ui task")
        .clone();
    assert!(api_task.instructions_preview.contains("API"));
    assert_eq!(api_task.workflow_version, 1);

    let api_detail = engine
        .get_task(&api_task.task_id)
        .await
        .expect("task detail");
    assert_eq!(api_detail.node_type, NodeType::Agent);
    assert!(api_detail.upstream.contains_key("start"));
    assert_eq!(
        api_detail.reply_spec.decision.allowed,
        vec![Decision::Approve, Decision::Reject]
    );
    assert!(api_detail.completion.is_none());
    assert_eq!(
        api_detail
            .reply_spec
            .output
            .fields
            .get("risk")
            .expect("risk field")
            .enum_values
            .as_ref()
            .expect("enum")
            .len(),
        3
    );

    let api_result = engine
        .complete_task(
            &api_task.task_id,
            reply(Decision::Approve, "api ok", json!({"risk": "low"})),
        )
        .await
        .expect("complete api");
    assert!(!api_result.idempotent);
    assert_eq!(api_result.node_status, NodeStatus::Succeeded);
    assert_eq!(api_result.run_status, RunStatus::Running);

    let ui_result = engine
        .complete_task(
            &ui_task.task_id,
            reply(Decision::Approve, "ui ok", json!({})),
        )
        .await
        .expect("complete ui");
    assert_eq!(ui_result.node_status, NodeStatus::Succeeded);

    let midway = engine.get_run(&run.id).await.expect("midway detail");
    assert_eq!(midway.run.status, RunStatus::Running);
    let cooldown_node = midway
        .nodes
        .iter()
        .find(|node| node.node_id == "cooldown")
        .expect("cooldown node");
    assert_eq!(cooldown_node.status, NodeStatus::Waiting);
    assert!(cooldown_node.not_before.is_some());
    assert!(midway
        .nodes
        .iter()
        .any(|node| node.node_id == "after" && node.status == NodeStatus::Pending));

    assert_eq!(engine.tick().await.expect("tick early"), 0);
    assert!(tasks_for_run(&engine, &run.id).await.is_empty());

    tokio::time::sleep(Duration::from_millis(150)).await;
    assert!(engine.tick().await.expect("tick due") >= 1);

    let after_tasks = tasks_for_run(&engine, &run.id).await;
    assert_eq!(after_tasks.len(), 1);
    assert_eq!(after_tasks[0].node_id, "after");
    let after_task = after_tasks[0].clone();

    let after_detail = engine
        .get_task(&after_task.task_id)
        .await
        .expect("after detail");
    for ancestor in ["start", "api", "ui", "both", "cooldown"] {
        assert!(after_detail.upstream.contains_key(ancestor), "{ancestor}");
    }
    assert_eq!(
        after_detail
            .upstream
            .get("api")
            .expect("api upstream")
            .output,
        Some(json!({"risk": "low"}))
    );

    let final_result = engine
        .complete_task(
            &after_task.task_id,
            reply(Decision::Approve, "done", json!({})),
        )
        .await
        .expect("complete after");
    assert_eq!(final_result.run_status, RunStatus::Succeeded);

    let detail = engine.get_run(&run.id).await.expect("final detail");
    assert_eq!(detail.run.status, RunStatus::Succeeded);
    assert_eq!(detail.run.progress.succeeded, 6);
    assert_eq!(detail.input, json!({}));
    assert_eq!(detail.definition.name, "happy");
    assert!(detail.yaml.contains("Cooldown"));
    assert!(detail
        .nodes
        .iter()
        .all(|node| node.status == NodeStatus::Succeeded));
    let event_kinds: Vec<&str> = detail
        .events
        .iter()
        .map(|event| event.kind.as_str())
        .collect();
    for expected in [
        "run_started",
        "node_waiting",
        "agent_completed",
        "node_succeeded",
        "run_succeeded",
    ] {
        assert!(event_kinds.contains(&expected), "{event_kinds:?}");
    }

    let tasks_after = engine
        .list_tasks(&TaskFilter::default())
        .await
        .expect("empty tasks");
    assert!(tasks_after.is_empty());

    let runs = engine
        .list_runs(&RunFilter {
            workflow: Some("happy".to_string()),
            status: Some(RunStatus::Succeeded),
            ..RunFilter::default()
        })
        .await
        .expect("run list");
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].id, run.id);
}

#[tokio::test]
async fn version_pinning_and_history_hash_rules() {
    let (_dir, engine) = setup().await;
    let v1 = r#"
name: pinned
nodes:
  - id: only
    type: noop
    title: One
"#;
    let v2 = r#"
name: pinned
nodes:
  - id: only
    type: noop
    title: Two
"#;
    let first = engine.define_workflow(v1).await.expect("v1");
    assert_eq!((first.version, first.created), (1, true));

    let run1 = engine
        .start_run(
            "pinned",
            StartRunRequest {
                version: Some(1),
                input: json!({}),
            },
        )
        .await
        .expect("run v1");
    let detail1 = engine.get_run(&run1.id).await.expect("detail v1");
    assert_eq!(detail1.definition.nodes[0].title, "One");
    assert!(detail1.yaml.contains("One"));

    let second = engine.define_workflow(v2).await.expect("v2");
    assert_eq!((second.version, second.created), (2, true));

    let third = engine.define_workflow(v1).await.expect("v1 again");
    assert_eq!(
        (third.version, third.created),
        (3, true),
        "history hash does not dedupe"
    );

    let fourth = engine.define_workflow(v1).await.expect("latest again");
    assert_eq!((fourth.version, fourth.created), (3, false));
    assert_eq!(fourth.hash, first.hash);

    let run_latest = engine
        .start_run("pinned", StartRunRequest::default())
        .await
        .expect("run latest");
    let detail_latest = engine.get_run(&run_latest.id).await.expect("latest detail");
    assert_eq!(detail_latest.run.workflow_version, 3);
    assert_eq!(detail_latest.definition.nodes[0].title, "One");

    let detail1_after = engine.get_run(&run1.id).await.expect("old detail");
    assert_eq!(detail1_after.run.workflow_version, 1);
    assert_eq!(detail1_after.definition.nodes[0].title, "One");

    let workflow = engine
        .get_workflow("pinned")
        .await
        .expect("workflow detail");
    assert_eq!(workflow.latest_version, 3);
    assert_eq!(workflow.versions.len(), 3);
    assert_eq!(
        workflow
            .versions
            .iter()
            .map(|version| version.version)
            .collect::<Vec<_>>(),
        vec![3, 2, 1]
    );
    assert_eq!(workflow.description, None);

    let version1 = engine
        .get_workflow_version("pinned", 1)
        .await
        .expect("version detail");
    assert_eq!(version1.definition.nodes[0].title, "One");
    assert_eq!(version1.hash, first.hash);
    assert!(matches!(
        engine.get_workflow_version("pinned", 99).await,
        Err(AppError::NotFound { .. })
    ));

    let list = engine.list_workflows(50, 0).await.expect("workflow list");
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].name, "pinned");
    assert_eq!(list[0].latest_version, 3);
    assert_eq!(list[0].run_counts.succeeded, 2);
    assert!(list[0].last_run.is_some());
}

#[tokio::test]
async fn input_validation_is_strict() {
    let (_dir, engine) = setup().await;
    let yaml = r#"
name: input-check
input:
  fields:
    repo:
      type: string
      required: true
    pr:
      type: integer
      required: true
    flag:
      type: boolean
      required: false
    tags:
      type: array
      required: false
nodes:
  - id: start
    type: noop
    title: Start
"#;
    engine.define_workflow(yaml).await.expect("define");

    let missing = engine
        .start_run("input-check", StartRunRequest::default())
        .await
        .expect_err("missing input");
    let paths = validation_paths(missing);
    assert!(paths.contains(&"input.repo".to_string()));
    assert!(paths.contains(&"input.pr".to_string()));

    let wrong_type = engine
        .start_run(
            "input-check",
            StartRunRequest {
                version: None,
                input: json!({"repo": "owner/name", "pr": "not-a-number"}),
            },
        )
        .await
        .expect_err("wrong type");
    assert_eq!(validation_paths(wrong_type), vec!["input.pr"]);

    let unknown = engine
        .start_run(
            "input-check",
            StartRunRequest {
                version: None,
                input: json!({"repo": "owner/name", "pr": 1, "nope": true}),
            },
        )
        .await
        .expect_err("unknown field");
    assert_eq!(validation_paths(unknown), vec!["input.nope"]);

    let null = engine
        .start_run(
            "input-check",
            StartRunRequest {
                version: None,
                input: json!({"repo": null, "pr": 1}),
            },
        )
        .await
        .expect_err("null");
    assert_eq!(validation_paths(null), vec!["input.repo"]);

    let not_object = engine
        .start_run(
            "input-check",
            StartRunRequest {
                version: None,
                input: json!([]),
            },
        )
        .await
        .expect_err("not object");
    assert_eq!(validation_paths(not_object), vec!["input"]);

    let valid = engine
        .start_run(
            "input-check",
            StartRunRequest {
                version: None,
                input: json!({"repo": "owner/name", "pr": 7, "tags": ["a"]}),
            },
        )
        .await
        .expect("valid input");
    assert_eq!(valid.status, RunStatus::Succeeded);

    let no_input = r#"
name: no-input
nodes:
  - id: start
    type: noop
    title: Start
"#;
    engine.define_workflow(no_input).await.expect("no input");
    let extra = engine
        .start_run(
            "no-input",
            StartRunRequest {
                version: None,
                input: json!({"unexpected": 1}),
            },
        )
        .await
        .expect_err("extra field");
    assert_eq!(validation_paths(extra), vec!["input.unexpected"]);

    let empty = engine
        .start_run("no-input", StartRunRequest::default())
        .await
        .expect("empty input");
    assert_eq!(empty.status, RunStatus::Succeeded);
}

const FAIL_RUN: &str = r#"
name: fail-run
nodes:
  - id: left
    type: agent
    title: Left
    instructions: Do the left thing.
  - id: right
    type: agent
    title: Right
    instructions: Do the right thing.
"#;

#[tokio::test]
async fn fail_run_cancels_the_rest_and_completion_is_idempotent() {
    let (_dir, engine) = setup().await;
    engine.define_workflow(FAIL_RUN).await.expect("define");
    let run = engine
        .start_run("fail-run", StartRunRequest::default())
        .await
        .expect("start");
    let left = task_id(&engine, &run.id, "left").await;
    let right = task_id(&engine, &run.id, "right").await;

    let rejected = engine
        .complete_task(&left, reply(Decision::Reject, "  left broke  ", json!({})))
        .await
        .expect("reject");
    assert_eq!(rejected.node_status, NodeStatus::Failed);
    assert_eq!(rejected.run_status, RunStatus::Failed);
    assert!(!rejected.idempotent);

    let detail = engine.get_run(&run.id).await.expect("detail");
    assert_eq!(detail.run.status, RunStatus::Failed);
    assert_eq!(detail.run.error.as_deref(), Some("left broke"));
    assert_eq!(detail.run.progress.failed, 1);
    assert_eq!(detail.run.progress.cancelled, 1);
    let right_node = detail
        .nodes
        .iter()
        .find(|node| node.node_id == "right")
        .expect("right node");
    assert_eq!(right_node.status, NodeStatus::Cancelled);
    let kinds: Vec<&str> = detail
        .events
        .iter()
        .map(|event| event.kind.as_str())
        .collect();
    for expected in [
        "node_failed",
        "node_cancelled",
        "run_failed",
        "agent_completed",
    ] {
        assert!(kinds.contains(&expected), "{kinds:?}");
    }
    assert!(tasks_for_run(&engine, &run.id).await.is_empty());

    let mut replay = reply(Decision::Reject, "left broke", json!({}));
    replay.actor = Some("another-agent".to_string());
    let replay = engine
        .complete_task(&left, replay)
        .await
        .expect("idempotent replay");
    assert!(replay.idempotent);
    assert_eq!(replay.node_status, NodeStatus::Failed);
    assert_eq!(replay.run_status, RunStatus::Failed);

    let different = engine
        .complete_task(
            &left,
            reply(Decision::Reject, "different summary", json!({})),
        )
        .await
        .expect_err("different payload");
    assert_eq!(conflict_code(different), "task_not_waiting");

    let cancelled_complete = engine
        .complete_task(&right, reply(Decision::Approve, "too late", json!({})))
        .await
        .expect_err("cancelled task");
    assert_eq!(conflict_code(cancelled_complete), "task_not_waiting");

    assert_eq!(
        detail
            .nodes
            .iter()
            .find(|node| node.node_id == "left")
            .expect("left node")
            .error
            .as_deref(),
        Some("left broke")
    );
}

#[tokio::test]
async fn continue_policy_keeps_independent_branches_running() {
    let (_dir, engine) = setup().await;
    let yaml = r#"
name: continue-policy
policy:
  on_failure: continue
nodes:
  - id: a
    type: agent
    title: A
    instructions: A.
  - id: b
    type: agent
    title: B
    instructions: B.
  - id: c
    type: agent
    title: C
    instructions: C.
  - id: join
    type: join
    title: Join A and B
    needs: [a, b]
"#;
    engine.define_workflow(yaml).await.expect("define");
    let run = engine
        .start_run("continue-policy", StartRunRequest::default())
        .await
        .expect("start");
    let a = task_id(&engine, &run.id, "a").await;
    let b = task_id(&engine, &run.id, "b").await;
    let c = task_id(&engine, &run.id, "c").await;

    let result = engine
        .complete_task(&a, reply(Decision::Reject, "a broke", json!({})))
        .await
        .expect("reject a");
    assert_eq!(result.run_status, RunStatus::Running);

    let after_a = engine.get_run(&run.id).await.expect("after a");
    assert_eq!(after_a.run.status, RunStatus::Running);
    // join(all) skips as soon as any dependency is failed, even while the
    // other dependency is still waiting.
    assert_eq!(
        after_a
            .nodes
            .iter()
            .find(|node| node.node_id == "join")
            .expect("join")
            .status,
        NodeStatus::Skipped
    );

    let b_result = engine
        .complete_task(&b, reply(Decision::Approve, "b ok", json!({})))
        .await
        .expect("complete b");
    assert_eq!(b_result.run_status, RunStatus::Running);
    let after_b = engine.get_run(&run.id).await.expect("after b");
    assert_eq!(
        after_b
            .nodes
            .iter()
            .find(|node| node.node_id == "join")
            .expect("join")
            .status,
        NodeStatus::Skipped
    );

    let c_result = engine
        .complete_task(&c, reply(Decision::Approve, "c ok", json!({})))
        .await
        .expect("complete c");
    assert_eq!(c_result.run_status, RunStatus::Failed);

    let final_detail = engine.get_run(&run.id).await.expect("final");
    assert_eq!(final_detail.run.status, RunStatus::Failed);
    assert_eq!(final_detail.run.error.as_deref(), Some("a broke"));
    assert_eq!(final_detail.run.progress.failed, 1);
    assert_eq!(final_detail.run.progress.skipped, 1);
    assert_eq!(final_detail.run.progress.succeeded, 2);
}

#[tokio::test]
async fn join_any_unblocks_after_the_first_success() {
    let (_dir, engine) = setup().await;
    let yaml = r#"
name: any-join
policy:
  join: any
nodes:
  - id: a
    type: agent
    title: A
    instructions: A.
  - id: b
    type: agent
    title: B
    instructions: B.
  - id: gate
    type: join
    title: Gate
    needs: [a, b]
  - id: done
    type: noop
    title: Done
    needs: [gate]
"#;
    engine.define_workflow(yaml).await.expect("define");
    let run = engine
        .start_run("any-join", StartRunRequest::default())
        .await
        .expect("start");
    let a = task_id(&engine, &run.id, "a").await;
    let b = task_id(&engine, &run.id, "b").await;

    let first = engine
        .complete_task(&a, reply(Decision::Approve, "a ok", json!({})))
        .await
        .expect("approve a");
    assert_eq!(first.run_status, RunStatus::Running);

    let detail = engine.get_run(&run.id).await.expect("detail");
    assert_eq!(
        detail
            .nodes
            .iter()
            .find(|node| node.node_id == "gate")
            .expect("gate")
            .status,
        NodeStatus::Succeeded
    );
    assert_eq!(
        detail
            .nodes
            .iter()
            .find(|node| node.node_id == "done")
            .expect("done")
            .status,
        NodeStatus::Succeeded
    );
    assert_eq!(detail.run.status, RunStatus::Running);
    assert_eq!(tasks_for_run(&engine, &run.id).await.len(), 1);
    assert_eq!(tasks_for_run(&engine, &run.id).await[0].node_id, "b");

    let second = engine
        .complete_task(&b, reply(Decision::Approve, "b ok", json!({})))
        .await
        .expect("approve b");
    assert_eq!(second.run_status, RunStatus::Succeeded);
}

#[tokio::test]
async fn cancel_run_cancels_waiting_tasks_and_late_completion_conflicts() {
    let (_dir, engine) = setup().await;
    let yaml = r#"
name: cancel-me
nodes:
  - id: only
    type: agent
    title: Only
    instructions: Do it.
"#;
    engine.define_workflow(yaml).await.expect("define");
    let run = engine
        .start_run("cancel-me", StartRunRequest::default())
        .await
        .expect("start");
    let only = task_id(&engine, &run.id, "only").await;
    assert_eq!(tasks_for_run(&engine, &run.id).await.len(), 1);

    let cancelled = engine.cancel_run(&run.id).await.expect("cancel");
    assert_eq!(cancelled.status, RunStatus::Cancelled);
    assert_eq!(cancelled.progress.cancelled, 1);
    assert!(tasks_for_run(&engine, &run.id).await.is_empty());

    let late = engine
        .complete_task(&only, reply(Decision::Approve, "late", json!({})))
        .await
        .expect_err("late complete");
    assert_eq!(conflict_code(late), "task_not_waiting");

    let again = engine.cancel_run(&run.id).await.expect_err("cancel twice");
    assert_eq!(conflict_code(again), "run_not_running");

    let detail = engine.get_run(&run.id).await.expect("detail");
    assert_eq!(detail.run.status, RunStatus::Cancelled);
    assert_eq!(detail.nodes[0].status, NodeStatus::Cancelled);
    assert!(detail
        .events
        .iter()
        .any(|event| event.kind == "run_cancelled"));
}

#[tokio::test]
async fn restart_reconciles_delays_and_waiting_agents() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("lightflow.db");
    let yaml = r#"
name: restart
nodes:
  - id: start
    type: noop
    title: Start
  - id: wait
    type: delay
    title: Wait
    duration: 30ms
    needs: [start]
  - id: work
    type: agent
    title: Work
    instructions: Work after the delay.
    needs: [wait]
"#;

    let engine = Engine::new(db::open_migrated(&path).await.expect("open"));
    engine.define_workflow(yaml).await.expect("define");
    let run = engine
        .start_run("restart", StartRunRequest::default())
        .await
        .expect("start");
    let before = engine.get_run(&run.id).await.expect("before restart");
    assert_eq!(
        before
            .nodes
            .iter()
            .find(|node| node.node_id == "wait")
            .expect("wait")
            .status,
        NodeStatus::Waiting
    );
    engine.pool().close().await;
    drop(engine);

    tokio::time::sleep(Duration::from_millis(45)).await;

    let engine = Engine::new(db::open_migrated(&path).await.expect("reopen"));
    engine.tick().await.expect("startup tick");
    let tasks = tasks_for_run(&engine, &run.id).await;
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0].node_id, "work");
    let work_task = tasks[0].task_id.clone();

    engine.pool().close().await;
    drop(engine);

    let engine = Engine::new(db::open_migrated(&path).await.expect("reopen 2"));
    let tasks = tasks_for_run(&engine, &run.id).await;
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0].node_id, "work");
    let result = engine
        .complete_task(&work_task, reply(Decision::Approve, "worked", json!({})))
        .await
        .expect("complete after restart");
    assert_eq!(result.run_status, RunStatus::Succeeded);
}

#[tokio::test]
async fn concurrent_identical_completions_are_idempotent() {
    let (_dir, engine) = setup().await;
    let yaml = r#"
name: idempotent
nodes:
  - id: only
    type: agent
    title: Only
    instructions: Only.
"#;
    engine.define_workflow(yaml).await.expect("define");
    let run = engine
        .start_run("idempotent", StartRunRequest::default())
        .await
        .expect("start");
    let only = task_id(&engine, &run.id, "only").await;

    let left = engine.clone();
    let right = engine.clone();
    let left_task = only.clone();
    let right_task = only.clone();
    let (left_result, right_result) = tokio::join!(
        left.complete_task(
            &left_task,
            reply(Decision::Approve, "same payload", json!({}))
        ),
        right.complete_task(
            &right_task,
            reply(Decision::Approve, "same payload", json!({}))
        )
    );
    let mut idempotent_flags = vec![
        left_result.expect("left completion").idempotent,
        right_result.expect("right completion").idempotent,
    ];
    idempotent_flags.sort_unstable();
    assert_eq!(idempotent_flags, vec![false, true]);

    let run_after = engine.get_run(&run.id).await.expect("run after");
    assert_eq!(run_after.run.status, RunStatus::Succeeded);

    let run2 = engine
        .start_run("idempotent", StartRunRequest::default())
        .await
        .expect("start second");
    let only2 = task_id(&engine, &run2.id, "only").await;
    let left = engine.clone();
    let right = engine.clone();
    let left_task = only2.clone();
    let right_task = only2.clone();
    let (approve, reject) = tokio::join!(
        left.complete_task(
            &left_task,
            reply(Decision::Approve, "approve wins?", json!({}))
        ),
        right.complete_task(
            &right_task,
            reply(Decision::Reject, "reject wins?", json!({}))
        )
    );
    let successes = usize::from(approve.is_ok()) + usize::from(reject.is_ok());
    assert_eq!(successes, 1);
    if let Err(error) = approve {
        assert_eq!(conflict_code(error), "task_not_waiting");
    }
    if let Err(error) = reject {
        assert_eq!(conflict_code(error), "task_not_waiting");
    }
}

#[tokio::test]
async fn completion_payload_is_validated_against_the_task_snapshot() {
    let (_dir, engine) = setup().await;
    let yaml = r#"
name: output-check
nodes:
  - id: only
    type: agent
    title: Only
    instructions: Produce a score.
    output:
      fields:
        score:
          type: integer
          required: true
        note:
          type: string
          required: false
"#;
    engine.define_workflow(yaml).await.expect("define");
    let run = engine
        .start_run("output-check", StartRunRequest::default())
        .await
        .expect("start");
    let only = task_id(&engine, &run.id, "only").await;

    let missing = engine
        .complete_task(&only, reply(Decision::Approve, "ok", json!({})))
        .await
        .expect_err("missing output");
    assert_eq!(validation_paths(missing), vec!["output.score"]);

    let wrong = engine
        .complete_task(
            &only,
            reply(Decision::Approve, "ok", json!({"score": "high"})),
        )
        .await
        .expect_err("wrong type");
    assert_eq!(validation_paths(wrong), vec!["output.score"]);

    let unknown = engine
        .complete_task(
            &only,
            reply(Decision::Approve, "ok", json!({"score": 1, "extra": true})),
        )
        .await
        .expect_err("unknown output");
    assert_eq!(validation_paths(unknown), vec!["output.extra"]);

    let blank = engine
        .complete_task(&only, reply(Decision::Approve, "   ", json!({"score": 1})))
        .await
        .expect_err("blank summary");
    assert_eq!(validation_paths(blank), vec!["summary"]);

    let long_actor = CompleteTaskRequest {
        decision: Decision::Approve,
        summary: "ok".to_string(),
        output: json!({"score": 9}),
        content: None,
        actor: Some("x".repeat(129)),
    };
    let actor_error = engine
        .complete_task(&only, long_actor)
        .await
        .expect_err("long actor");
    assert_eq!(validation_paths(actor_error), vec!["actor"]);

    let result = engine
        .complete_task(
            &only,
            reply(Decision::Approve, "ok", json!({"score": 9, "note": "fine"})),
        )
        .await
        .expect("valid completion");
    assert_eq!(result.run_status, RunStatus::Succeeded);

    let task = engine.get_task(&only).await.expect("task detail");
    assert_eq!(task.status, NodeStatus::Succeeded);
    let completion = task.completion.expect("completion");
    assert_eq!(completion.decision, Some(Decision::Approve));
    assert_eq!(completion.summary.as_deref(), Some("ok"));
    assert_eq!(completion.output, Some(json!({"score": 9, "note": "fine"})));
    assert_eq!(completion.actor.as_deref(), Some("tester"));

    let mut replay = reply(Decision::Approve, "ok", json!({"score": 9, "note": "fine"}));
    replay.actor = Some("other".to_string());
    let replay = engine.complete_task(&only, replay).await.expect("replay");
    assert!(replay.idempotent);
}

#[tokio::test]
async fn node_level_failure_policy_overrides_the_workflow_policy() {
    let (_dir, engine) = setup().await;

    // Workflow fails the run, but this node opts into "continue".
    let soft = r#"
name: soft-failure
policy:
  on_failure: fail_run
nodes:
  - id: soft
    type: agent
    title: Soft
    instructions: Soft failure.
    on_failure: continue
  - id: other
    type: agent
    title: Other
    instructions: Keep going.
"#;
    engine.define_workflow(soft).await.expect("define soft");
    let run = engine
        .start_run("soft-failure", StartRunRequest::default())
        .await
        .expect("start soft");
    let soft_task = task_id(&engine, &run.id, "soft").await;
    let result = engine
        .complete_task(
            &soft_task,
            reply(Decision::Reject, "soft failed", json!({})),
        )
        .await
        .expect("reject soft");
    assert_eq!(result.run_status, RunStatus::Running);
    assert_eq!(tasks_for_run(&engine, &run.id).await.len(), 1);

    // Workflow continues, but this node opts into "fail_run".
    let hard = r#"
name: hard-failure
policy:
  on_failure: continue
nodes:
  - id: hard
    type: agent
    title: Hard
    instructions: Hard failure.
    on_failure: fail_run
  - id: other
    type: agent
    title: Other
    instructions: Gets cancelled.
"#;
    engine.define_workflow(hard).await.expect("define hard");
    let run = engine
        .start_run("hard-failure", StartRunRequest::default())
        .await
        .expect("start hard");
    let hard_task = task_id(&engine, &run.id, "hard").await;
    let result = engine
        .complete_task(
            &hard_task,
            reply(Decision::Reject, "hard failed", json!({})),
        )
        .await
        .expect("reject hard");
    assert_eq!(result.run_status, RunStatus::Failed);
    let detail = engine.get_run(&run.id).await.expect("detail");
    assert_eq!(
        detail
            .nodes
            .iter()
            .find(|node| node.node_id == "other")
            .expect("other")
            .status,
        NodeStatus::Cancelled
    );
}

#[tokio::test]
async fn skips_propagate_transitively_through_join_chains() {
    let (_dir, engine) = setup().await;
    let yaml = r#"
name: skip-chain
policy:
  on_failure: continue
nodes:
  - id: a
    type: agent
    title: A
    instructions: A.
  - id: b
    type: noop
    title: B
  - id: j1
    type: join
    title: J1
    needs: [a, b]
  - id: j2
    type: join
    title: J2
    needs: [j1, b]
  - id: tail
    type: agent
    title: Tail
    instructions: Never runs.
    needs: [j2]
"#;
    engine.define_workflow(yaml).await.expect("define");
    let run = engine
        .start_run("skip-chain", StartRunRequest::default())
        .await
        .expect("start");
    let a = task_id(&engine, &run.id, "a").await;
    engine
        .complete_task(&a, reply(Decision::Reject, "a failed", json!({})))
        .await
        .expect("reject");

    let detail = engine.get_run(&run.id).await.expect("detail");
    let status = |node_id: &str| {
        detail
            .nodes
            .iter()
            .find(|node| node.node_id == node_id)
            .expect("node")
            .status
    };
    assert_eq!(status("a"), NodeStatus::Failed);
    assert_eq!(status("j1"), NodeStatus::Skipped);
    assert_eq!(status("j2"), NodeStatus::Skipped);
    assert_eq!(status("tail"), NodeStatus::Skipped);
    assert_eq!(detail.run.status, RunStatus::Failed);
    assert!(tasks_for_run(&engine, &run.id).await.is_empty());
}

#[tokio::test]
async fn running_runs_advance_with_the_pinned_definition() {
    let (_dir, engine) = setup().await;
    let v1 = r#"
name: pinned-advance
policy:
  on_failure: continue
nodes:
  - id: first
    type: agent
    title: First v1
    instructions: First.
  - id: tail
    type: noop
    title: Tail v1
    needs: [first]
"#;
    let v2 = r#"
name: pinned-advance
policy:
  on_failure: fail_run
nodes:
  - id: first
    type: agent
    title: First v2
    instructions: First.
  - id: tail
    type: noop
    title: Tail v2
    needs: [first]
"#;
    engine.define_workflow(v1).await.expect("v1");
    let run = engine
        .start_run("pinned-advance", StartRunRequest::default())
        .await
        .expect("start");
    let first = task_id(&engine, &run.id, "first").await;

    engine.define_workflow(v2).await.expect("v2");
    let result = engine
        .complete_task(&first, reply(Decision::Reject, "v1 semantics", json!({})))
        .await
        .expect("reject");

    // v1 continues, skips the AND-join tail, then reports a failed run.
    // v2 would have cancelled the tail instead.
    assert_eq!(result.run_status, RunStatus::Failed);
    let detail = engine.get_run(&run.id).await.expect("detail");
    assert_eq!(detail.run.workflow_version, 1);
    let tail = detail
        .nodes
        .iter()
        .find(|node| node.node_id == "tail")
        .expect("tail");
    assert_eq!(tail.status, NodeStatus::Skipped);
    assert_eq!(tail.title, "Tail v1");
}

#[tokio::test]
async fn scheduler_advances_delays_without_manual_ticks() {
    let (_dir, engine) = setup().await;
    let yaml = r#"
name: scheduled
nodes:
  - id: start
    type: noop
    title: Start
  - id: wait
    type: delay
    title: Wait
    duration: 100ms
    needs: [start]
  - id: work
    type: agent
    title: Work
    instructions: Finish up.
    needs: [wait]
"#;
    engine.define_workflow(yaml).await.expect("define");
    let run = engine
        .start_run("scheduled", StartRunRequest::default())
        .await
        .expect("start");

    let scheduler = Scheduler::new(engine.clone());
    let shutdown = scheduler.cancel_token();
    let handle = tokio::spawn(scheduler.run());

    let work = tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            if let Some(task) = tasks_for_run(&engine, &run.id).await.into_iter().next() {
                return task;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("scheduler should make the delayed agent ready");
    assert_eq!(work.node_id, "work");

    let result = engine
        .complete_task(
            &work.task_id,
            reply(Decision::Approve, "finished", json!({})),
        )
        .await
        .expect("complete");
    assert_eq!(result.run_status, RunStatus::Succeeded);

    shutdown.cancel();
    tokio::time::timeout(Duration::from_secs(3), handle)
        .await
        .expect("scheduler stops on shutdown")
        .expect("scheduler task joins")
        .expect("scheduler returns ok");
}

const CONTENT_CHAIN: &str = r#"
name: content-chain
nodes:
  - id: first
    type: agent
    title: First agent
    instructions: Produce the completion content.
  - id: second
    type: agent
    title: Second agent
    instructions: Read the upstream content.
    needs: [first]
"#;

#[tokio::test]
async fn content_persists_to_task_run_and_downstream_upstream() {
    let (_dir, engine) = setup().await;
    engine
        .define_workflow(CONTENT_CHAIN)
        .await
        .expect("define content chain");
    let run = engine
        .start_run("content-chain", StartRunRequest::default())
        .await
        .expect("start run");
    let first = tasks_for_run(&engine, &run.id)
        .await
        .into_iter()
        .find(|task| task.node_id == "first")
        .expect("first task");

    let raw_content = "  First finding\nsecond line  ";
    let normalized = "First finding\nsecond line";
    let mut request = reply(Decision::Approve, "first done", json!({}));
    request.content = Some(raw_content.to_string());
    let result = engine
        .complete_task(&first.task_id, request.clone())
        .await
        .expect("complete first");
    assert!(!result.idempotent);

    let first_detail = engine.get_task(&first.task_id).await.expect("first detail");
    let completion = first_detail.completion.expect("first completion");
    assert_eq!(completion.content.as_deref(), Some(normalized));

    let run_detail = engine.get_run(&run.id).await.expect("run detail");
    let first_node = run_detail
        .nodes
        .iter()
        .find(|node| node.node_id == "first")
        .expect("first node");
    assert_eq!(first_node.content.as_deref(), Some(normalized));
    let agent_completed = run_detail
        .events
        .iter()
        .find(|event| event.kind == "agent_completed" && event.node_id.as_deref() == Some("first"))
        .expect("agent_completed event");
    assert!(
        agent_completed.payload.get("content").is_none(),
        "agent_completed must not inline the completion content"
    );

    let second = tasks_for_run(&engine, &run.id)
        .await
        .into_iter()
        .find(|task| task.node_id == "second")
        .expect("second task");
    let second_detail = engine
        .get_task(&second.task_id)
        .await
        .expect("second detail");
    assert_eq!(
        second_detail
            .upstream
            .get("first")
            .expect("first upstream")
            .content
            .as_deref(),
        Some(normalized)
    );

    let replay = engine
        .complete_task(&first.task_id, request.clone())
        .await
        .expect("identical retry is idempotent");
    assert!(replay.idempotent);

    let mut changed = request;
    changed.content = Some("different body".to_string());
    let conflict = engine
        .complete_task(&first.task_id, changed)
        .await
        .expect_err("different content conflicts");
    assert_eq!(conflict_code(conflict), "task_not_waiting");
}

#[tokio::test]
async fn content_validation_and_whitespace_only_normalization() {
    let (_dir, engine) = setup().await;
    engine
        .define_workflow(CONTENT_CHAIN)
        .await
        .expect("define content chain");
    let run = engine
        .start_run("content-chain", StartRunRequest::default())
        .await
        .expect("start run");
    let first = tasks_for_run(&engine, &run.id)
        .await
        .into_iter()
        .find(|task| task.node_id == "first")
        .expect("first task");

    let mut too_long = reply(Decision::Approve, "too long", json!({}));
    too_long.content = Some("x".repeat(CONTENT_MAX_LEN + 1));
    let error = engine
        .complete_task(&first.task_id, too_long)
        .await
        .expect_err("oversized content is rejected");
    assert_eq!(validation_paths(error), vec!["content"]);

    let mut whitespace = reply(Decision::Approve, "blank content", json!({}));
    whitespace.content = Some(" \n\t  ".to_string());
    engine
        .complete_task(&first.task_id, whitespace)
        .await
        .expect("whitespace-only content is accepted as absent");

    let detail = engine.get_task(&first.task_id).await.expect("first detail");
    assert_eq!(
        detail.completion.expect("completion").content,
        None,
        "whitespace-only content stores as null"
    );
    let run_detail = engine.get_run(&run.id).await.expect("run detail");
    assert_eq!(
        run_detail
            .nodes
            .iter()
            .find(|node| node.node_id == "first")
            .expect("first node")
            .content,
        None
    );

    // Exactly the maximum length is accepted.
    let second_run = engine
        .start_run("content-chain", StartRunRequest::default())
        .await
        .expect("start second run");
    let second_first = tasks_for_run(&engine, &second_run.id)
        .await
        .into_iter()
        .find(|task| task.node_id == "first")
        .expect("second run first task");
    let max_content = "y".repeat(CONTENT_MAX_LEN);
    let mut max_request = reply(Decision::Approve, "max content", json!({}));
    max_request.content = Some(max_content.clone());
    engine
        .complete_task(&second_first.task_id, max_request)
        .await
        .expect("content at the maximum length is accepted");
    let max_detail = engine
        .get_task(&second_first.task_id)
        .await
        .expect("max detail");
    assert_eq!(
        max_detail.completion.expect("completion").content,
        Some(max_content)
    );
}

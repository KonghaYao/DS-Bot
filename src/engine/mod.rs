//! Engine: serialized write operations over SQLite plus the pure advance
//! planner in [`advance`]. Reads live in [`read`] and the scheduler in
//! [`scheduler`].

mod advance;
mod read;
mod scheduler;

pub use advance::{plan_advance, AdvanceNode, AdvancePlan, Transition};
pub use read::{DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT};
pub use scheduler::{Scheduler, TICK_INTERVAL};

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use serde_json::{json, Value};
use sqlx::{Row, Sqlite, SqlitePool, Transaction};
use tokio::sync::{Mutex, Notify};
use uuid::Uuid;

use crate::error::{AppError, Result, ValidationError, ValidationReport};
use crate::model::definition::{
    content_hash, definition_from_json, definition_to_json, parse_definition, parse_duration_ms,
    FailurePolicy, JoinMode, NodeType,
};
use crate::model::field::{validate_value_set, FieldSpec};
use crate::model::now_ms;
use crate::model::run::{NodeStatus, RunStatus, RunSummary, StartRunRequest};
use crate::model::task::{
    CompleteTaskRequest, CompleteTaskResult, Decision, ACTOR_MAX_LEN, CONTENT_MAX_LEN,
    SUMMARY_MAX_LEN,
};
use crate::model::workflow::DefineResult;

#[derive(Clone)]
pub struct Engine {
    pool: SqlitePool,
    write_lock: Arc<Mutex<()>>,
    notify: Arc<Notify>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AdvanceOutcome {
    pub transitions: usize,
    pub run_status: Option<RunStatus>,
}

impl Engine {
    pub fn new(pool: SqlitePool) -> Self {
        Self {
            pool,
            write_lock: Arc::new(Mutex::new(())),
            notify: Arc::new(Notify::new()),
        }
    }

    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }

    /// Wake handle for the scheduler. The engine notifies after every commit
    /// that may change DAG state.
    pub fn notifier(&self) -> Arc<Notify> {
        Arc::clone(&self.notify)
    }

    /// Define a workflow version. Validation and hashing happen before the
    /// write lock; latest-version comparison and insertion are serialized.
    pub async fn define_workflow(&self, yaml: &str) -> Result<DefineResult> {
        let definition = parse_definition(yaml)?;
        let hash = content_hash(&definition)?;
        let definition_json = definition_to_json(&definition)?;
        let node_count = u32::try_from(definition.nodes.len())
            .map_err(|_| AppError::internal("workflow node count does not fit u32"))?;
        let name = definition.name.clone();

        let _guard = self.write_lock.lock().await;
        let mut tx = self.pool.begin().await?;

        let latest = sqlx::query(
            "SELECT version, content_hash FROM workflow_versions \
             WHERE workflow_name = ? ORDER BY version DESC LIMIT 1",
        )
        .bind(&name)
        .fetch_optional(&mut *tx)
        .await?;

        let mut latest_version: Option<i64> = None;
        if let Some(row) = &latest {
            let version: i64 = row.try_get("version")?;
            let latest_hash: String = row.try_get("content_hash")?;
            latest_version = Some(version);
            if latest_hash == hash {
                tx.rollback().await?;
                let version = u32::try_from(version)
                    .map_err(|_| AppError::internal("stored workflow version does not fit u32"))?;
                return Ok(DefineResult {
                    name,
                    version,
                    hash,
                    node_count,
                    created: false,
                });
            }
        }

        let version = match latest_version {
            Some(version) => version
                .checked_add(1)
                .ok_or_else(|| AppError::internal("workflow version overflow"))?,
            None => 1,
        };
        let version_u32 = u32::try_from(version)
            .map_err(|_| AppError::internal("workflow version does not fit u32"))?;
        let now = now_ms();

        sqlx::query(
            "INSERT INTO workflows (name, created_at, updated_at) VALUES (?, ?, ?) \
             ON CONFLICT(name) DO UPDATE SET updated_at = excluded.updated_at",
        )
        .bind(&name)
        .bind(now)
        .bind(now)
        .execute(&mut *tx)
        .await?;

        sqlx::query(
            "INSERT INTO workflow_versions \
             (workflow_name, version, content_hash, yaml, definition_json, node_count, created_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&name)
        .bind(version)
        .bind(&hash)
        .bind(yaml)
        .bind(&definition_json)
        .bind(i64::from(node_count))
        .bind(now)
        .execute(&mut *tx)
        .await?;

        tx.commit().await?;

        Ok(DefineResult {
            name,
            version: version_u32,
            hash,
            node_count,
            created: true,
        })
    }

    /// Start a run against a pinned workflow version (latest when omitted).
    pub async fn start_run(&self, workflow: &str, request: StartRunRequest) -> Result<RunSummary> {
        let run_id = {
            let _guard = self.write_lock.lock().await;
            let run_id = self.start_run_locked(workflow, request).await?;
            self.notify.notify_one();
            run_id
        };
        self.load_run_summary(&run_id).await
    }

    async fn start_run_locked(&self, workflow: &str, request: StartRunRequest) -> Result<String> {
        let version_row = match request.version {
            Some(version) => sqlx::query(
                "SELECT id, version, definition_json FROM workflow_versions \
                 WHERE workflow_name = ? AND version = ?",
            )
            .bind(workflow)
            .bind(i64::from(version))
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| {
                AppError::not_found("workflow version", format!("{workflow}@{version}"))
            })?,
            None => sqlx::query(
                "SELECT id, version, definition_json FROM workflow_versions \
                 WHERE workflow_name = ? ORDER BY version DESC LIMIT 1",
            )
            .bind(workflow)
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| AppError::not_found("workflow", workflow.to_string()))?,
        };

        let version_id: i64 = version_row.try_get("id")?;
        let version: i64 = version_row.try_get("version")?;
        let version_u32 = u32::try_from(version)
            .map_err(|_| AppError::internal("stored workflow version does not fit u32"))?;
        let definition_json: String = version_row.try_get("definition_json")?;
        let definition = definition_from_json(&definition_json)?;

        let empty_fields = BTreeMap::<String, FieldSpec>::new();
        let input_fields = definition
            .input
            .as_ref()
            .map(|input| &input.fields)
            .unwrap_or(&empty_fields);
        let input_errors = validate_value_set(input_fields, &request.input, "input");
        if !input_errors.is_empty() {
            return Err(AppError::Validation(ValidationReport::new(input_errors)));
        }

        let run_id = Uuid::now_v7().to_string();
        let input_json = to_json_string(&request.input)?;
        let now = now_ms();

        let mut tx = self.pool.begin().await?;
        sqlx::query(
            "INSERT INTO runs \
             (id, workflow_name, workflow_version_id, workflow_version, input_json, status, created_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&run_id)
        .bind(workflow)
        .bind(version_id)
        .bind(version)
        .bind(&input_json)
        .bind(RunStatus::Running.as_str())
        .bind(now)
        .execute(&mut *tx)
        .await?;

        for node in &definition.nodes {
            let output_fields = node
                .output
                .as_ref()
                .map(|output| output.fields.clone())
                .unwrap_or_default();
            let output_fields_json = to_json_string(&output_fields)?;
            let needs_json = to_json_string(&node.needs)?;
            sqlx::query(
                "INSERT INTO run_nodes \
                 (run_id, node_id, task_id, node_type, title, instructions, needs_json, \
                  join_mode, on_failure, output_fields_json, status, created_at) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(&run_id)
            .bind(&node.id)
            .bind(Uuid::now_v7().to_string())
            .bind(node.node_type.as_str())
            .bind(&node.title)
            .bind(node.instructions.as_deref().unwrap_or_default())
            .bind(needs_json)
            .bind(definition.effective_join(node).as_str())
            .bind(definition.effective_on_failure(node).as_str())
            .bind(output_fields_json)
            .bind(NodeStatus::Pending.as_str())
            .bind(now)
            .execute(&mut *tx)
            .await?;
        }

        let payload = json!({
            "workflow": workflow,
            "version": version_u32,
            "node_count": definition.nodes.len(),
        });
        insert_event(&mut tx, &run_id, None, None, "run_started", &payload, now).await?;

        advance_in_tx(&mut tx, &run_id, now).await?;
        tx.commit().await?;

        Ok(run_id)
    }

    /// Complete an agent task. First write wins; identical retries (ignoring
    /// actor) are idempotent, all other terminal-state writes conflict.
    pub async fn complete_task(
        &self,
        task_id: &str,
        request: CompleteTaskRequest,
    ) -> Result<CompleteTaskResult> {
        let result = {
            let _guard = self.write_lock.lock().await;
            let result = self.complete_task_locked(task_id, request).await?;
            if !result.idempotent {
                self.notify.notify_one();
            }
            result
        };
        Ok(result)
    }

    async fn complete_task_locked(
        &self,
        task_id: &str,
        request: CompleteTaskRequest,
    ) -> Result<CompleteTaskResult> {
        let mut tx = self.pool.begin().await?;

        let row = sqlx::query(
            "SELECT n.run_id, n.node_id, n.node_type, n.status, n.decision, n.summary, \
                    n.content, n.output_json, n.actor, n.error, n.output_fields_json, \
                    n.on_failure, r.status AS run_status \
             FROM run_nodes n JOIN runs r ON r.id = n.run_id \
             WHERE n.task_id = ?",
        )
        .bind(task_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::not_found("task", task_id))?;

        let run_id: String = row.try_get("run_id")?;
        let node_id: String = row.try_get("node_id")?;
        let node_type_raw: String = row.try_get("node_type")?;
        let node_type = NodeType::parse(&node_type_raw)
            .ok_or_else(|| AppError::internal(format!("invalid node type `{node_type_raw}`")))?;
        let node_status_raw: String = row.try_get("status")?;
        let node_status = parse_node_status(&node_status_raw)?;
        let run_status_raw: String = row.try_get("run_status")?;
        let run_status = parse_run_status(&run_status_raw)?;
        let stored_decision: Option<String> = row.try_get("decision")?;
        let stored_summary: Option<String> = row.try_get("summary")?;
        let stored_content: Option<String> = row.try_get("content")?;
        let stored_output: Option<String> = row.try_get("output_json")?;
        let on_failure_raw: String = row.try_get("on_failure")?;
        let on_failure = FailurePolicy::parse(&on_failure_raw).ok_or_else(|| {
            AppError::internal(format!("invalid failure policy `{on_failure_raw}`"))
        })?;
        let output_fields_raw: String = row.try_get("output_fields_json")?;
        let output_fields: BTreeMap<String, FieldSpec> = serde_json::from_str(&output_fields_raw)
            .map_err(|error| {
            AppError::internal(format!("stored output field snapshot is invalid: {error}"))
        })?;

        let summary = request.summary.trim();
        let content = normalize_content(request.content.as_deref());
        let mut errors = Vec::new();
        if summary.is_empty() {
            errors.push(ValidationError::new("summary", "summary must not be empty"));
        } else if summary.chars().count() > SUMMARY_MAX_LEN {
            errors.push(ValidationError::new(
                "summary",
                format!("summary must be at most {SUMMARY_MAX_LEN} characters"),
            ));
        }
        if content.is_some_and(|content| content.chars().count() > CONTENT_MAX_LEN) {
            errors.push(ValidationError::new(
                "content",
                format!("content must be at most {CONTENT_MAX_LEN} characters"),
            ));
        }
        if let Some(actor) = &request.actor {
            if actor.chars().count() > ACTOR_MAX_LEN {
                errors.push(ValidationError::new(
                    "actor",
                    format!("actor must be at most {ACTOR_MAX_LEN} characters"),
                ));
            }
        }
        errors.extend(validate_value_set(
            &output_fields,
            &request.output,
            "output",
        ));
        if !errors.is_empty() {
            tx.rollback().await?;
            return Err(AppError::Validation(ValidationReport::new(errors)));
        }

        if node_type != NodeType::Agent {
            tx.rollback().await?;
            return Err(AppError::conflict(
                "task_not_assignable",
                format!("node `{node_id}` is not an agent task"),
            ));
        }

        let now = now_ms();

        if node_status != NodeStatus::Waiting || run_status != RunStatus::Running {
            let idempotent = completion_matches(
                stored_decision.as_deref(),
                stored_summary.as_deref(),
                stored_content.as_deref(),
                stored_output.as_deref(),
                node_status,
                &request,
            );
            tx.rollback().await?;
            if idempotent {
                return Ok(CompleteTaskResult {
                    task_id: task_id.to_string(),
                    run_id,
                    node_id,
                    node_status,
                    run_status,
                    idempotent: true,
                });
            }
            return Err(AppError::conflict(
                "task_not_waiting",
                format!("task `{task_id}` is not waiting for completion"),
            ));
        }

        let completed_status = match request.decision {
            Decision::Approve => NodeStatus::Succeeded,
            Decision::Reject => NodeStatus::Failed,
        };
        let error_text = match request.decision {
            Decision::Reject => Some(summary.to_string()),
            Decision::Approve => None,
        };
        let output_json = to_json_string(&request.output)?;

        let update = sqlx::query(
            "UPDATE run_nodes SET status = ?, decision = ?, summary = ?, content = ?, \
                    output_json = ?, actor = ?, error = ?, completed_at = ? \
             WHERE task_id = ? AND status = 'waiting'",
        )
        .bind(completed_status.as_str())
        .bind(request.decision.as_str())
        .bind(summary)
        .bind(content)
        .bind(&output_json)
        .bind(request.actor.as_deref())
        .bind(error_text.as_deref())
        .bind(now)
        .bind(task_id)
        .execute(&mut *tx)
        .await?;
        if update.rows_affected() != 1 {
            tx.rollback().await?;
            return Err(AppError::conflict(
                "task_not_waiting",
                format!("task `{task_id}` is not waiting for completion"),
            ));
        }

        let agent_payload = json!({
            "decision": request.decision.as_str(),
            "summary": summary,
            "output": request.output,
            "actor": request.actor,
        });
        insert_event(
            &mut tx,
            &run_id,
            Some(&node_id),
            Some(task_id),
            "agent_completed",
            &agent_payload,
            now,
        )
        .await?;

        let (node_kind, node_payload) = match request.decision {
            Decision::Approve => ("node_succeeded", json!({"at": now, "decision": "approve"})),
            Decision::Reject => (
                "node_failed",
                json!({"at": now, "decision": "reject", "error": summary}),
            ),
        };
        insert_event(
            &mut tx,
            &run_id,
            Some(&node_id),
            Some(task_id),
            node_kind,
            &node_payload,
            now,
        )
        .await?;

        let final_run_status =
            if request.decision == Decision::Reject && on_failure == FailurePolicy::FailRun {
                cancel_active_nodes(&mut tx, &run_id, now, "run_failed").await?;
                finalize_run(&mut tx, &run_id, RunStatus::Failed, Some(summary), now).await?;
                RunStatus::Failed
            } else {
                advance_in_tx(&mut tx, &run_id, now).await?;
                let status_row = sqlx::query("SELECT status FROM runs WHERE id = ?")
                    .bind(&run_id)
                    .fetch_one(&mut *tx)
                    .await?;
                let status_raw: String = status_row.try_get("status")?;
                parse_run_status(&status_raw)?
            };

        tx.commit().await?;

        Ok(CompleteTaskResult {
            task_id: task_id.to_string(),
            run_id,
            node_id,
            node_status: completed_status,
            run_status: final_run_status,
            idempotent: false,
        })
    }

    /// Cancel a running run. All pending/waiting nodes become cancelled.
    pub async fn cancel_run(&self, run_id: &str) -> Result<RunSummary> {
        {
            let _guard = self.write_lock.lock().await;
            self.cancel_run_locked(run_id).await?;
            self.notify.notify_one();
        }
        self.load_run_summary(run_id).await
    }

    async fn cancel_run_locked(&self, run_id: &str) -> Result<()> {
        let mut tx = self.pool.begin().await?;
        let row = sqlx::query("SELECT status FROM runs WHERE id = ?")
            .bind(run_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| AppError::not_found("run", run_id))?;
        let status_raw: String = row.try_get("status")?;
        let status = parse_run_status(&status_raw)?;
        if status != RunStatus::Running {
            tx.rollback().await?;
            return Err(AppError::conflict(
                "run_not_running",
                format!(
                    "run `{run_id}` is not running (status `{}`)",
                    status.as_str()
                ),
            ));
        }

        let now = now_ms();
        cancel_active_nodes(&mut tx, run_id, now, "run_cancelled").await?;
        finalize_run(&mut tx, run_id, RunStatus::Cancelled, None, now).await?;
        tx.commit().await?;
        Ok(())
    }

    /// Advance one run to its current fixed point. Returns whether anything
    /// changed.
    pub async fn advance_run(&self, run_id: &str) -> Result<AdvanceOutcome> {
        let _guard = self.write_lock.lock().await;
        self.advance_run_locked(run_id).await
    }

    async fn advance_run_locked(&self, run_id: &str) -> Result<AdvanceOutcome> {
        let now = now_ms();
        let mut tx = self.pool.begin().await?;
        let outcome = advance_in_tx(&mut tx, run_id, now).await?;
        tx.commit().await?;
        Ok(outcome)
    }

    /// Scheduler tick: advance every running run. Individual run failures are
    /// logged and do not stop the other runs.
    pub async fn tick(&self) -> Result<usize> {
        let _guard = self.write_lock.lock().await;
        let rows = sqlx::query(
            "SELECT id FROM runs WHERE status = 'running' ORDER BY created_at ASC, id ASC",
        )
        .fetch_all(&self.pool)
        .await?;

        let mut advanced = 0;
        for row in rows {
            let run_id: String = row.try_get("id")?;
            match self.advance_run_locked(&run_id).await {
                Ok(outcome) => {
                    if outcome.transitions > 0 || outcome.run_status.is_some() {
                        advanced += 1;
                    }
                }
                Err(error) => {
                    tracing::error!(run_id = %run_id, %error, "failed to advance run");
                }
            }
        }
        Ok(advanced)
    }
}

struct StoredNode {
    task_id: String,
    node_type: NodeType,
    status: NodeStatus,
    needs: Vec<String>,
    join: JoinMode,
    not_before: Option<i64>,
    error: Option<String>,
}

async fn advance_in_tx(
    tx: &mut Transaction<'_, Sqlite>,
    run_id: &str,
    now: i64,
) -> Result<AdvanceOutcome> {
    let run_row = sqlx::query("SELECT status, workflow_version_id FROM runs WHERE id = ?")
        .bind(run_id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| AppError::not_found("run", run_id))?;
    let run_status_raw: String = run_row.try_get("status")?;
    let run_status = parse_run_status(&run_status_raw)?;
    if run_status != RunStatus::Running {
        return Ok(AdvanceOutcome {
            transitions: 0,
            run_status: Some(run_status),
        });
    }

    let version_id: i64 = run_row.try_get("workflow_version_id")?;
    let version_row = sqlx::query("SELECT definition_json FROM workflow_versions WHERE id = ?")
        .bind(version_id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| {
            AppError::internal(format!(
                "run `{run_id}` references missing workflow version {version_id}"
            ))
        })?;
    let definition_json: String = version_row.try_get("definition_json")?;
    let definition = definition_from_json(&definition_json)?;

    let node_rows = sqlx::query(
        "SELECT node_id, task_id, node_type, status, needs_json, join_mode, not_before, error \
         FROM run_nodes WHERE run_id = ?",
    )
    .bind(run_id)
    .fetch_all(&mut **tx)
    .await?;

    let mut stored: HashMap<String, StoredNode> = HashMap::new();
    for row in node_rows {
        let node_id: String = row.try_get("node_id")?;
        let task_id: String = row.try_get("task_id")?;
        let node_type_raw: String = row.try_get("node_type")?;
        let node_type = NodeType::parse(&node_type_raw)
            .ok_or_else(|| AppError::internal(format!("invalid node type `{node_type_raw}`")))?;
        let status_raw: String = row.try_get("status")?;
        let status = parse_node_status(&status_raw)?;
        let needs_json: String = row.try_get("needs_json")?;
        let needs: Vec<String> = serde_json::from_str(&needs_json).map_err(|error| {
            AppError::internal(format!(
                "stored needs for node `{node_id}` are invalid: {error}"
            ))
        })?;
        let join_raw: String = row.try_get("join_mode")?;
        let join = JoinMode::parse(&join_raw)
            .ok_or_else(|| AppError::internal(format!("invalid join mode `{join_raw}`")))?;
        let not_before: Option<i64> = row.try_get("not_before")?;
        let error: Option<String> = row.try_get("error")?;
        stored.insert(
            node_id,
            StoredNode {
                task_id,
                node_type,
                status,
                needs,
                join,
                not_before,
                error,
            },
        );
    }

    let mut nodes = Vec::with_capacity(definition.nodes.len());
    let mut task_ids: HashMap<String, String> = HashMap::new();
    for definition_node in &definition.nodes {
        let stored_node = stored.remove(&definition_node.id).ok_or_else(|| {
            AppError::internal(format!(
                "run `{run_id}` is missing run_nodes row for `{}`",
                definition_node.id
            ))
        })?;
        let delay_ms = if stored_node.node_type == NodeType::Delay {
            match definition_node.duration.as_deref() {
                Some(duration) => parse_duration_ms(duration).map_err(|message| {
                    AppError::internal(format!(
                        "node `{}` has an invalid duration in the pinned definition: {message}",
                        definition_node.id
                    ))
                })?,
                None => {
                    return Err(AppError::internal(format!(
                        "delay node `{}` has no duration in the pinned definition",
                        definition_node.id
                    )))
                }
            }
        } else {
            0
        };
        task_ids.insert(definition_node.id.clone(), stored_node.task_id);
        nodes.push(AdvanceNode {
            id: definition_node.id.clone(),
            node_type: stored_node.node_type,
            needs: stored_node.needs,
            join: stored_node.join,
            status: stored_node.status,
            not_before: stored_node.not_before,
            delay_ms,
            error: stored_node.error,
        });
    }
    if !stored.is_empty() {
        return Err(AppError::internal(format!(
            "run `{run_id}` has run_nodes rows absent from the pinned definition"
        )));
    }

    let plan = plan_advance(&nodes, now);
    let transition_count = plan.transitions.len();

    for transition in &plan.transitions {
        match transition {
            Transition::Waiting {
                node_id,
                ready_at,
                not_before,
            } => {
                let result = sqlx::query(
                    "UPDATE run_nodes SET status = 'waiting', ready_at = ?, not_before = ? \
                     WHERE run_id = ? AND node_id = ? AND status = 'pending'",
                )
                .bind(ready_at)
                .bind(not_before)
                .bind(run_id)
                .bind(node_id)
                .execute(&mut **tx)
                .await?;
                ensure_transition_applied(result.rows_affected(), run_id, node_id)?;

                let payload = json!({"ready_at": ready_at, "not_before": not_before});
                insert_event(
                    tx,
                    run_id,
                    Some(node_id),
                    task_ids.get(node_id).map(String::as_str),
                    "node_waiting",
                    &payload,
                    now,
                )
                .await?;
            }
            Transition::Succeeded { node_id } => {
                let result = sqlx::query(
                    "UPDATE run_nodes SET status = 'succeeded', \
                            ready_at = COALESCE(ready_at, ?), completed_at = ? \
                     WHERE run_id = ? AND node_id = ? AND status IN ('pending', 'waiting')",
                )
                .bind(now)
                .bind(now)
                .bind(run_id)
                .bind(node_id)
                .execute(&mut **tx)
                .await?;
                ensure_transition_applied(result.rows_affected(), run_id, node_id)?;

                let payload = json!({"at": now});
                insert_event(
                    tx,
                    run_id,
                    Some(node_id),
                    task_ids.get(node_id).map(String::as_str),
                    "node_succeeded",
                    &payload,
                    now,
                )
                .await?;
            }
            Transition::Skipped { node_id, reason } => {
                let result = sqlx::query(
                    "UPDATE run_nodes SET status = 'skipped', completed_at = ? \
                     WHERE run_id = ? AND node_id = ? AND status = 'pending'",
                )
                .bind(now)
                .bind(run_id)
                .bind(node_id)
                .execute(&mut **tx)
                .await?;
                ensure_transition_applied(result.rows_affected(), run_id, node_id)?;

                let payload = json!({"reason": reason, "at": now});
                insert_event(
                    tx,
                    run_id,
                    Some(node_id),
                    task_ids.get(node_id).map(String::as_str),
                    "node_skipped",
                    &payload,
                    now,
                )
                .await?;
            }
        }
    }

    if let Some(status) = plan.run_status {
        finalize_run(tx, run_id, status, plan.run_error.as_deref(), now).await?;
    }

    Ok(AdvanceOutcome {
        transitions: transition_count,
        run_status: plan.run_status,
    })
}

fn ensure_transition_applied(rows: u64, run_id: &str, node_id: &str) -> Result<()> {
    if rows == 1 {
        Ok(())
    } else {
        Err(AppError::internal(format!(
            "advance transition for run `{run_id}` node `{node_id}` matched {rows} rows"
        )))
    }
}

async fn insert_event(
    tx: &mut Transaction<'_, Sqlite>,
    run_id: &str,
    node_id: Option<&str>,
    task_id: Option<&str>,
    kind: &str,
    payload: &Value,
    now: i64,
) -> Result<()> {
    let payload_json = to_json_string(payload)?;
    sqlx::query(
        "INSERT INTO run_events (run_id, node_id, task_id, kind, payload_json, created_at) \
         VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(run_id)
    .bind(node_id)
    .bind(task_id)
    .bind(kind)
    .bind(payload_json)
    .bind(now)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn cancel_active_nodes(
    tx: &mut Transaction<'_, Sqlite>,
    run_id: &str,
    now: i64,
    reason: &str,
) -> Result<()> {
    let rows = sqlx::query(
        "SELECT node_id, task_id FROM run_nodes \
         WHERE run_id = ? AND status IN ('pending', 'waiting') ORDER BY node_id ASC",
    )
    .bind(run_id)
    .fetch_all(&mut **tx)
    .await?;

    for row in rows {
        let node_id: String = row.try_get("node_id")?;
        let task_id: String = row.try_get("task_id")?;
        sqlx::query(
            "UPDATE run_nodes SET status = 'cancelled', completed_at = ? \
             WHERE run_id = ? AND node_id = ? AND status IN ('pending', 'waiting')",
        )
        .bind(now)
        .bind(run_id)
        .bind(&node_id)
        .execute(&mut **tx)
        .await?;

        let payload = json!({"reason": reason, "at": now});
        insert_event(
            tx,
            run_id,
            Some(&node_id),
            Some(&task_id),
            "node_cancelled",
            &payload,
            now,
        )
        .await?;
    }
    Ok(())
}

async fn finalize_run(
    tx: &mut Transaction<'_, Sqlite>,
    run_id: &str,
    status: RunStatus,
    error: Option<&str>,
    now: i64,
) -> Result<()> {
    let result = sqlx::query(
        "UPDATE runs SET status = ?, error = ?, ended_at = ? \
         WHERE id = ? AND status = 'running'",
    )
    .bind(status.as_str())
    .bind(error)
    .bind(now)
    .bind(run_id)
    .execute(&mut **tx)
    .await?;
    if result.rows_affected() != 1 {
        return Err(AppError::internal(format!(
            "run `{run_id}` was not running while finalizing as `{}`",
            status.as_str()
        )));
    }

    let (kind, payload) = match status {
        RunStatus::Succeeded => ("run_succeeded", json!({"at": now})),
        RunStatus::Failed => ("run_failed", json!({"at": now, "error": error})),
        RunStatus::Cancelled => ("run_cancelled", json!({"at": now})),
        RunStatus::Running => {
            return Err(AppError::internal(
                "cannot finalize a run as running".to_string(),
            ))
        }
    };
    insert_event(tx, run_id, None, None, kind, &payload, now).await?;
    Ok(())
}

fn normalize_content(content: Option<&str>) -> Option<&str> {
    content.map(str::trim).filter(|content| !content.is_empty())
}

fn completion_matches(
    stored_decision: Option<&str>,
    stored_summary: Option<&str>,
    stored_content: Option<&str>,
    stored_output: Option<&str>,
    node_status: NodeStatus,
    request: &CompleteTaskRequest,
) -> bool {
    let expected_status = match request.decision {
        Decision::Approve => NodeStatus::Succeeded,
        Decision::Reject => NodeStatus::Failed,
    };
    if node_status != expected_status {
        return false;
    }
    if stored_decision != Some(request.decision.as_str()) {
        return false;
    }
    if stored_summary != Some(request.summary.trim()) {
        return false;
    }
    if stored_content != normalize_content(request.content.as_deref()) {
        return false;
    }
    let stored_output = match stored_output {
        Some(raw) => match serde_json::from_str::<Value>(raw) {
            Ok(value) => value,
            Err(_) => return false,
        },
        None => Value::Object(serde_json::Map::new()),
    };
    stored_output == request.output
}

fn to_json_string<T: serde::Serialize + ?Sized>(value: &T) -> Result<String> {
    serde_json::to_string(value)
        .map_err(|error| AppError::internal(format!("failed to serialize JSON: {error}")))
}

pub(crate) fn parse_run_status(value: &str) -> Result<RunStatus> {
    RunStatus::parse(value)
        .ok_or_else(|| AppError::internal(format!("invalid run status in database: `{value}`")))
}

pub(crate) fn parse_node_status(value: &str) -> Result<NodeStatus> {
    NodeStatus::parse(value)
        .ok_or_else(|| AppError::internal(format!("invalid node status in database: `{value}`")))
}

pub(crate) fn parse_node_type(value: &str) -> Result<NodeType> {
    NodeType::parse(value)
        .ok_or_else(|| AppError::internal(format!("invalid node type in database: `{value}`")))
}

pub(crate) fn parse_join_mode(value: &str) -> Result<JoinMode> {
    JoinMode::parse(value)
        .ok_or_else(|| AppError::internal(format!("invalid join mode in database: `{value}`")))
}

pub(crate) fn parse_failure_policy(value: &str) -> Result<FailurePolicy> {
    FailurePolicy::parse(value)
        .ok_or_else(|| AppError::internal(format!("invalid failure policy in database: `{value}`")))
}

pub(crate) fn parse_decision(value: &str) -> Result<Decision> {
    Decision::parse(value)
        .ok_or_else(|| AppError::internal(format!("invalid decision in database: `{value}`")))
}

pub(crate) fn clamp_limit(limit: u32) -> u32 {
    if limit == 0 {
        read::DEFAULT_LIST_LIMIT
    } else {
        limit.min(read::MAX_LIST_LIMIT)
    }
}

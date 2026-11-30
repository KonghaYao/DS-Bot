//! Read queries for the engine. Reads never take the write lock; they use the
//! connection pool directly.

use std::collections::{BTreeMap, HashSet};

use serde_json::Value;
use sqlx::sqlite::SqliteRow;
use sqlx::Row;

use crate::error::{AppError, Result};
use crate::model::definition::{definition_from_json, WorkflowDefinition};
use crate::model::field::FieldSpec;
use crate::model::run::{
    NodeStatus, RunDetail, RunEvent, RunFilter, RunNode, RunProgress, RunStatus, RunSummary,
};
use crate::model::task::{
    ReplySpec, TaskCompletion, TaskDetail, TaskFilter, TaskRunInfo, TaskSummary, UpstreamNode,
};
use crate::model::workflow::{
    LastRun, RunCounts, WorkflowDetail, WorkflowSummary, WorkflowVersionDetail,
    WorkflowVersionSummary,
};
use crate::model::{format_ms, format_ms_opt};

pub const DEFAULT_LIST_LIMIT: u32 = 50;
pub const MAX_LIST_LIMIT: u32 = 500;

use super::{
    clamp_limit, parse_decision, parse_failure_policy, parse_join_mode, parse_node_status,
    parse_node_type, parse_run_status, Engine,
};

impl Engine {
    pub async fn load_run_summary(&self, run_id: &str) -> Result<RunSummary> {
        let row = sqlx::query(
            "SELECT id, workflow_name, workflow_version, status, created_at, ended_at, error \
             FROM runs WHERE id = ?",
        )
        .bind(run_id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or_else(|| AppError::not_found("run", run_id))?;
        self.run_summary_from_row(&row).await
    }

    async fn run_summary_from_row(&self, row: &SqliteRow) -> Result<RunSummary> {
        let id: String = row.try_get("id")?;
        let workflow: String = row.try_get("workflow_name")?;
        let version: i64 = row.try_get("workflow_version")?;
        let status_raw: String = row.try_get("status")?;
        let created_at: i64 = row.try_get("created_at")?;
        let ended_at: Option<i64> = row.try_get("ended_at")?;
        let error: Option<String> = row.try_get("error")?;

        Ok(RunSummary {
            progress: self.load_progress(&id).await?,
            id,
            workflow,
            workflow_version: u32_from_i64(version, "run workflow version")?,
            status: parse_run_status(&status_raw)?,
            created_at: format_ms(created_at),
            ended_at: format_ms_opt(ended_at),
            error,
        })
    }

    async fn load_progress(&self, run_id: &str) -> Result<RunProgress> {
        let rows = sqlx::query(
            "SELECT status, COUNT(*) AS count FROM run_nodes WHERE run_id = ? GROUP BY status",
        )
        .bind(run_id)
        .fetch_all(&self.pool)
        .await?;

        let mut progress = RunProgress {
            total: 0,
            pending: 0,
            waiting: 0,
            succeeded: 0,
            failed: 0,
            skipped: 0,
            cancelled: 0,
        };
        for row in rows {
            let status_raw: String = row.try_get("status")?;
            let count: i64 = row.try_get("count")?;
            let count = u32_from_i64(count, "node status count")?;
            progress.total = progress.total.saturating_add(count);
            match parse_node_status(&status_raw)? {
                NodeStatus::Pending => progress.pending = count,
                NodeStatus::Waiting => progress.waiting = count,
                NodeStatus::Succeeded => progress.succeeded = count,
                NodeStatus::Failed => progress.failed = count,
                NodeStatus::Skipped => progress.skipped = count,
                NodeStatus::Cancelled => progress.cancelled = count,
            }
        }
        Ok(progress)
    }

    pub async fn list_runs(&self, filter: &RunFilter) -> Result<Vec<RunSummary>> {
        let limit = clamp_limit(filter.limit);
        let mut sql = String::from(
            "SELECT id, workflow_name, workflow_version, status, created_at, ended_at, error \
             FROM runs WHERE 1 = 1",
        );
        if filter.workflow.is_some() {
            sql.push_str(" AND workflow_name = ?");
        }
        if filter.status.is_some() {
            sql.push_str(" AND status = ?");
        }
        sql.push_str(" ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?");

        let mut query = sqlx::query(sqlx::AssertSqlSafe(sql));
        if let Some(workflow) = &filter.workflow {
            query = query.bind(workflow);
        }
        if let Some(status) = filter.status {
            query = query.bind(status.as_str());
        }
        let rows = query
            .bind(i64::from(limit))
            .bind(i64::from(filter.offset))
            .fetch_all(&self.pool)
            .await?;

        let mut runs = Vec::with_capacity(rows.len());
        for row in rows {
            runs.push(self.run_summary_from_row(&row).await?);
        }
        Ok(runs)
    }

    pub async fn get_run(&self, run_id: &str) -> Result<RunDetail> {
        let row = sqlx::query(
            "SELECT r.id, r.workflow_name, r.workflow_version, r.status, r.created_at, \
                    r.ended_at, r.error, r.input_json, v.definition_json, v.yaml \
             FROM runs r JOIN workflow_versions v ON v.id = r.workflow_version_id \
             WHERE r.id = ?",
        )
        .bind(run_id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or_else(|| AppError::not_found("run", run_id))?;

        let summary = self.run_summary_from_row(&row).await?;
        let input_json: String = row.try_get("input_json")?;
        let input: Value = serde_json::from_str(&input_json)
            .map_err(|error| AppError::internal(format!("stored run input is invalid: {error}")))?;
        let definition_json: String = row.try_get("definition_json")?;
        let definition = definition_from_json(&definition_json)?;
        let yaml: String = row.try_get("yaml")?;
        let nodes = self.load_run_nodes(run_id, &definition).await?;
        let events = self.load_run_events(run_id).await?;

        Ok(RunDetail {
            run: summary,
            input,
            definition,
            yaml,
            nodes,
            events,
        })
    }

    async fn load_run_nodes(
        &self,
        run_id: &str,
        definition: &WorkflowDefinition,
    ) -> Result<Vec<RunNode>> {
        let rows = sqlx::query(
            "SELECT node_id, task_id, node_type, title, status, needs_json, join_mode, \
                    on_failure, instructions, output_fields_json, decision, summary, content, \
                    output_json, actor, error, ready_at, not_before, completed_at \
             FROM run_nodes WHERE run_id = ?",
        )
        .bind(run_id)
        .fetch_all(&self.pool)
        .await?;

        let mut by_id = BTreeMap::new();
        for row in rows {
            let node_id: String = row.try_get("node_id")?;
            let node_type_raw: String = row.try_get("node_type")?;
            let status_raw: String = row.try_get("status")?;
            let needs_json: String = row.try_get("needs_json")?;
            let join_raw: String = row.try_get("join_mode")?;
            let on_failure_raw: String = row.try_get("on_failure")?;
            let output_fields_json: String = row.try_get("output_fields_json")?;
            let decision_raw: Option<String> = row.try_get("decision")?;
            let output_json: Option<String> = row.try_get("output_json")?;
            let ready_at: Option<i64> = row.try_get("ready_at")?;
            let not_before: Option<i64> = row.try_get("not_before")?;
            let completed_at: Option<i64> = row.try_get("completed_at")?;

            let needs: Vec<String> = serde_json::from_str(&needs_json).map_err(|error| {
                AppError::internal(format!(
                    "stored needs for node `{node_id}` are invalid: {error}"
                ))
            })?;
            let output_fields: BTreeMap<String, FieldSpec> =
                serde_json::from_str(&output_fields_json).map_err(|error| {
                    AppError::internal(format!(
                        "stored output fields for node `{node_id}` are invalid: {error}"
                    ))
                })?;

            by_id.insert(
                node_id.clone(),
                RunNode {
                    node_id,
                    task_id: row.try_get("task_id")?,
                    node_type: parse_node_type(&node_type_raw)?,
                    title: row.try_get("title")?,
                    status: parse_node_status(&status_raw)?,
                    needs,
                    join: parse_join_mode(&join_raw)?,
                    on_failure: parse_failure_policy(&on_failure_raw)?,
                    instructions: row.try_get("instructions")?,
                    output_fields,
                    decision: match decision_raw {
                        Some(raw) => Some(parse_decision(&raw)?),
                        None => None,
                    },
                    summary: row.try_get("summary")?,
                    content: row.try_get("content")?,
                    output: parse_optional_json(output_json.as_deref())?,
                    actor: row.try_get("actor")?,
                    error: row.try_get("error")?,
                    waiting_since: format_ms_opt(ready_at),
                    not_before: format_ms_opt(not_before),
                    completed_at: format_ms_opt(completed_at),
                },
            );
        }

        let mut nodes = Vec::with_capacity(definition.nodes.len());
        for definition_node in &definition.nodes {
            let node = by_id.remove(&definition_node.id).ok_or_else(|| {
                AppError::internal(format!(
                    "run `{run_id}` is missing run_nodes row for `{}`",
                    definition_node.id
                ))
            })?;
            nodes.push(node);
        }
        if !by_id.is_empty() {
            return Err(AppError::internal(format!(
                "run `{run_id}` has run_nodes rows absent from the pinned definition"
            )));
        }
        Ok(nodes)
    }

    async fn load_run_events(&self, run_id: &str) -> Result<Vec<RunEvent>> {
        let rows = sqlx::query(
            "SELECT id, node_id, task_id, kind, payload_json, created_at \
             FROM run_events WHERE run_id = ? ORDER BY id ASC",
        )
        .bind(run_id)
        .fetch_all(&self.pool)
        .await?;

        let mut events = Vec::with_capacity(rows.len());
        for row in rows {
            let payload_json: String = row.try_get("payload_json")?;
            let payload: Value = serde_json::from_str(&payload_json).map_err(|error| {
                AppError::internal(format!("stored event payload is invalid: {error}"))
            })?;
            let created_at: i64 = row.try_get("created_at")?;
            events.push(RunEvent {
                id: row.try_get("id")?,
                node_id: row.try_get("node_id")?,
                task_id: row.try_get("task_id")?,
                kind: row.try_get("kind")?,
                payload,
                created_at: format_ms(created_at),
            });
        }
        Ok(events)
    }

    pub async fn list_workflows(&self, limit: u32, offset: u32) -> Result<Vec<WorkflowSummary>> {
        let limit = clamp_limit(limit);
        let rows = sqlx::query(
            "SELECT name, created_at, updated_at FROM workflows \
             ORDER BY updated_at DESC, name ASC LIMIT ? OFFSET ?",
        )
        .bind(i64::from(limit))
        .bind(i64::from(offset))
        .fetch_all(&self.pool)
        .await?;

        let mut workflows = Vec::with_capacity(rows.len());
        for row in rows {
            let name: String = row.try_get("name")?;
            let created_at: i64 = row.try_get("created_at")?;
            let updated_at: i64 = row.try_get("updated_at")?;
            workflows.push(self.workflow_summary(&name, created_at, updated_at).await?);
        }
        Ok(workflows)
    }

    async fn workflow_summary(
        &self,
        name: &str,
        created_at: i64,
        updated_at: i64,
    ) -> Result<WorkflowSummary> {
        let latest = sqlx::query(
            "SELECT version, node_count, definition_json FROM workflow_versions \
             WHERE workflow_name = ? ORDER BY version DESC LIMIT 1",
        )
        .bind(name)
        .fetch_optional(&self.pool)
        .await?
        .ok_or_else(|| AppError::internal(format!("workflow `{name}` has no versions")))?;
        let latest_version: i64 = latest.try_get("version")?;
        let node_count: i64 = latest.try_get("node_count")?;
        let definition_json: String = latest.try_get("definition_json")?;
        let definition = definition_from_json(&definition_json)?;

        let count_rows = sqlx::query(
            "SELECT status, COUNT(*) AS count FROM runs WHERE workflow_name = ? GROUP BY status",
        )
        .bind(name)
        .fetch_all(&self.pool)
        .await?;
        let mut run_counts = RunCounts::default();
        for row in count_rows {
            let status_raw: String = row.try_get("status")?;
            let count: i64 = row.try_get("count")?;
            let count = u32_from_i64(count, "run status count")?;
            match parse_run_status(&status_raw)? {
                RunStatus::Running => run_counts.running = count,
                RunStatus::Succeeded => run_counts.succeeded = count,
                RunStatus::Failed => run_counts.failed = count,
                RunStatus::Cancelled => run_counts.cancelled = count,
            }
        }

        let last_run = sqlx::query(
            "SELECT id, status, created_at FROM runs WHERE workflow_name = ? \
             ORDER BY created_at DESC, id DESC LIMIT 1",
        )
        .bind(name)
        .fetch_optional(&self.pool)
        .await?
        .map(|row| -> Result<LastRun> {
            let status_raw: String = row.try_get("status")?;
            let created: i64 = row.try_get("created_at")?;
            Ok(LastRun {
                id: row.try_get("id")?,
                status: parse_run_status(&status_raw)?,
                created_at: format_ms(created),
            })
        })
        .transpose()?;

        Ok(WorkflowSummary {
            name: name.to_string(),
            description: definition.description,
            latest_version: u32_from_i64(latest_version, "workflow version")?,
            node_count: u32_from_i64(node_count, "workflow node count")?,
            created_at: format_ms(created_at),
            updated_at: format_ms(updated_at),
            run_counts,
            last_run,
        })
    }

    pub async fn get_workflow(&self, name: &str) -> Result<WorkflowDetail> {
        let workflow_row =
            sqlx::query("SELECT created_at, updated_at FROM workflows WHERE name = ?")
                .bind(name)
                .fetch_optional(&self.pool)
                .await?
                .ok_or_else(|| AppError::not_found("workflow", name))?;
        let _created_at: i64 = workflow_row.try_get("created_at")?;
        let _updated_at: i64 = workflow_row.try_get("updated_at")?;

        let latest = sqlx::query(
            "SELECT version, content_hash, node_count, definition_json, yaml, created_at \
             FROM workflow_versions WHERE workflow_name = ? ORDER BY version DESC LIMIT 1",
        )
        .bind(name)
        .fetch_optional(&self.pool)
        .await?
        .ok_or_else(|| AppError::internal(format!("workflow `{name}` has no versions")))?;

        let latest_version: i64 = latest.try_get("version")?;
        let definition_json: String = latest.try_get("definition_json")?;
        let definition = definition_from_json(&definition_json)?;
        let yaml: String = latest.try_get("yaml")?;

        let version_rows = sqlx::query(
            "SELECT version, content_hash, node_count, created_at FROM workflow_versions \
             WHERE workflow_name = ? ORDER BY version DESC",
        )
        .bind(name)
        .fetch_all(&self.pool)
        .await?;
        let mut versions = Vec::with_capacity(version_rows.len());
        for row in version_rows {
            let version: i64 = row.try_get("version")?;
            let node_count: i64 = row.try_get("node_count")?;
            let created_at: i64 = row.try_get("created_at")?;
            versions.push(WorkflowVersionSummary {
                version: u32_from_i64(version, "workflow version")?,
                hash: row.try_get("content_hash")?,
                node_count: u32_from_i64(node_count, "workflow node count")?,
                created_at: format_ms(created_at),
            });
        }

        Ok(WorkflowDetail {
            name: name.to_string(),
            description: definition.description.clone(),
            latest_version: u32_from_i64(latest_version, "workflow version")?,
            versions,
            yaml,
            definition,
        })
    }

    pub async fn get_workflow_version(
        &self,
        name: &str,
        version: u32,
    ) -> Result<WorkflowVersionDetail> {
        let row = sqlx::query(
            "SELECT content_hash, node_count, definition_json, yaml, created_at \
             FROM workflow_versions WHERE workflow_name = ? AND version = ?",
        )
        .bind(name)
        .bind(i64::from(version))
        .fetch_optional(&self.pool)
        .await?
        .ok_or_else(|| AppError::not_found("workflow version", format!("{name}@{version}")))?;

        let definition_json: String = row.try_get("definition_json")?;
        let definition = definition_from_json(&definition_json)?;
        let node_count: i64 = row.try_get("node_count")?;
        let created_at: i64 = row.try_get("created_at")?;

        Ok(WorkflowVersionDetail {
            name: name.to_string(),
            version,
            hash: row.try_get("content_hash")?,
            node_count: u32_from_i64(node_count, "workflow node count")?,
            created_at: format_ms(created_at),
            yaml: row.try_get("yaml")?,
            definition,
        })
    }

    pub async fn list_tasks(&self, filter: &TaskFilter) -> Result<Vec<TaskSummary>> {
        let limit = clamp_limit(filter.limit);
        let mut sql = String::from(
            "SELECT n.task_id, n.run_id, r.workflow_name, r.workflow_version, n.node_id, \
                    n.title, n.instructions, COALESCE(n.ready_at, n.created_at) AS waiting_since \
             FROM run_nodes n JOIN runs r ON r.id = n.run_id \
             WHERE r.status = 'running' AND n.node_type = 'agent' AND n.status = 'waiting'",
        );
        if filter.workflow.is_some() {
            sql.push_str(" AND r.workflow_name = ?");
        }
        if filter.run_id.is_some() {
            sql.push_str(" AND n.run_id = ?");
        }
        sql.push_str(" ORDER BY waiting_since ASC, n.task_id ASC LIMIT ? OFFSET ?");

        let mut query = sqlx::query(sqlx::AssertSqlSafe(sql));
        if let Some(workflow) = &filter.workflow {
            query = query.bind(workflow);
        }
        if let Some(run_id) = &filter.run_id {
            query = query.bind(run_id);
        }
        let rows = query
            .bind(i64::from(limit))
            .bind(i64::from(filter.offset))
            .fetch_all(&self.pool)
            .await?;

        let mut tasks = Vec::with_capacity(rows.len());
        for row in rows {
            let workflow_version: i64 = row.try_get("workflow_version")?;
            let waiting_since: i64 = row.try_get("waiting_since")?;
            let instructions: String = row.try_get("instructions")?;
            tasks.push(TaskSummary {
                task_id: row.try_get("task_id")?,
                run_id: row.try_get("run_id")?,
                workflow: row.try_get("workflow_name")?,
                workflow_version: u32_from_i64(workflow_version, "workflow version")?,
                node_id: row.try_get("node_id")?,
                title: row.try_get("title")?,
                waiting_since: format_ms(waiting_since),
                instructions_preview: instructions_preview(&instructions),
            });
        }
        Ok(tasks)
    }

    pub async fn get_task(&self, task_id: &str) -> Result<TaskDetail> {
        let row = sqlx::query(
            "SELECT n.task_id, n.run_id, n.node_id, n.node_type, n.title, n.status, \
                    n.instructions, n.ready_at, n.decision, n.summary, n.content, n.output_json, \
                    n.actor, n.completed_at, n.output_fields_json, r.workflow_name, \
                    r.workflow_version, r.status AS run_status, r.input_json, \
                    r.created_at AS run_created_at, r.workflow_version_id \
             FROM run_nodes n JOIN runs r ON r.id = n.run_id WHERE n.task_id = ?",
        )
        .bind(task_id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or_else(|| AppError::not_found("task", task_id))?;

        let run_id: String = row.try_get("run_id")?;
        let node_id: String = row.try_get("node_id")?;
        let node_type_raw: String = row.try_get("node_type")?;
        let status_raw: String = row.try_get("status")?;
        let status = parse_node_status(&status_raw)?;
        let run_status_raw: String = row.try_get("run_status")?;
        let run_status = parse_run_status(&run_status_raw)?;
        let workflow_version: i64 = row.try_get("workflow_version")?;
        let workflow_version_id: i64 = row.try_get("workflow_version_id")?;
        let ready_at: Option<i64> = row.try_get("ready_at")?;
        let completed_at: Option<i64> = row.try_get("completed_at")?;
        let decision_raw: Option<String> = row.try_get("decision")?;
        let output_json: Option<String> = row.try_get("output_json")?;
        let output_fields_json: String = row.try_get("output_fields_json")?;
        let input_json: String = row.try_get("input_json")?;
        let run_created_at: i64 = row.try_get("run_created_at")?;

        let output_fields: BTreeMap<String, FieldSpec> = serde_json::from_str(&output_fields_json)
            .map_err(|error| {
                AppError::internal(format!(
                    "stored output fields for task `{task_id}` are invalid: {error}"
                ))
            })?;
        let decision = match decision_raw {
            Some(raw) => Some(parse_decision(&raw)?),
            None => None,
        };
        let output = parse_optional_json(output_json.as_deref())?;
        let input: Value = serde_json::from_str(&input_json)
            .map_err(|error| AppError::internal(format!("stored run input is invalid: {error}")))?;

        let definition_row =
            sqlx::query("SELECT definition_json FROM workflow_versions WHERE id = ?")
                .bind(workflow_version_id)
                .fetch_optional(&self.pool)
                .await?
                .ok_or_else(|| {
                    AppError::internal(format!(
                        "task `{task_id}` references missing workflow version {workflow_version_id}"
                    ))
                })?;
        let definition_json: String = definition_row.try_get("definition_json")?;
        let definition = definition_from_json(&definition_json)?;
        let definition_node = definition.node(&node_id).ok_or_else(|| {
            AppError::internal(format!(
                "task `{task_id}` node `{node_id}` is absent from the pinned definition"
            ))
        })?;

        let ancestors = transitive_ancestors(&definition, &definition_node.id);
        let node_rows = sqlx::query(
            "SELECT node_id, node_type, status, decision, summary, content, output_json \
             FROM run_nodes WHERE run_id = ?",
        )
        .bind(&run_id)
        .fetch_all(&self.pool)
        .await?;
        let mut upstream = BTreeMap::new();
        for ancestor_row in node_rows {
            let ancestor_id: String = ancestor_row.try_get("node_id")?;
            if !ancestors.contains(&ancestor_id) {
                continue;
            }
            let ancestor_type_raw: String = ancestor_row.try_get("node_type")?;
            let ancestor_status_raw: String = ancestor_row.try_get("status")?;
            let ancestor_decision_raw: Option<String> = ancestor_row.try_get("decision")?;
            let ancestor_output_raw: Option<String> = ancestor_row.try_get("output_json")?;
            upstream.insert(
                ancestor_id.clone(),
                UpstreamNode {
                    node_id: ancestor_id,
                    node_type: parse_node_type(&ancestor_type_raw)?,
                    status: parse_node_status(&ancestor_status_raw)?,
                    decision: match ancestor_decision_raw {
                        Some(raw) => Some(parse_decision(&raw)?),
                        None => None,
                    },
                    summary: ancestor_row.try_get("summary")?,
                    content: ancestor_row.try_get("content")?,
                    output: parse_optional_json(ancestor_output_raw.as_deref())?,
                },
            );
        }

        let completion = if status.is_terminal() {
            Some(TaskCompletion {
                decision,
                summary: row.try_get("summary")?,
                content: row.try_get("content")?,
                output,
                actor: row.try_get("actor")?,
                completed_at: format_ms_opt(completed_at),
            })
        } else {
            None
        };

        Ok(TaskDetail {
            task_id: row.try_get("task_id")?,
            run_id,
            workflow: row.try_get("workflow_name")?,
            workflow_version: u32_from_i64(workflow_version, "workflow version")?,
            node_id,
            node_type: parse_node_type(&node_type_raw)?,
            title: row.try_get("title")?,
            status,
            instructions: row.try_get("instructions")?,
            waiting_since: format_ms_opt(ready_at),
            run: TaskRunInfo {
                status: run_status,
                input,
                created_at: format_ms(run_created_at),
            },
            upstream,
            reply_spec: ReplySpec::for_output_fields(output_fields),
            completion,
        })
    }
}

fn transitive_ancestors(definition: &WorkflowDefinition, node_id: &str) -> HashSet<String> {
    let mut ancestors = HashSet::new();
    let Some(node) = definition.node(node_id) else {
        return ancestors;
    };
    let mut stack: Vec<String> = node.needs.clone();
    while let Some(id) = stack.pop() {
        if ancestors.insert(id.clone()) {
            if let Some(parent) = definition.node(&id) {
                stack.extend(parent.needs.iter().cloned());
            }
        }
    }
    ancestors
}

fn parse_optional_json(raw: Option<&str>) -> Result<Option<Value>> {
    match raw {
        Some(raw) => serde_json::from_str(raw)
            .map(Some)
            .map_err(|error| AppError::internal(format!("stored JSON value is invalid: {error}"))),
        None => Ok(None),
    }
}

fn u32_from_i64(value: i64, label: &str) -> Result<u32> {
    u32::try_from(value)
        .map_err(|_| AppError::internal(format!("stored {label} does not fit u32: {value}")))
}

fn instructions_preview(instructions: &str) -> String {
    const PREVIEW_CHARS: usize = 200;
    let mut preview: String = instructions.chars().take(PREVIEW_CHARS).collect();
    if instructions.chars().count() > PREVIEW_CHARS {
        preview.push('…');
    }
    preview
}

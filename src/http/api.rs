//! Axum router and handlers for every SPEC section 8 endpoint.

use std::sync::Arc;
use std::time::Duration;

use axum::extract::rejection::{JsonRejection, QueryRejection, StringRejection};
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::StatusCode;
use axum::response::Html;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use tokio_util::sync::CancellationToken;
use tower_http::trace::TraceLayer;

use crate::config::{Config, RuntimeFile};
use crate::engine::{Engine, Scheduler, DEFAULT_LIST_LIMIT};
use crate::error::ValidationError;
use crate::http::dto::{Health, ShutdownResponse};
use crate::http::error::ApiError;
use crate::http::MAX_BODY_BYTES;
use crate::model::run::{RunDetail, RunFilter, RunStatus, RunSummary, StartRunRequest};
use crate::model::task::{
    CompleteTaskRequest, CompleteTaskResult, TaskDetail, TaskFilter, TaskSummary,
};
use crate::model::workflow::{
    DefineResult, WorkflowDetail, WorkflowSummary, WorkflowVersionDetail,
};
use crate::ui::INDEX_HTML;

/// How long the shutdown endpoint waits after sending its response before it
/// cancels the daemon token.
const SHUTDOWN_DELAY: Duration = Duration::from_millis(50);

/// Shared handler state: the serialized engine, its background scheduler, the
/// resolved configuration, the runtime description used by `/api/health`, and
/// the daemon shutdown token.
#[derive(Clone)]
pub struct AppState {
    engine: Engine,
    config: Arc<Config>,
    runtime: Arc<RuntimeFile>,
    scheduler: Scheduler,
    shutdown: CancellationToken,
}

impl AppState {
    pub fn new(
        engine: Engine,
        config: Config,
        runtime: RuntimeFile,
        scheduler: Scheduler,
        shutdown: CancellationToken,
    ) -> Self {
        Self {
            engine,
            config: Arc::new(config),
            runtime: Arc::new(runtime),
            scheduler,
            shutdown,
        }
    }

    pub fn engine(&self) -> &Engine {
        &self.engine
    }

    pub fn config(&self) -> &Config {
        &self.config
    }

    pub fn scheduler(&self) -> &Scheduler {
        &self.scheduler
    }

    pub fn runtime(&self) -> &RuntimeFile {
        &self.runtime
    }

    pub fn shutdown_token(&self) -> CancellationToken {
        self.shutdown.clone()
    }

    /// Trigger a graceful shutdown after the current response has had a chance
    /// to reach the client.
    fn request_shutdown(&self) {
        let shutdown = self.shutdown.clone();
        tokio::spawn(async move {
            tokio::time::sleep(SHUTDOWN_DELAY).await;
            tracing::info!("shutdown requested via API");
            shutdown.cancel();
        });
    }
}

pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/", get(index))
        .route("/api/health", get(health))
        .route("/api/workflows", get(list_workflows).post(define_workflow))
        .route("/api/workflows/{name}", get(get_workflow))
        .route(
            "/api/workflows/{name}/versions/{version}",
            get(get_workflow_version),
        )
        .route("/api/workflows/{name}/runs", post(start_run))
        .route("/api/runs", get(list_runs))
        .route("/api/runs/{id}", get(get_run))
        .route("/api/runs/{id}/cancel", post(cancel_run))
        .route("/api/tasks", get(list_tasks))
        .route("/api/tasks/{task_id}", get(get_task))
        .route("/api/tasks/{task_id}/complete", post(complete_task))
        .route("/api/shutdown", post(shutdown))
        .fallback(not_found_route)
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

async fn index() -> Html<&'static str> {
    Html(INDEX_HTML)
}

async fn health(State(state): State<AppState>) -> Json<Health> {
    Json(Health::from_runtime(state.runtime()))
}

#[derive(Debug, Default, Deserialize)]
struct Pagination {
    limit: Option<u32>,
    offset: Option<u32>,
}

impl Pagination {
    fn limit(&self) -> u32 {
        self.limit.unwrap_or(DEFAULT_LIST_LIMIT)
    }

    fn offset(&self) -> u32 {
        self.offset.unwrap_or(0)
    }
}

fn parse_pagination(
    query: Result<Query<Pagination>, QueryRejection>,
) -> Result<Pagination, ApiError> {
    query
        .map(|Query(pagination)| pagination)
        .map_err(ApiError::from_query_rejection)
}

async fn list_workflows(
    State(state): State<AppState>,
    query: Result<Query<Pagination>, QueryRejection>,
) -> Result<Json<Vec<WorkflowSummary>>, ApiError> {
    let pagination = parse_pagination(query)?;
    let workflows = state
        .engine
        .list_workflows(pagination.limit(), pagination.offset())
        .await?;
    Ok(Json(workflows))
}

async fn define_workflow(
    State(state): State<AppState>,
    body: Result<String, StringRejection>,
) -> Result<(StatusCode, Json<DefineResult>), ApiError> {
    let yaml = body.map_err(ApiError::from_string_rejection)?;
    let result = state.engine.define_workflow(&yaml).await?;
    let status = if result.created {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    Ok((status, Json(result)))
}

async fn get_workflow(
    State(state): State<AppState>,
    Path(name): Path<String>,
) -> Result<Json<WorkflowDetail>, ApiError> {
    Ok(Json(state.engine.get_workflow(&name).await?))
}

async fn get_workflow_version(
    State(state): State<AppState>,
    Path((name, version)): Path<(String, String)>,
) -> Result<Json<WorkflowVersionDetail>, ApiError> {
    let version = version.parse::<u32>().map_err(|_| {
        ApiError::validation(
            "invalid workflow version",
            vec![ValidationError::new(
                "version",
                format!("`{version}` is not a non-negative integer"),
            )],
        )
    })?;
    Ok(Json(
        state.engine.get_workflow_version(&name, version).await?,
    ))
}

async fn start_run(
    State(state): State<AppState>,
    Path(name): Path<String>,
    body: Result<Json<StartRunRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<RunSummary>), ApiError> {
    let request = body.map_err(ApiError::from_json_rejection)?.0;
    let run = state.engine.start_run(&name, request).await?;
    Ok((StatusCode::CREATED, Json(run)))
}

#[derive(Debug, Deserialize)]
struct RunListQuery {
    workflow: Option<String>,
    status: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
}

async fn list_runs(
    State(state): State<AppState>,
    query: Result<Query<RunListQuery>, QueryRejection>,
) -> Result<Json<Vec<RunSummary>>, ApiError> {
    let Query(query) = query.map_err(ApiError::from_query_rejection)?;
    let status = match query.status.as_deref() {
        Some(raw) => Some(RunStatus::parse(raw).ok_or_else(|| {
            ApiError::validation(
                "invalid run status",
                vec![ValidationError::new(
                    "status",
                    format!("unknown run status `{raw}`"),
                )],
            )
        })?),
        None => None,
    };
    let filter = RunFilter {
        workflow: query.workflow,
        status,
        limit: query.limit.unwrap_or(DEFAULT_LIST_LIMIT),
        offset: query.offset.unwrap_or(0),
    };
    Ok(Json(state.engine.list_runs(&filter).await?))
}

async fn get_run(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<RunDetail>, ApiError> {
    Ok(Json(state.engine.get_run(&id).await?))
}

async fn cancel_run(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<RunSummary>, ApiError> {
    Ok(Json(state.engine.cancel_run(&id).await?))
}

#[derive(Debug, Deserialize)]
struct TaskListQuery {
    workflow: Option<String>,
    run_id: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
}

async fn list_tasks(
    State(state): State<AppState>,
    query: Result<Query<TaskListQuery>, QueryRejection>,
) -> Result<Json<Vec<TaskSummary>>, ApiError> {
    let Query(query) = query.map_err(ApiError::from_query_rejection)?;
    let filter = TaskFilter {
        workflow: query.workflow,
        run_id: query.run_id,
        limit: query.limit.unwrap_or(DEFAULT_LIST_LIMIT),
        offset: query.offset.unwrap_or(0),
    };
    Ok(Json(state.engine.list_tasks(&filter).await?))
}

async fn get_task(
    State(state): State<AppState>,
    Path(task_id): Path<String>,
) -> Result<Json<TaskDetail>, ApiError> {
    Ok(Json(state.engine.get_task(&task_id).await?))
}

async fn complete_task(
    State(state): State<AppState>,
    Path(task_id): Path<String>,
    body: Result<Json<CompleteTaskRequest>, JsonRejection>,
) -> Result<Json<CompleteTaskResult>, ApiError> {
    let request = body.map_err(ApiError::from_json_rejection)?.0;
    Ok(Json(state.engine.complete_task(&task_id, request).await?))
}

async fn shutdown(State(state): State<AppState>) -> (StatusCode, Json<ShutdownResponse>) {
    state.request_shutdown();
    (
        StatusCode::ACCEPTED,
        Json(ShutdownResponse {
            status: "shutting_down".to_string(),
        }),
    )
}

async fn not_found_route() -> ApiError {
    ApiError::not_found("route", "unknown")
}

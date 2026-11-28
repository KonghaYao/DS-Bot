//! Workflow-facing DTOs used by the HTTP layer (stage 2).

use serde::{Deserialize, Serialize};

use crate::model::definition::WorkflowDefinition;
use crate::model::run::RunStatus;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DefineResult {
    pub name: String,
    pub version: u32,
    pub hash: String,
    pub node_count: u32,
    pub created: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct RunCounts {
    pub running: u32,
    pub succeeded: u32,
    pub failed: u32,
    pub cancelled: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LastRun {
    pub id: String,
    pub status: RunStatus,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkflowSummary {
    pub name: String,
    pub description: Option<String>,
    pub latest_version: u32,
    pub node_count: u32,
    pub created_at: String,
    pub updated_at: String,
    pub run_counts: RunCounts,
    pub last_run: Option<LastRun>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkflowVersionSummary {
    pub version: u32,
    pub hash: String,
    pub node_count: u32,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkflowDetail {
    pub name: String,
    pub description: Option<String>,
    pub latest_version: u32,
    pub versions: Vec<WorkflowVersionSummary>,
    pub yaml: String,
    pub definition: WorkflowDefinition,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkflowVersionDetail {
    pub name: String,
    pub version: u32,
    pub hash: String,
    pub node_count: u32,
    pub created_at: String,
    pub yaml: String,
    pub definition: WorkflowDefinition,
}

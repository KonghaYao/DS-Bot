//! Run status enums and run-facing DTOs.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::model::definition::{FailurePolicy, JoinMode, NodeType, WorkflowDefinition};
use crate::model::field::FieldSpec;
use crate::model::task::Decision;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunStatus {
    Running,
    Succeeded,
    Failed,
    Cancelled,
}

impl RunStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Succeeded => "succeeded",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "running" => Some(Self::Running),
            "succeeded" => Some(Self::Succeeded),
            "failed" => Some(Self::Failed),
            "cancelled" => Some(Self::Cancelled),
            _ => None,
        }
    }

    pub fn is_terminal(self) -> bool {
        !matches!(self, Self::Running)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NodeStatus {
    Pending,
    Waiting,
    Succeeded,
    Failed,
    Skipped,
    Cancelled,
}

impl NodeStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Waiting => "waiting",
            Self::Succeeded => "succeeded",
            Self::Failed => "failed",
            Self::Skipped => "skipped",
            Self::Cancelled => "cancelled",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "pending" => Some(Self::Pending),
            "waiting" => Some(Self::Waiting),
            "succeeded" => Some(Self::Succeeded),
            "failed" => Some(Self::Failed),
            "skipped" => Some(Self::Skipped),
            "cancelled" => Some(Self::Cancelled),
            _ => None,
        }
    }

    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            Self::Succeeded | Self::Failed | Self::Skipped | Self::Cancelled
        )
    }

    pub fn is_active(self) -> bool {
        matches!(self, Self::Pending | Self::Waiting)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StartRunRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<u32>,
    #[serde(default = "empty_object")]
    pub input: Value,
}

fn empty_object() -> Value {
    Value::Object(serde_json::Map::new())
}

impl Default for StartRunRequest {
    fn default() -> Self {
        Self {
            version: None,
            input: empty_object(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RunProgress {
    pub total: u32,
    pub pending: u32,
    pub waiting: u32,
    pub succeeded: u32,
    pub failed: u32,
    pub skipped: u32,
    pub cancelled: u32,
}

impl RunProgress {
    pub fn from_counts(counts: &BTreeMap<NodeStatus, u32>) -> Self {
        let mut progress = Self {
            total: 0,
            pending: 0,
            waiting: 0,
            succeeded: 0,
            failed: 0,
            skipped: 0,
            cancelled: 0,
        };
        for (status, count) in counts {
            progress.total = progress.total.saturating_add(*count);
            match status {
                NodeStatus::Pending => progress.pending = *count,
                NodeStatus::Waiting => progress.waiting = *count,
                NodeStatus::Succeeded => progress.succeeded = *count,
                NodeStatus::Failed => progress.failed = *count,
                NodeStatus::Skipped => progress.skipped = *count,
                NodeStatus::Cancelled => progress.cancelled = *count,
            }
        }
        progress
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RunSummary {
    pub id: String,
    pub workflow: String,
    pub workflow_version: u32,
    pub status: RunStatus,
    pub created_at: String,
    pub ended_at: Option<String>,
    pub error: Option<String>,
    pub progress: RunProgress,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RunNode {
    pub node_id: String,
    pub task_id: String,
    #[serde(rename = "type")]
    pub node_type: NodeType,
    pub title: String,
    pub status: NodeStatus,
    pub needs: Vec<String>,
    pub join: JoinMode,
    pub on_failure: FailurePolicy,
    pub instructions: String,
    pub output_fields: BTreeMap<String, FieldSpec>,
    pub decision: Option<Decision>,
    pub summary: Option<String>,
    pub content: Option<String>,
    pub output: Option<Value>,
    pub actor: Option<String>,
    pub error: Option<String>,
    pub waiting_since: Option<String>,
    pub not_before: Option<String>,
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RunEvent {
    pub id: i64,
    pub node_id: Option<String>,
    pub task_id: Option<String>,
    pub kind: String,
    pub payload: Value,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RunDetail {
    #[serde(flatten)]
    pub run: RunSummary,
    pub input: Value,
    pub definition: WorkflowDefinition,
    pub yaml: String,
    pub nodes: Vec<RunNode>,
    pub events: Vec<RunEvent>,
}

#[derive(Debug, Clone, Default)]
pub struct RunFilter {
    pub workflow: Option<String>,
    pub status: Option<RunStatus>,
    pub limit: u32,
    pub offset: u32,
}

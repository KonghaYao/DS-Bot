//! Agent task DTOs, reply validation envelope, and task status helpers.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::model::definition::NodeType;
use crate::model::field::FieldSpec;
use crate::model::run::{NodeStatus, RunStatus};

pub const SUMMARY_MAX_LEN: usize = 4000;
pub const CONTENT_MAX_LEN: usize = 50_000;
pub const ACTOR_MAX_LEN: usize = 128;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Approve,
    Reject,
}

impl Decision {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Approve => "approve",
            Self::Reject => "reject",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "approve" => Some(Self::Approve),
            "reject" => Some(Self::Reject),
            _ => None,
        }
    }
}

/// Fixed completion envelope accepted by `complete_task`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CompleteTaskRequest {
    pub decision: Decision,
    pub summary: String,
    #[serde(default = "empty_object")]
    pub output: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actor: Option<String>,
}

fn empty_object() -> Value {
    Value::Object(serde_json::Map::new())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CompleteTaskResult {
    pub task_id: String,
    pub run_id: String,
    pub node_id: String,
    pub node_status: NodeStatus,
    pub run_status: RunStatus,
    pub idempotent: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaskSummary {
    pub task_id: String,
    pub run_id: String,
    pub workflow: String,
    pub workflow_version: u32,
    pub node_id: String,
    pub title: String,
    pub waiting_since: String,
    pub instructions_preview: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaskRunInfo {
    pub status: RunStatus,
    pub input: Value,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpstreamNode {
    pub node_id: String,
    #[serde(rename = "type")]
    pub node_type: NodeType,
    pub status: NodeStatus,
    pub decision: Option<Decision>,
    pub summary: Option<String>,
    pub content: Option<String>,
    pub output: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DecisionSpec {
    pub allowed: Vec<Decision>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SummarySpec {
    pub required: bool,
    pub max_length: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OutputSpec {
    pub fields: BTreeMap<String, FieldSpec>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ActorSpec {
    pub required: bool,
    pub max_length: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReplySpec {
    pub decision: DecisionSpec,
    pub summary: SummarySpec,
    pub output: OutputSpec,
    pub actor: ActorSpec,
}

impl ReplySpec {
    pub fn for_output_fields(fields: BTreeMap<String, FieldSpec>) -> Self {
        Self {
            decision: DecisionSpec {
                allowed: vec![Decision::Approve, Decision::Reject],
            },
            summary: SummarySpec {
                required: true,
                max_length: SUMMARY_MAX_LEN as u32,
            },
            output: OutputSpec { fields },
            actor: ActorSpec {
                required: false,
                max_length: ACTOR_MAX_LEN as u32,
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaskCompletion {
    pub decision: Option<Decision>,
    pub summary: Option<String>,
    pub content: Option<String>,
    pub output: Option<Value>,
    pub actor: Option<String>,
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaskDetail {
    pub task_id: String,
    pub run_id: String,
    pub workflow: String,
    pub workflow_version: u32,
    pub node_id: String,
    pub node_type: NodeType,
    pub title: String,
    pub status: NodeStatus,
    pub instructions: String,
    pub waiting_since: Option<String>,
    pub run: TaskRunInfo,
    pub upstream: BTreeMap<String, UpstreamNode>,
    pub reply_spec: ReplySpec,
    pub completion: Option<TaskCompletion>,
}

#[derive(Debug, Clone, Default)]
pub struct TaskFilter {
    pub workflow: Option<String>,
    pub run_id: Option<String>,
    pub limit: u32,
    pub offset: u32,
}

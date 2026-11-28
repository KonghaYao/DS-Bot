//! Pure DAG transition planner. No I/O and no clock access: callers pass the
//! current timestamp and receive the transitions to persist.

use std::collections::HashMap;

use crate::model::definition::{JoinMode, NodeType};
use crate::model::run::{NodeStatus, RunStatus};

/// In-memory node snapshot consumed by the planner.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AdvanceNode {
    pub id: String,
    pub node_type: NodeType,
    pub needs: Vec<String>,
    pub join: JoinMode,
    pub status: NodeStatus,
    pub not_before: Option<i64>,
    /// Delay duration in milliseconds. Zero for non-delay nodes.
    pub delay_ms: i64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Transition {
    Waiting {
        node_id: String,
        ready_at: i64,
        not_before: Option<i64>,
    },
    Succeeded {
        node_id: String,
    },
    Skipped {
        node_id: String,
        reason: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AdvancePlan {
    pub transitions: Vec<Transition>,
    /// Set when every node is terminal; the run status to persist.
    pub run_status: Option<RunStatus>,
    /// First failed node error when the run is failed.
    pub run_error: Option<String>,
}

/// Plan every transition that is possible at `now_ms`.
///
/// The planner loops until there are no new transitions, so noop/join chains
/// advance completely within one tick. Delay nodes only become ready when
/// `not_before <= now_ms`; a delay created in this tick can never complete in
/// the same tick because durations are strictly positive.
pub fn plan_advance(nodes: &[AdvanceNode], now_ms: i64) -> AdvancePlan {
    let mut states: Vec<AdvanceNode> = nodes.to_vec();
    let mut transitions = Vec::new();

    loop {
        let mut progressed = false;
        let index: HashMap<String, usize> = states
            .iter()
            .enumerate()
            .map(|(index, node)| (node.id.clone(), index))
            .collect();

        for node_index in 0..states.len() {
            if states[node_index].status != NodeStatus::Pending {
                continue;
            }
            match readiness(&states, node_index, &index) {
                Readiness::Blocked => {}
                Readiness::Skipped(reason) => {
                    states[node_index].status = NodeStatus::Skipped;
                    transitions.push(Transition::Skipped {
                        node_id: states[node_index].id.clone(),
                        reason: reason.to_string(),
                    });
                    progressed = true;
                }
                Readiness::Ready => {
                    let node = &states[node_index];
                    match node.node_type {
                        NodeType::Noop | NodeType::Join => {
                            states[node_index].status = NodeStatus::Succeeded;
                            transitions.push(Transition::Succeeded {
                                node_id: states[node_index].id.clone(),
                            });
                        }
                        NodeType::Delay => {
                            let not_before = now_ms.saturating_add(node.delay_ms);
                            states[node_index].status = NodeStatus::Waiting;
                            states[node_index].not_before = Some(not_before);
                            transitions.push(Transition::Waiting {
                                node_id: states[node_index].id.clone(),
                                ready_at: now_ms,
                                not_before: Some(not_before),
                            });
                        }
                        NodeType::Agent => {
                            states[node_index].status = NodeStatus::Waiting;
                            states[node_index].not_before = None;
                            transitions.push(Transition::Waiting {
                                node_id: states[node_index].id.clone(),
                                ready_at: now_ms,
                                not_before: None,
                            });
                        }
                    }
                    progressed = true;
                }
            }
        }

        for node in &mut states {
            if node.status == NodeStatus::Waiting
                && node.node_type == NodeType::Delay
                && node
                    .not_before
                    .is_some_and(|not_before| not_before <= now_ms)
            {
                node.status = NodeStatus::Succeeded;
                transitions.push(Transition::Succeeded {
                    node_id: node.id.clone(),
                });
                progressed = true;
            }
        }

        if !progressed {
            break;
        }
    }

    // Consistency fallback: if nothing can ever become ready (for example a
    // persisted cycle from a corrupt database), mark pending nodes unreachable
    // so the run cannot stay running forever.
    let has_waiting = states.iter().any(|node| node.status == NodeStatus::Waiting);
    if !has_waiting {
        for node in &mut states {
            if node.status == NodeStatus::Pending {
                node.status = NodeStatus::Skipped;
                transitions.push(Transition::Skipped {
                    node_id: node.id.clone(),
                    reason: "unreachable".to_string(),
                });
            }
        }
    }

    let all_terminal = states.iter().all(|node| node.status.is_terminal());
    let run_status = if all_terminal {
        if states.iter().any(|node| node.status == NodeStatus::Failed) {
            Some(RunStatus::Failed)
        } else if states
            .iter()
            .any(|node| node.status == NodeStatus::Cancelled)
        {
            Some(RunStatus::Cancelled)
        } else {
            Some(RunStatus::Succeeded)
        }
    } else {
        None
    };

    let run_error = if run_status == Some(RunStatus::Failed) {
        states
            .iter()
            .find(|node| node.status == NodeStatus::Failed)
            .map(|node| {
                node.error
                    .clone()
                    .unwrap_or_else(|| format!("node `{}` failed", node.id))
            })
    } else {
        None
    };

    AdvancePlan {
        transitions,
        run_status,
        run_error,
    }
}

enum Readiness {
    Ready,
    Blocked,
    Skipped(&'static str),
}

fn readiness(
    nodes: &[AdvanceNode],
    node_index: usize,
    index: &HashMap<String, usize>,
) -> Readiness {
    let node = &nodes[node_index];
    if node.needs.is_empty() {
        return Readiness::Ready;
    }

    let mut dependencies = Vec::with_capacity(node.needs.len());
    for need in &node.needs {
        match index.get(need.as_str()) {
            Some(index) => dependencies.push(&nodes[*index]),
            None => return Readiness::Skipped("missing_dependency"),
        }
    }

    match node.join {
        JoinMode::All => {
            if dependencies
                .iter()
                .all(|dependency| dependency.status == NodeStatus::Succeeded)
            {
                Readiness::Ready
            } else if dependencies.iter().any(|dependency| {
                matches!(
                    dependency.status,
                    NodeStatus::Failed | NodeStatus::Skipped | NodeStatus::Cancelled
                )
            }) {
                Readiness::Skipped("upstream_failed")
            } else {
                Readiness::Blocked
            }
        }
        JoinMode::Any => {
            if dependencies
                .iter()
                .any(|dependency| dependency.status == NodeStatus::Succeeded)
            {
                Readiness::Ready
            } else if dependencies
                .iter()
                .all(|dependency| dependency.status.is_terminal())
            {
                Readiness::Skipped("upstream_failed")
            } else {
                Readiness::Blocked
            }
        }
    }
}

#[cfg(test)]
#[path = "advance_test.rs"]
mod tests;

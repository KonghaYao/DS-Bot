use crate::engine::advance::{plan_advance, AdvanceNode, Transition};
use crate::model::definition::{JoinMode, NodeType};
use crate::model::run::{NodeStatus, RunStatus};

fn node(id: &str, node_type: NodeType, needs: &[&str], join: JoinMode) -> AdvanceNode {
    AdvanceNode {
        id: id.to_string(),
        node_type,
        needs: needs.iter().map(|need| (*need).to_string()).collect(),
        join,
        status: NodeStatus::Pending,
        not_before: None,
        delay_ms: 0,
        error: None,
    }
}

fn with_status(mut node: AdvanceNode, status: NodeStatus) -> AdvanceNode {
    node.status = status;
    node
}

#[test]
fn noop_chain_advances_within_one_tick() {
    let nodes = vec![
        node("a", NodeType::Noop, &[], JoinMode::All),
        node("b", NodeType::Noop, &["a"], JoinMode::All),
        node("c", NodeType::Noop, &["b"], JoinMode::All),
    ];
    let plan = plan_advance(&nodes, 1_000);
    assert_eq!(plan.transitions.len(), 3);
    assert!(plan
        .transitions
        .iter()
        .all(|transition| matches!(transition, Transition::Succeeded { .. })));
    assert_eq!(plan.run_status, Some(RunStatus::Succeeded));
}

#[test]
fn join_all_waits_then_skips_when_a_dependency_fails() {
    let nodes = vec![
        with_status(
            node("a", NodeType::Agent, &[], JoinMode::All),
            NodeStatus::Succeeded,
        ),
        with_status(
            node("b", NodeType::Agent, &[], JoinMode::All),
            NodeStatus::Waiting,
        ),
        node("join", NodeType::Join, &["a", "b"], JoinMode::All),
    ];
    let plan = plan_advance(&nodes, 1_000);
    assert!(plan.transitions.is_empty());
    assert_eq!(plan.run_status, None);

    let mut failed = nodes.clone();
    failed[1].status = NodeStatus::Failed;
    failed[1].error = Some("nope".to_string());
    let plan = plan_advance(&failed, 1_000);
    assert_eq!(
        plan.transitions,
        vec![Transition::Skipped {
            node_id: "join".to_string(),
            reason: "upstream_failed".to_string(),
        }]
    );
    assert_eq!(plan.run_status, Some(RunStatus::Failed));
    assert_eq!(plan.run_error.as_deref(), Some("nope"));
}

#[test]
fn join_all_skips_on_cancelled_dependency() {
    let nodes = vec![
        with_status(
            node("a", NodeType::Agent, &[], JoinMode::All),
            NodeStatus::Cancelled,
        ),
        with_status(
            node("b", NodeType::Agent, &[], JoinMode::All),
            NodeStatus::Succeeded,
        ),
        node("join", NodeType::Join, &["a", "b"], JoinMode::All),
    ];
    let plan = plan_advance(&nodes, 1_000);
    assert!(matches!(
        &plan.transitions[..],
        [Transition::Skipped { node_id, .. }] if node_id == "join"
    ));
    assert_eq!(plan.run_status, Some(RunStatus::Cancelled));
}

#[test]
fn join_any_advances_on_first_success() {
    let nodes = vec![
        with_status(
            node("a", NodeType::Agent, &[], JoinMode::All),
            NodeStatus::Succeeded,
        ),
        with_status(
            node("b", NodeType::Agent, &[], JoinMode::All),
            NodeStatus::Waiting,
        ),
        node("join", NodeType::Join, &["a", "b"], JoinMode::Any),
        node("after", NodeType::Noop, &["join"], JoinMode::All),
    ];
    let plan = plan_advance(&nodes, 1_000);
    assert_eq!(
        plan.transitions,
        vec![
            Transition::Succeeded {
                node_id: "join".to_string(),
            },
            Transition::Succeeded {
                node_id: "after".to_string(),
            },
        ]
    );
    assert_eq!(plan.run_status, None);

    let mut all_done = nodes.clone();
    all_done[1].status = NodeStatus::Succeeded;
    all_done[2].status = NodeStatus::Succeeded;
    all_done[3].status = NodeStatus::Succeeded;
    let plan = plan_advance(&all_done, 1_000);
    assert_eq!(plan.run_status, Some(RunStatus::Succeeded));
}

#[test]
fn join_any_skips_when_all_dependencies_terminal_without_success() {
    let nodes = vec![
        with_status(
            node("a", NodeType::Noop, &[], JoinMode::All),
            NodeStatus::Failed,
        ),
        with_status(
            node("b", NodeType::Noop, &[], JoinMode::All),
            NodeStatus::Skipped,
        ),
        node("join", NodeType::Join, &["a", "b"], JoinMode::Any),
    ];
    let plan = plan_advance(&nodes, 1_000);
    assert!(matches!(
        &plan.transitions[..],
        [Transition::Skipped { node_id, .. }] if node_id == "join"
    ));
    assert_eq!(plan.run_status, Some(RunStatus::Failed));

    let nodes = vec![
        with_status(
            node("a", NodeType::Noop, &[], JoinMode::All),
            NodeStatus::Skipped,
        ),
        with_status(
            node("b", NodeType::Agent, &[], JoinMode::All),
            NodeStatus::Waiting,
        ),
        node("join", NodeType::Join, &["a", "b"], JoinMode::Any),
    ];
    let plan = plan_advance(&nodes, 1_000);
    assert!(plan.transitions.is_empty());
    assert_eq!(plan.run_status, None);
}

#[test]
fn delay_waits_until_not_before_then_unblocks_downstream() {
    let mut delay = node("wait", NodeType::Delay, &[], JoinMode::All);
    delay.delay_ms = 100;
    let nodes = vec![
        delay,
        node("after", NodeType::Noop, &["wait"], JoinMode::All),
    ];

    let plan = plan_advance(&nodes, 1_000);
    assert_eq!(
        plan.transitions,
        vec![Transition::Waiting {
            node_id: "wait".to_string(),
            ready_at: 1_000,
            not_before: Some(1_100),
        }]
    );
    assert_eq!(plan.run_status, None);

    let mut waiting = nodes.clone();
    waiting[0].status = NodeStatus::Waiting;
    waiting[0].not_before = Some(1_100);
    let plan = plan_advance(&waiting, 1_099);
    assert!(plan.transitions.is_empty());

    let plan = plan_advance(&waiting, 1_100);
    assert_eq!(
        plan.transitions,
        vec![
            Transition::Succeeded {
                node_id: "wait".to_string(),
            },
            Transition::Succeeded {
                node_id: "after".to_string(),
            },
        ]
    );
    assert_eq!(plan.run_status, Some(RunStatus::Succeeded));
}

#[test]
fn agents_become_waiting_without_not_before() {
    let nodes = vec![node("agent", NodeType::Agent, &[], JoinMode::All)];
    let plan = plan_advance(&nodes, 50);
    assert_eq!(
        plan.transitions,
        vec![Transition::Waiting {
            node_id: "agent".to_string(),
            ready_at: 50,
            not_before: None,
        }]
    );
    assert_eq!(plan.run_status, None);
}

#[test]
fn unreachable_pending_nodes_are_skipped_as_fallback() {
    let nodes = vec![
        node("a", NodeType::Noop, &["b"], JoinMode::All),
        node("b", NodeType::Noop, &["a"], JoinMode::All),
    ];
    let plan = plan_advance(&nodes, 1_000);
    assert_eq!(plan.transitions.len(), 2);
    assert!(plan.transitions.iter().all(|transition| matches!(
        transition,
        Transition::Skipped { reason, .. } if reason == "unreachable"
    )));
    assert_eq!(plan.run_status, Some(RunStatus::Succeeded));
}

#[test]
fn completed_run_is_reported_terminal_without_transitions() {
    let nodes = vec![
        with_status(
            node("a", NodeType::Noop, &[], JoinMode::All),
            NodeStatus::Succeeded,
        ),
        with_status(
            node("b", NodeType::Noop, &[], JoinMode::All),
            NodeStatus::Succeeded,
        ),
    ];
    let plan = plan_advance(&nodes, 1_000);
    assert!(plan.transitions.is_empty());
    assert_eq!(plan.run_status, Some(RunStatus::Succeeded));
}

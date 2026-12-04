/** Pure DAG transition planner. Mirrors `src/engine/advance.rs`. */

import type { JoinMode, NodeType } from '../model/definition.ts';
import type { NodeStatus, RunStatus } from '../model/run.ts';

export interface AdvanceNode {
  id: string;
  node_type: NodeType;
  needs: string[];
  join: JoinMode;
  status: NodeStatus;
  not_before: number | null;
  delay_ms: number;
  error: string | null;
}

export type Transition =
  | { kind: 'waiting'; node_id: string; ready_at: number; not_before: number | null }
  | { kind: 'succeeded'; node_id: string }
  | { kind: 'skipped'; node_id: string; reason: string };

export interface AdvancePlan {
  transitions: Transition[];
  run_status: RunStatus | null;
  run_error: string | null;
}

type Readiness = 'ready' | 'blocked' | 'skipped:missing_dependency' | 'skipped:upstream_failed';

export function planAdvance(nodes: AdvanceNode[], nowMs: number): AdvancePlan {
  const states = nodes.map((node) => ({ ...node }));
  const transitions: Transition[] = [];

  for (;;) {
    let progressed = false;
    const index = new Map<string, number>();
    states.forEach((node, i) => index.set(node.id, i));

    for (let i = 0; i < states.length; i += 1) {
      if (states[i]!.status !== 'pending') continue;
      const readiness = readinessOf(states, i, index);
      if (readiness === 'blocked') continue;
      if (readiness.startsWith('skipped:')) {
        states[i]!.status = 'skipped';
        transitions.push({
          kind: 'skipped',
          node_id: states[i]!.id,
          reason: readiness.slice('skipped:'.length),
        });
        progressed = true;
        continue;
      }

      const node = states[i]!;
      if (node.node_type === 'noop' || node.node_type === 'join') {
        node.status = 'succeeded';
        transitions.push({ kind: 'succeeded', node_id: node.id });
      } else if (node.node_type === 'delay') {
        const notBefore = Math.min(Number.MAX_SAFE_INTEGER, nowMs + node.delay_ms);
        node.status = 'waiting';
        node.not_before = notBefore;
        transitions.push({
          kind: 'waiting',
          node_id: node.id,
          ready_at: nowMs,
          not_before: notBefore,
        });
      } else {
        node.status = 'waiting';
        node.not_before = null;
        transitions.push({ kind: 'waiting', node_id: node.id, ready_at: nowMs, not_before: null });
      }
      progressed = true;
    }

    for (const node of states) {
      if (node.status === 'waiting' && node.node_type === 'delay'
        && node.not_before !== null && node.not_before <= nowMs) {
        node.status = 'succeeded';
        transitions.push({ kind: 'succeeded', node_id: node.id });
        progressed = true;
      }
    }

    if (!progressed) break;
  }

  const hasWaiting = states.some((node) => node.status === 'waiting');
  if (!hasWaiting) {
    for (const node of states) {
      if (node.status === 'pending') {
        node.status = 'skipped';
        transitions.push({ kind: 'skipped', node_id: node.id, reason: 'unreachable' });
      }
    }
  }

  const allTerminal = states.every((node) => isTerminal(node.status));
  let runStatus: RunStatus | null = null;
  if (allTerminal) {
    if (states.some((node) => node.status === 'failed')) runStatus = 'failed';
    else if (states.some((node) => node.status === 'cancelled')) runStatus = 'cancelled';
    else runStatus = 'succeeded';
  }
  const failed = runStatus === 'failed' ? states.find((node) => node.status === 'failed') : undefined;
  const runError = failed === undefined ? null : (failed.error ?? `node \`${failed.id}\` failed`);

  return { transitions, run_status: runStatus, run_error: runError };
}

function readinessOf(nodes: AdvanceNode[], nodeIndex: number, index: Map<string, number>): Readiness {
  const node = nodes[nodeIndex]!;
  if (node.needs.length === 0) return 'ready';

  const dependencies: AdvanceNode[] = [];
  for (const need of node.needs) {
    const target = index.get(need);
    if (target === undefined) return 'skipped:missing_dependency';
    dependencies.push(nodes[target]!);
  }

  if (node.join === 'all') {
    if (dependencies.every((dependency) => dependency.status === 'succeeded')) return 'ready';
    if (dependencies.some((dependency) => isFailureTerminal(dependency.status))) {
      return 'skipped:upstream_failed';
    }
    return 'blocked';
  }

  if (dependencies.some((dependency) => dependency.status === 'succeeded')) return 'ready';
  if (dependencies.every((dependency) => isTerminal(dependency.status))) {
    return 'skipped:upstream_failed';
  }
  return 'blocked';
}

function isTerminal(status: NodeStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'skipped' || status === 'cancelled';
}

function isFailureTerminal(status: NodeStatus): boolean {
  return status === 'failed' || status === 'skipped' || status === 'cancelled';
}

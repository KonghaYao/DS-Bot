/** Run status enums and run-facing DTOs. Mirrors `src/model/run.rs`. */

import type { FailurePolicy, JoinMode, NodeType, WorkflowDefinition } from './definition.ts';
import type { FieldSpec } from './field.ts';
import type { Decision } from './task.ts';

export type RunStatus = 'running' | 'succeeded' | 'failed' | 'cancelled';
export type NodeStatus = 'pending' | 'waiting' | 'succeeded' | 'failed' | 'skipped' | 'cancelled';

export const RUN_STATUSES: readonly RunStatus[] = ['running', 'succeeded', 'failed', 'cancelled'];
export const NODE_STATUSES: readonly NodeStatus[] = [
  'pending',
  'waiting',
  'succeeded',
  'failed',
  'skipped',
  'cancelled',
];

export function parseRunStatus(value: string): RunStatus {
  if ((RUN_STATUSES as readonly string[]).includes(value)) return value as RunStatus;
  throw new Error(`invalid run status in database: \`${value}\``);
}

export function parseNodeStatus(value: string): NodeStatus {
  if ((NODE_STATUSES as readonly string[]).includes(value)) return value as NodeStatus;
  throw new Error(`invalid node status in database: \`${value}\``);
}

export function runStatusIsTerminal(status: RunStatus): boolean {
  return status !== 'running';
}

export function nodeStatusIsTerminal(status: NodeStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'skipped' || status === 'cancelled';
}

export function nodeStatusIsActive(status: NodeStatus): boolean {
  return status === 'pending' || status === 'waiting';
}

export interface StartRunRequest {
  version?: number;
  input: unknown;
  /** Short human-readable description of what this run is for. */
  description?: string;
}

export interface RunProgress {
  total: number;
  pending: number;
  waiting: number;
  succeeded: number;
  failed: number;
  skipped: number;
  cancelled: number;
}

export function emptyProgress(): RunProgress {
  return { total: 0, pending: 0, waiting: 0, succeeded: 0, failed: 0, skipped: 0, cancelled: 0 };
}

export function progressFromCounts(counts: Partial<Record<NodeStatus, number>>): RunProgress {
  const progress = emptyProgress();
  for (const [status, count] of Object.entries(counts) as [NodeStatus, number][]) {
    progress.total = Math.min(Number.MAX_SAFE_INTEGER, progress.total + count);
    progress[status] = count;
  }
  return progress;
}

export interface RunSummary {
  id: string;
  workflow: string;
  workflow_version: number;
  description: string | null;
  status: RunStatus;
  created_at: string;
  ended_at: string | null;
  error: string | null;
  progress: RunProgress;
}

export interface RunNode {
  node_id: string;
  task_id: string;
  type: NodeType;
  title: string;
  status: NodeStatus;
  needs: string[];
  join: JoinMode;
  on_failure: FailurePolicy;
  instructions: string;
  output_fields: Record<string, FieldSpec>;
  decision: Decision | null;
  summary: string | null;
  content: string | null;
  output: unknown | null;
  actor: string | null;
  error: string | null;
  waiting_since: string | null;
  not_before: string | null;
  completed_at: string | null;
}

export interface RunEvent {
  id: number;
  node_id: string | null;
  task_id: string | null;
  kind: string;
  payload: unknown;
  created_at: string;
}

export interface RunDetail extends RunSummary {
  input: unknown;
  definition: WorkflowDefinition;
  yaml: string;
  nodes: RunNode[];
  events: RunEvent[];
}

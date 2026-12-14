/** Agent task DTOs, reply validation envelope, and task status helpers. */

import type { NodeType } from './definition.ts';
import type { FieldSpec } from './field.ts';
import type { NodeStatus, RunStatus } from './run.ts';

export const SUMMARY_MAX_LEN = 4000;
export const CONTENT_MAX_LEN = 50_000;
export const ACTOR_MAX_LEN = 128;

export type Decision = 'approve' | 'reject';

export function isDecision(value: unknown): value is Decision {
  return value === 'approve' || value === 'reject';
}

export interface CompleteTaskRequest {
  decision: Decision;
  summary: string;
  output?: unknown;
  content?: string;
  actor?: string;
}

export interface CompleteTaskResult {
  task_id: string;
  run_id: string;
  node_id: string;
  node_status: NodeStatus;
  run_status: RunStatus;
  idempotent: boolean;
}

export interface TaskSummary {
  task_id: string;
  run_id: string;
  workflow: string;
  workflow_version: number;
  node_id: string;
  title: string;
  waiting_since: string;
  instructions_preview: string;
}

export interface TaskRunInfo {
  status: RunStatus;
  input: unknown;
  created_at: string;
  description: string | null;
}

export interface UpstreamNode {
  node_id: string;
  type: NodeType;
  status: NodeStatus;
  decision: Decision | null;
  summary: string | null;
  content: string | null;
  output: unknown | null;
}

export interface DecisionSpec {
  allowed: Decision[];
}

export interface SummarySpec {
  required: boolean;
  max_length: number;
}

export interface OutputSpec {
  fields: Record<string, FieldSpec>;
}

export interface ActorSpec {
  required: boolean;
  max_length: number;
}

export interface ReplySpec {
  decision: DecisionSpec;
  summary: SummarySpec;
  output: OutputSpec;
  actor: ActorSpec;
}

export function replySpecFor(fields: Record<string, FieldSpec>): ReplySpec {
  return {
    decision: { allowed: ['approve', 'reject'] },
    summary: { required: true, max_length: SUMMARY_MAX_LEN },
    output: { fields },
    actor: { required: false, max_length: ACTOR_MAX_LEN },
  };
}

export interface TaskCompletion {
  decision: Decision | null;
  summary: string | null;
  content: string | null;
  output: unknown | null;
  actor: string | null;
  completed_at: string | null;
}

export interface TaskLoopContext {
  node_id: string;
  iteration: number;
  iterations: number;
}

export interface TaskDetail {
  task_id: string;
  run_id: string;
  workflow: string;
  workflow_version: number;
  node_id: string;
  node_type: NodeType;
  title: string;
  status: NodeStatus;
  instructions: string;
  waiting_since: string | null;
  run: TaskRunInfo;
  upstream: Record<string, UpstreamNode>;
  reply_spec: ReplySpec;
  completion: TaskCompletion | null;
  loop: TaskLoopContext | null;
  mode: 'single' | 'board' | 'subagent' | null;
}

export interface TaskFilter {
  workflow?: string;
  run_id?: string;
  limit?: number;
  offset?: number;
}

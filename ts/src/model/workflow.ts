/** Workflow-facing DTOs used by the HTTP layer. */

import type { WorkflowDefinition } from './definition.ts';
import type { RunStatus } from './run.ts';

export interface DefineResult {
  name: string;
  version: number;
  hash: string;
  node_count: number;
  created: boolean;
}

export interface RunCounts {
  running: number;
  succeeded: number;
  failed: number;
  cancelled: number;
}

export function emptyRunCounts(): RunCounts {
  return { running: 0, succeeded: 0, failed: 0, cancelled: 0 };
}

export interface LastRun {
  id: string;
  status: RunStatus;
  created_at: string;
}

export interface WorkflowSummary {
  name: string;
  description: string | null;
  latest_version: number;
  node_count: number;
  created_at: string;
  updated_at: string;
  run_counts: RunCounts;
  last_run: LastRun | null;
}

export interface WorkflowVersionSummary {
  version: number;
  hash: string;
  node_count: number;
  created_at: string;
}

export interface WorkflowDetail {
  name: string;
  description: string | null;
  latest_version: number;
  versions: WorkflowVersionSummary[];
  yaml: string;
  definition: WorkflowDefinition;
}

export interface WorkflowVersionDetail {
  name: string;
  version: number;
  hash: string;
  node_count: number;
  created_at: string;
  yaml: string;
  definition: WorkflowDefinition;
}

/** Read queries for the engine. Mirrors `src/engine/read.rs`. */

import type { Database } from 'bun:sqlite';

import { definitionFromJson, expandDefinition, findNode, loopContext, type WorkflowDefinition } from '../model/definition.ts';
import type { FieldSpec } from '../model/field.ts';
import {
  parseNodeStatus,
  parseRunStatus,
  type NodeStatus,
  type RunDetail,
  type RunEvent,
  type RunNode,
  type RunProgress,
  type RunStatus,
  type RunSummary,
} from '../model/run.ts';
import {
  replySpecFor,
  type Decision,
  type TaskCompletion,
  type TaskDetail,
  type TaskSummary,
  type UpstreamNode,
} from '../model/task.ts';
import type {
  LastRun,
  RunCounts,
  WorkflowDetail,
  WorkflowSummary,
  WorkflowVersionDetail,
  WorkflowVersionSummary,
} from '../model/workflow.ts';
import { AppError } from '../errors.ts';
import { formatMs, formatMsOpt, parseOptionalJson } from '../util.ts';

export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 500;

export interface RunFilter {
  workflow?: string;
  status?: RunStatus;
  limit?: number;
  offset?: number;
}

export interface TaskFilter {
  workflow?: string;
  run_id?: string;
  limit?: number;
  offset?: number;
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || limit === 0) return DEFAULT_LIST_LIMIT;
  return Math.min(limit, MAX_LIST_LIMIT);
}

function u32(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw AppError.internal(`stored ${label} does not fit u32: ${value}`);
  }
  return value;
}

export function loadRunSummary(db: Database, runId: string): RunSummary {
  const row = db
    .query('SELECT id, workflow_name, workflow_version, description, status, created_at, ended_at, error FROM runs WHERE id = ?')
    .get(runId) as {
    id: string;
    workflow_name: string;
    workflow_version: number;
    description: string | null;
    status: string;
    created_at: number;
    ended_at: number | null;
    error: string | null;
  } | null;
  if (row === null) throw AppError.notFound('run', runId);
  return {
    id: row.id,
    workflow: row.workflow_name,
    workflow_version: u32(row.workflow_version, 'run workflow version'),
    description: row.description,
    status: parseRunStatus(row.status),
    created_at: formatMs(row.created_at),
    ended_at: formatMsOpt(row.ended_at),
    error: row.error,
    progress: loadProgress(db, runId),
  };
}

export function loadProgress(db: Database, runId: string): RunProgress {
  const rows = db
    .query('SELECT status, COUNT(*) AS count FROM run_nodes WHERE run_id = ? GROUP BY status')
    .all(runId) as { status: string; count: number }[];
  const progress: RunProgress = {
    total: 0,
    pending: 0,
    waiting: 0,
    succeeded: 0,
    failed: 0,
    skipped: 0,
    cancelled: 0,
  };
  for (const row of rows) {
    const count = u32(row.count, 'node status count');
    progress.total += count;
    const status = parseNodeStatus(row.status);
    progress[status] = count;
  }
  return progress;
}

export function listRuns(db: Database, filter: RunFilter = {}): RunSummary[] {
  const limit = clampLimit(filter.limit);
  let sql = 'SELECT id, workflow_name, workflow_version, description, status, created_at, ended_at, error FROM runs WHERE 1 = 1';
  const params: unknown[] = [];
  if (filter.workflow !== undefined) {
    sql += ' AND workflow_name = ?';
    params.push(filter.workflow);
  }
  if (filter.status !== undefined) {
    sql += ' AND status = ?';
    params.push(filter.status);
  }
  sql += ' ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?';
  params.push(limit, filter.offset ?? 0);

  const rows = db.query(sql).all(...(params as never[])) as {
    id: string;
    workflow_name: string;
    workflow_version: number;
    description: string | null;
    status: string;
    created_at: number;
    ended_at: number | null;
    error: string | null;
  }[];

  return rows.map((row) => ({
    id: row.id,
    workflow: row.workflow_name,
    workflow_version: u32(row.workflow_version, 'run workflow version'),
    description: row.description,
    status: parseRunStatus(row.status),
    created_at: formatMs(row.created_at),
    ended_at: formatMsOpt(row.ended_at),
    error: row.error,
    progress: loadProgress(db, row.id),
  }));
}

export function getRun(db: Database, runId: string): RunDetail {
  const row = db
    .query(
      `SELECT r.id, r.workflow_name, r.workflow_version, r.description, r.status, r.created_at, r.ended_at,
              r.error, r.input_json, v.definition_json, v.yaml
       FROM runs r JOIN workflow_versions v ON v.id = r.workflow_version_id WHERE r.id = ?`,
    )
    .get(runId) as {
    id: string;
    workflow_name: string;
    workflow_version: number;
    description: string | null;
    status: string;
    created_at: number;
    ended_at: number | null;
    error: string | null;
    input_json: string;
    definition_json: string;
    yaml: string;
  } | null;
  if (row === null) throw AppError.notFound('run', runId);

  const definition = definitionFromJson(row.definition_json);
  const execution = expandDefinition(definition);
  return {
    id: row.id,
    workflow: row.workflow_name,
    workflow_version: u32(row.workflow_version, 'run workflow version'),
    description: row.description,
    status: parseRunStatus(row.status),
    created_at: formatMs(row.created_at),
    ended_at: formatMsOpt(row.ended_at),
    error: row.error,
    progress: loadProgress(db, runId),
    input: JSON.parse(row.input_json) as unknown,
    definition,
    yaml: row.yaml,
    nodes: loadRunNodes(db, runId, execution),
    events: loadRunEvents(db, runId),
  };
}

function loadRunNodes(db: Database, runId: string, definition: WorkflowDefinition): RunNode[] {
  const rows = db
    .query(
      `SELECT node_id, task_id, node_type, title, status, needs_json, join_mode, on_failure,
              instructions, output_fields_json, decision, summary, content, output_json, actor,
              error, ready_at, not_before, completed_at
       FROM run_nodes WHERE run_id = ?`,
    )
    .all(runId) as Record<string, unknown>[];

  const byId = new Map<string, RunNode>();
  for (const row of rows) {
    const nodeId = row.node_id as string;
    byId.set(nodeId, {
      node_id: nodeId,
      task_id: row.task_id as string,
      type: row.node_type as RunNode['type'],
      title: row.title as string,
      status: parseNodeStatus(row.status as string),
      needs: JSON.parse(row.needs_json as string) as string[],
      join: row.join_mode as RunNode['join'],
      on_failure: row.on_failure as RunNode['on_failure'],
      instructions: row.instructions as string,
      output_fields: JSON.parse(row.output_fields_json as string) as Record<string, FieldSpec>,
      decision: row.decision === null ? null : (row.decision as Decision),
      summary: row.summary as string | null,
      content: row.content as string | null,
      output: parseOptionalJson(row.output_json as string | null),
      actor: row.actor as string | null,
      error: row.error as string | null,
      waiting_since: formatMsOpt(row.ready_at as number | null),
      not_before: formatMsOpt(row.not_before as number | null),
      completed_at: formatMsOpt(row.completed_at as number | null),
    });
  }

  const nodes: RunNode[] = [];
  for (const node of definition.nodes) {
    const stored = byId.get(node.id);
    if (stored === undefined) {
      throw AppError.internal(`run \`${runId}\` is missing run_nodes row for \`${node.id}\``);
    }
    nodes.push(stored);
    byId.delete(node.id);
  }
  if (byId.size > 0) {
    throw AppError.internal(`run \`${runId}\` has run_nodes rows absent from the pinned definition`);
  }
  return nodes;
}

function loadRunEvents(db: Database, runId: string): RunEvent[] {
  const rows = db
    .query('SELECT id, node_id, task_id, kind, payload_json, created_at FROM run_events WHERE run_id = ? ORDER BY id ASC')
    .all(runId) as {
    id: number;
    node_id: string | null;
    task_id: string | null;
    kind: string;
    payload_json: string;
    created_at: number;
  }[];
  return rows.map((row) => ({
    id: row.id,
    node_id: row.node_id,
    task_id: row.task_id,
    kind: row.kind,
    payload: JSON.parse(row.payload_json) as unknown,
    created_at: formatMs(row.created_at),
  }));
}

export function listWorkflows(db: Database, limit = 0, offset = 0): WorkflowSummary[] {
  const rows = db
    .query('SELECT name, created_at, updated_at FROM workflows ORDER BY updated_at DESC, name ASC LIMIT ? OFFSET ?')
    .all(clampLimit(limit), offset) as { name: string; created_at: number; updated_at: number }[];
  return rows.map((row) => workflowSummary(db, row.name, row.created_at, row.updated_at));
}

function workflowSummary(db: Database, name: string, createdAt: number, updatedAt: number): WorkflowSummary {
  const latest = db
    .query('SELECT version, node_count, definition_json FROM workflow_versions WHERE workflow_name = ? ORDER BY version DESC LIMIT 1')
    .get(name) as { version: number; node_count: number; definition_json: string } | null;
  if (latest === null) throw AppError.internal(`workflow \`${name}\` has no versions`);
  const definition = definitionFromJson(latest.definition_json);

  const countRows = db
    .query('SELECT status, COUNT(*) AS count FROM runs WHERE workflow_name = ? GROUP BY status')
    .all(name) as { status: string; count: number }[];
  const runCounts: RunCounts = { running: 0, succeeded: 0, failed: 0, cancelled: 0 };
  for (const row of countRows) {
    runCounts[parseRunStatus(row.status)] = u32(row.count, 'run status count');
  }

  const lastRow = db
    .query('SELECT id, status, created_at FROM runs WHERE workflow_name = ? ORDER BY created_at DESC, id DESC LIMIT 1')
    .get(name) as { id: string; status: string; created_at: number } | null;
  const lastRun: LastRun | null = lastRow === null
    ? null
    : { id: lastRow.id, status: parseRunStatus(lastRow.status), created_at: formatMs(lastRow.created_at) };

  return {
    name,
    description: definition.description ?? null,
    latest_version: u32(latest.version, 'workflow version'),
    node_count: u32(latest.node_count, 'workflow node count'),
    created_at: formatMs(createdAt),
    updated_at: formatMs(updatedAt),
    run_counts: runCounts,
    last_run: lastRun,
  };
}

export function getWorkflow(db: Database, name: string): WorkflowDetail {
  const workflow = db.query('SELECT created_at FROM workflows WHERE name = ?').get(name) as { created_at: number } | null;
  if (workflow === null) throw AppError.notFound('workflow', name);
  const latest = db
    .query('SELECT version, node_count, definition_json, yaml FROM workflow_versions WHERE workflow_name = ? ORDER BY version DESC LIMIT 1')
    .get(name) as { version: number; node_count: number; definition_json: string; yaml: string } | null;
  if (latest === null) throw AppError.internal(`workflow \`${name}\` has no versions`);

  const versionRows = db
    .query('SELECT version, content_hash, node_count, created_at FROM workflow_versions WHERE workflow_name = ? ORDER BY version DESC')
    .all(name) as { version: number; content_hash: string; node_count: number; created_at: number }[];
  const versions: WorkflowVersionSummary[] = versionRows.map((row) => ({
    version: u32(row.version, 'workflow version'),
    hash: row.content_hash,
    node_count: u32(row.node_count, 'workflow node count'),
    created_at: formatMs(row.created_at),
  }));

  const definition = definitionFromJson(latest.definition_json);
  return {
    name,
    description: definition.description ?? null,
    latest_version: u32(latest.version, 'workflow version'),
    versions,
    yaml: latest.yaml,
    definition,
  };
}

export function getWorkflowVersion(db: Database, name: string, version: number): WorkflowVersionDetail {
  const row = db
    .query('SELECT content_hash, node_count, definition_json, yaml, created_at FROM workflow_versions WHERE workflow_name = ? AND version = ?')
    .get(name, version) as {
    content_hash: string;
    node_count: number;
    definition_json: string;
    yaml: string;
    created_at: number;
  } | null;
  if (row === null) throw AppError.notFound('workflow version', `${name}@${version}`);
  return {
    name,
    version,
    hash: row.content_hash,
    node_count: u32(row.node_count, 'workflow node count'),
    created_at: formatMs(row.created_at),
    yaml: row.yaml,
    definition: definitionFromJson(row.definition_json),
  };
}

export function listTasks(db: Database, filter: TaskFilter = {}): TaskSummary[] {
  const limit = clampLimit(filter.limit);
  let sql = `SELECT n.task_id, n.run_id, r.workflow_name, r.workflow_version, n.node_id, n.title,
                    n.instructions, COALESCE(n.ready_at, n.created_at) AS waiting_since
             FROM run_nodes n JOIN runs r ON r.id = n.run_id
             WHERE r.status = 'running' AND n.node_type = 'agent' AND n.status = 'waiting'`;
  const params: unknown[] = [];
  if (filter.workflow !== undefined) {
    sql += ' AND r.workflow_name = ?';
    params.push(filter.workflow);
  }
  if (filter.run_id !== undefined) {
    sql += ' AND n.run_id = ?';
    params.push(filter.run_id);
  }
  sql += ' ORDER BY waiting_since ASC, n.task_id ASC LIMIT ? OFFSET ?';
  params.push(limit, filter.offset ?? 0);

  const rows = db.query(sql).all(...(params as never[])) as {
    task_id: string;
    run_id: string;
    workflow_name: string;
    workflow_version: number;
    node_id: string;
    title: string;
    instructions: string;
    waiting_since: number;
  }[];
  return rows.map((row) => ({
    task_id: row.task_id,
    run_id: row.run_id,
    workflow: row.workflow_name,
    workflow_version: u32(row.workflow_version, 'workflow version'),
    node_id: row.node_id,
    title: row.title,
    waiting_since: formatMs(row.waiting_since),
    instructions_preview: instructionsPreview(row.instructions),
  }));
}

export function getTask(db: Database, taskId: string): TaskDetail {
  const row = db
    .query(
      `SELECT n.task_id, n.run_id, n.node_id, n.node_type, n.title, n.status, n.instructions,
              n.ready_at, n.decision, n.summary, n.content, n.output_json, n.actor, n.completed_at,
              n.output_fields_json, r.workflow_name, r.workflow_version, r.status AS run_status,
              r.input_json, r.description AS run_description, r.created_at AS run_created_at,
              r.workflow_version_id
       FROM run_nodes n JOIN runs r ON r.id = n.run_id WHERE n.task_id = ?`,
    )
    .get(taskId) as Record<string, unknown> | null;
  if (row === null) throw AppError.notFound('task', taskId);

  const runId = row.run_id as string;
  const nodeId = row.node_id as string;
  const status = parseNodeStatus(row.status as string);
  const runStatus = parseRunStatus(row.run_status as string);
  const outputFields = JSON.parse(row.output_fields_json as string) as Record<string, FieldSpec>;
  const decision = row.decision === null || row.decision === undefined
    ? null
    : (row.decision as Decision);
  const output = parseOptionalJson(row.output_json as string | null);
  const input = JSON.parse(row.input_json as string) as unknown;

  const versionRow = db
    .query('SELECT definition_json FROM workflow_versions WHERE id = ?')
    .get(row.workflow_version_id as number) as { definition_json: string } | null;
  if (versionRow === null) {
    throw AppError.internal(`task \`${taskId}\` references missing workflow version ${String(row.workflow_version_id)}`);
  }
  const definition = definitionFromJson(versionRow.definition_json);
  const execution = expandDefinition(definition);
  const executionNode = findNode(execution, nodeId);
  if (executionNode === undefined) {
    throw AppError.internal(`task \`${taskId}\` node \`${nodeId}\` is absent from the pinned definition`);
  }

  const ancestors = transitiveAncestors(execution, nodeId);
  const nodeRows = db
    .query('SELECT node_id, node_type, status, decision, summary, content, output_json FROM run_nodes WHERE run_id = ?')
    .all(runId) as {
    node_id: string;
    node_type: string;
    status: string;
    decision: string | null;
    summary: string | null;
    content: string | null;
    output_json: string | null;
  }[];
  const upstream: Record<string, UpstreamNode> = {};
  for (const ancestor of nodeRows) {
    if (!ancestors.has(ancestor.node_id)) continue;
    upstream[ancestor.node_id] = {
      node_id: ancestor.node_id,
      type: ancestor.node_type as UpstreamNode['type'],
      status: parseNodeStatus(ancestor.status),
      decision: ancestor.decision === null ? null : (ancestor.decision as Decision),
      summary: ancestor.summary,
      content: ancestor.content,
      output: parseOptionalJson(ancestor.output_json),
    };
  }

  const completion: TaskCompletion | null = nodeStatusIsTerminal(status)
    ? {
      decision,
      summary: row.summary as string | null,
      content: row.content as string | null,
      output,
      actor: row.actor as string | null,
      completed_at: formatMsOpt(row.completed_at as number | null),
    }
    : null;

  return {
    task_id: row.task_id as string,
    run_id: runId,
    workflow: row.workflow_name as string,
    workflow_version: u32(row.workflow_version as number, 'workflow version'),
    node_id: nodeId,
    node_type: row.node_type as TaskDetail['node_type'],
    title: row.title as string,
    status,
    instructions: row.instructions as string,
    waiting_since: formatMsOpt(row.ready_at as number | null),
    run: {
      status: runStatus,
      input,
      created_at: formatMs(row.run_created_at as number),
      description: row.run_description as string | null,
    },
    upstream,
    reply_spec: replySpecFor(outputFields),
    completion,
    loop: loopContext(definition, nodeId),
    mode: executionNode.type === 'agent' ? (executionNode.mode ?? 'single') : null,
  };
}

function transitiveAncestors(definition: WorkflowDefinition, nodeId: string): Set<string> {
  const ancestors = new Set<string>();
  const node = findNode(definition, nodeId);
  if (node === undefined) return ancestors;
  const stack = [...node.needs];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (ancestors.has(id)) continue;
    ancestors.add(id);
    const parent = findNode(definition, id);
    if (parent !== undefined) stack.push(...parent.needs);
  }
  return ancestors;
}

function instructionsPreview(instructions: string): string {
  const chars = [...instructions];
  if (chars.length <= 200) return instructions;
  return `${chars.slice(0, 200).join('')}…`;
}

function nodeStatusIsTerminal(status: NodeStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'skipped' || status === 'cancelled';
}

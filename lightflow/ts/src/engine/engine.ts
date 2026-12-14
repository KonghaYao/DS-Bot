/**
 * Write side of the engine: workflow versions, runs, DAG advancement, and task
 * completion. Synchronous over bun:sqlite; the HTTP/CLI layers wrap calls.
 */

import type { Database } from 'bun:sqlite';

import {
  contentHash,
  definitionFromJson,
  definitionToJson,
  expandDefinition,
  expandedNodeCount,
  MAX_DESCRIPTION_LEN,
  parseDefinition,
  parseDurationMs,
  type FailurePolicy,
  type JoinMode,
  type NodeType,
} from '../model/definition.ts';
import { jsonEquals, validateValueSet, type FieldSpec } from '../model/field.ts';
import {
  nodeStatusIsTerminal,
  parseNodeStatus,
  parseRunStatus,
  type NodeStatus,
  type RunStatus,
  type RunSummary,
  type StartRunRequest,
} from '../model/run.ts';
import {
  ACTOR_MAX_LEN,
  CONTENT_MAX_LEN,
  SUMMARY_MAX_LEN,
  type CompleteTaskRequest,
  type CompleteTaskResult,
  type Decision,
} from '../model/task.ts';
import type { DefineResult } from '../model/workflow.ts';
import { AppError, type ValidationDetail } from '../errors.ts';
import { nowMs, parseOptionalJson, toJsonString, uuidv7 } from '../util.ts';
import { planAdvance, type AdvanceNode, type Transition } from './advance.ts';
import { loadRunSummary } from './read.ts';

function normalizeRunDescription(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string') {
    throw AppError.validation([{ path: 'description', message: 'description must be a string' }]);
  }
  const trimmed = value.trim();
  if ([...trimmed].length > MAX_DESCRIPTION_LEN) {
    throw AppError.validation([
      { path: 'description', message: `description must be at most ${MAX_DESCRIPTION_LEN} characters` },
    ]);
  }
  return trimmed === '' ? null : trimmed;
}

export interface AdvanceOutcome {
  transitions: number;
  run_status: RunStatus | null;
}

interface RunRow {
  id: string;
  workflow_name: string;
  workflow_version: number;
  workflow_version_id: number;
  status: string;
  created_at: number;
  ended_at: number | null;
  error: string | null;
}

export class Engine {
  constructor(readonly db: Database) {}

  /** Define an immutable workflow version; unchanged YAML reuses the latest. */
  defineWorkflow(yaml: string): DefineResult {
    const definition = parseDefinition(yaml);
    const hash = contentHash(definition);
    const definitionJson = definitionToJson(definition);
    const nodeCount = expandedNodeCount(definition);
    const name = definition.name;

    const tx = this.db.transaction(() => {
      const latest = this.db
        .query('SELECT version, content_hash FROM workflow_versions WHERE workflow_name = ? ORDER BY version DESC LIMIT 1')
        .get(name) as { version: number; content_hash: string } | null;

      if (latest !== null) {
        if (latest.content_hash === hash) {
          return {
            name,
            version: latest.version,
            hash,
            node_count: nodeCount,
            created: false,
          } satisfies DefineResult;
        }
      }

      const version = latest === null ? 1 : latest.version + 1;
      if (!Number.isSafeInteger(version)) throw AppError.internal('workflow version overflow');
      const now = nowMs();

      this.db
        .query('INSERT INTO workflows (name, created_at, updated_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET updated_at = excluded.updated_at')
        .run(name, now, now);
      this.db
        .query('INSERT INTO workflow_versions (workflow_name, version, content_hash, yaml, definition_json, node_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(name, version, hash, yaml, definitionJson, nodeCount, now);

      return { name, version, hash, node_count: nodeCount, created: true } satisfies DefineResult;
    });

    return tx();
  }

  /** Start a run against a pinned version (latest when omitted). */
  startRun(workflow: string, request: StartRunRequest): RunSummary {
    const description = normalizeRunDescription(request.description);
    const runId = this.db.transaction(() => {
      const versionRow = request.version === undefined
        ? (this.db
          .query('SELECT id, version, definition_json FROM workflow_versions WHERE workflow_name = ? ORDER BY version DESC LIMIT 1')
          .get(workflow) as { id: number; version: number; definition_json: string } | null)
        : (this.db
          .query('SELECT id, version, definition_json FROM workflow_versions WHERE workflow_name = ? AND version = ?')
          .get(workflow, request.version) as { id: number; version: number; definition_json: string } | null);

      if (versionRow === null) {
        if (request.version === undefined) throw AppError.notFound('workflow', workflow);
        throw AppError.notFound('workflow version', `${workflow}@${request.version}`);
      }

      const definition = definitionFromJson(versionRow.definition_json);
      const execution = expandDefinition(definition);
      const inputFields = definition.input?.fields ?? {};
      const inputErrors = validateValueSet(inputFields, request.input, 'input');
      if (inputErrors.length > 0) throw AppError.validation(inputErrors);

      const id = uuidv7();
      const now = nowMs();
      this.db
        .query('INSERT INTO runs (id, workflow_name, workflow_version_id, workflow_version, description, input_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, workflow, versionRow.id, versionRow.version, description, toJsonString(request.input), 'running', now);

      for (const node of execution.nodes) {
        const outputFields = node.output?.fields ?? {};
        this.db
          .query('INSERT INTO run_nodes (run_id, node_id, task_id, node_type, title, instructions, needs_json, join_mode, on_failure, output_fields_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(
            id,
            node.id,
            uuidv7(),
            node.type,
            node.title,
            node.instructions ?? '',
            toJsonString(node.needs),
            node.join ?? definition.policy.join,
            node.on_failure ?? definition.policy.on_failure,
            toJsonString(outputFields),
            'pending',
            now,
          );
      }

      this.insertEvent(id, null, null, 'run_started', {
        workflow,
        version: versionRow.version,
        node_count: execution.nodes.length,
        ...(description === null ? {} : { description }),
      }, now);
      this.advanceRunTx(id, now);
      return id;
    })();

    return loadRunSummary(this.db, runId);
  }

  /** Complete a waiting agent task. First write wins; identical retries are idempotent. */
  completeTask(taskId: string, request: CompleteTaskRequest): CompleteTaskResult {
    return this.db.transaction(() => this.completeTaskTx(taskId, request))();
  }

  private completeTaskTx(taskId: string, request: CompleteTaskRequest): CompleteTaskResult {
    const row = this.db
      .query(
        `SELECT n.run_id, n.node_id, n.node_type, n.status, n.decision, n.summary, n.content,
                n.output_json, n.actor, n.output_fields_json, n.on_failure, r.status AS run_status
         FROM run_nodes n JOIN runs r ON r.id = n.run_id WHERE n.task_id = ?`,
      )
      .get(taskId) as {
      run_id: string;
      node_id: string;
      node_type: string;
      status: string;
      decision: string | null;
      summary: string | null;
      content: string | null;
      output_json: string | null;
      actor: string | null;
      output_fields_json: string;
      on_failure: string;
      run_status: string;
    } | null;
    if (row === null) throw AppError.notFound('task', taskId);

    const runId = row.run_id;
    const nodeId = row.node_id;
    const nodeStatus = parseNodeStatus(row.status);
    const runStatus = parseRunStatus(row.run_status);
    const nodeType = row.node_type as NodeType;
    const onFailure = row.on_failure as FailurePolicy;
    const outputFields = JSON.parse(row.output_fields_json) as Record<string, FieldSpec>;

    const summary = request.summary.trim();
    const errors: ValidationDetail[] = [];
    if (summary === '') {
      errors.push({ path: 'summary', message: 'summary must not be empty' });
    } else if (charLength(summary) > SUMMARY_MAX_LEN) {
      errors.push({ path: 'summary', message: `summary must be at most ${SUMMARY_MAX_LEN} characters` });
    }
    if (request.actor !== undefined && charLength(request.actor) > ACTOR_MAX_LEN) {
      errors.push({ path: 'actor', message: `actor must be at most ${ACTOR_MAX_LEN} characters` });
    }
    const content = normalizeContent(request.content);
    if (content !== null && charLength(content) > CONTENT_MAX_LEN) {
      errors.push({ path: 'content', message: `content must be at most ${CONTENT_MAX_LEN} characters` });
    }
    const output = request.output ?? {};
    errors.push(...validateValueSet(outputFields, output, 'output'));
    if (errors.length > 0) throw AppError.validation(errors);

    if (nodeType !== 'agent') {
      throw AppError.conflict('task_not_assignable', `node \`${nodeId}\` is not an agent task`);
    }

    const now = nowMs();
    if (nodeStatus !== 'waiting' || runStatus !== 'running') {
      const idempotent = completionMatches(
        row.decision,
        row.summary,
        row.content,
        row.output_json,
        nodeStatus,
        request,
        summary,
        content,
      );
      if (idempotent) {
        return {
          task_id: taskId,
          run_id: runId,
          node_id: nodeId,
          node_status: nodeStatus,
          run_status: runStatus,
          idempotent: true,
        };
      }
      throw AppError.conflict('task_not_waiting', `task \`${taskId}\` is not waiting for completion`);
    }

    const completedStatus: NodeStatus = request.decision === 'approve' ? 'succeeded' : 'failed';
    const errorText = request.decision === 'reject' ? summary : null;
    const outputJson = toJsonString(output);

    const update = this.db
      .query(
        `UPDATE run_nodes SET status = ?, decision = ?, summary = ?, content = ?, output_json = ?,
                actor = ?, error = ?, completed_at = ?
         WHERE task_id = ? AND status = 'waiting'`,
      )
      .run(
        completedStatus,
        request.decision,
        summary,
        content,
        outputJson,
        request.actor ?? null,
        errorText,
        now,
        taskId,
      );
    if (update.changes !== 1) {
      throw AppError.conflict('task_not_waiting', `task \`${taskId}\` is not waiting for completion`);
    }

    this.insertEvent(runId, nodeId, taskId, 'agent_completed', {
      decision: request.decision,
      summary,
      output,
      actor: request.actor ?? null,
    }, now);

    this.insertEvent(runId, nodeId, taskId, request.decision === 'approve' ? 'node_succeeded' : 'node_failed',
      request.decision === 'approve'
        ? { at: now, decision: 'approve' }
        : { at: now, decision: 'reject', error: summary },
      now);

    let finalRunStatus: RunStatus;
    if (request.decision === 'reject' && onFailure === 'fail_run') {
      this.cancelActiveNodes(runId, now, 'run_failed');
      this.finalizeRun(runId, 'failed', summary, now);
      finalRunStatus = 'failed';
    } else {
      this.advanceRunTx(runId, now);
      const statusRow = this.db.query('SELECT status FROM runs WHERE id = ?').get(runId) as { status: string } | null;
      if (statusRow === null) throw AppError.internal(`run \`${runId}\` disappeared`);
      finalRunStatus = parseRunStatus(statusRow.status);
    }

    return {
      task_id: taskId,
      run_id: runId,
      node_id: nodeId,
      node_status: completedStatus,
      run_status: finalRunStatus,
      idempotent: false,
    };
  }

  /** Cancel a running run; pending/waiting nodes become cancelled. */
  cancelRun(runId: string): RunSummary {
    this.db.transaction(() => {
      const row = this.db.query('SELECT status FROM runs WHERE id = ?').get(runId) as { status: string } | null;
      if (row === null) throw AppError.notFound('run', runId);
      const status = parseRunStatus(row.status);
      if (status !== 'running') {
        throw AppError.conflict('run_not_running', `run \`${runId}\` is not running (status \`${status}\`)`);
      }
      const now = nowMs();
      this.cancelActiveNodes(runId, now, 'run_cancelled');
      this.finalizeRun(runId, 'cancelled', null, now);
    })();
    return loadRunSummary(this.db, runId);
  }

  advanceRun(runId: string): AdvanceOutcome {
    return this.db.transaction(() => this.advanceRunTx(runId, nowMs()))();
  }

  /** Scheduler tick: advance every running run once. */
  tick(): number {
    const rows = this.db
      .query("SELECT id FROM runs WHERE status = 'running' ORDER BY created_at ASC, id ASC")
      .all() as { id: string }[];
    let advanced = 0;
    for (const { id } of rows) {
      try {
        const outcome = this.db.transaction(() => this.advanceRunTx(id, nowMs()))();
        if (outcome.transitions > 0 || outcome.run_status !== null) advanced += 1;
      } catch (error) {
        console.error(`[lightflow] failed to advance run ${id}: ${(error as Error).message}`);
      }
    }
    return advanced;
  }

  /** Advance one run to its fixed point inside the caller's transaction. */
  private advanceRunTx(runId: string, now: number): AdvanceOutcome {
    const runRow = this.db
      .query('SELECT status, workflow_version_id FROM runs WHERE id = ?')
      .get(runId) as { status: string; workflow_version_id: number } | null;
    if (runRow === null) throw AppError.notFound('run', runId);
    const runStatus = parseRunStatus(runRow.status);
    if (runStatus !== 'running') return { transitions: 0, run_status: runStatus };

    const versionRow = this.db
      .query('SELECT definition_json FROM workflow_versions WHERE id = ?')
      .get(runRow.workflow_version_id) as { definition_json: string } | null;
    if (versionRow === null) {
      throw AppError.internal(`run \`${runId}\` references missing workflow version ${runRow.workflow_version_id}`);
    }
    const definition = expandDefinition(definitionFromJson(versionRow.definition_json));

    const nodeRows = this.db
      .query(
        'SELECT node_id, task_id, node_type, status, needs_json, join_mode, not_before, error FROM run_nodes WHERE run_id = ?',
      )
      .all(runId) as {
      node_id: string;
      task_id: string;
      node_type: string;
      status: string;
      needs_json: string;
      join_mode: string;
      not_before: number | null;
      error: string | null;
    }[];

    const stored = new Map<string, (typeof nodeRows)[number]>();
    for (const row of nodeRows) stored.set(row.node_id, row);

    const nodes: AdvanceNode[] = [];
    const taskIds = new Map<string, string>();
    for (const definitionNode of definition.nodes) {
      const storedNode = stored.get(definitionNode.id);
      if (storedNode === undefined) {
        throw AppError.internal(`run \`${runId}\` is missing run_nodes row for \`${definitionNode.id}\``);
      }
      const delayMs = definitionNode.type === 'delay'
        ? parseDurationMs(definitionNode.duration ?? '')
        : 0;
      taskIds.set(definitionNode.id, storedNode.task_id);
      nodes.push({
        id: definitionNode.id,
        node_type: storedNode.node_type as NodeType,
        needs: JSON.parse(storedNode.needs_json) as string[],
        join: storedNode.join_mode as JoinMode,
        status: parseNodeStatus(storedNode.status),
        not_before: storedNode.not_before,
        delay_ms: delayMs,
        error: storedNode.error,
      });
    }
    if (stored.size !== definition.nodes.length) {
      throw AppError.internal(`run \`${runId}\` has run_nodes rows absent from the pinned definition`);
    }

    const plan = planAdvance(nodes, now);
    for (const transition of plan.transitions) {
      this.applyTransition(runId, transition, taskIds, now);
    }
    if (plan.run_status !== null) {
      this.finalizeRun(runId, plan.run_status, plan.run_error, now);
    }
    return { transitions: plan.transitions.length, run_status: plan.run_status };
  }

  private applyTransition(runId: string, transition: Transition, taskIds: Map<string, string>, now: number): void {
    if (transition.kind === 'waiting') {
      const result = this.db
        .query("UPDATE run_nodes SET status = 'waiting', ready_at = ?, not_before = ? WHERE run_id = ? AND node_id = ? AND status = 'pending'")
        .run(transition.ready_at, transition.not_before, runId, transition.node_id);
      ensureApplied(result.changes, runId, transition.node_id);
      this.insertEvent(runId, transition.node_id, taskIds.get(transition.node_id) ?? null, 'node_waiting',
        { ready_at: transition.ready_at, not_before: transition.not_before }, now);
      return;
    }
    if (transition.kind === 'succeeded') {
      const result = this.db
        .query("UPDATE run_nodes SET status = 'succeeded', ready_at = COALESCE(ready_at, ?), completed_at = ? WHERE run_id = ? AND node_id = ? AND status IN ('pending', 'waiting')")
        .run(now, now, runId, transition.node_id);
      ensureApplied(result.changes, runId, transition.node_id);
      this.insertEvent(runId, transition.node_id, taskIds.get(transition.node_id) ?? null, 'node_succeeded',
        { at: now }, now);
      return;
    }
    const result = this.db
      .query("UPDATE run_nodes SET status = 'skipped', completed_at = ? WHERE run_id = ? AND node_id = ? AND status = 'pending'")
      .run(now, runId, transition.node_id);
    ensureApplied(result.changes, runId, transition.node_id);
    this.insertEvent(runId, transition.node_id, taskIds.get(transition.node_id) ?? null, 'node_skipped',
      { reason: transition.reason, at: now }, now);
  }

  private cancelActiveNodes(runId: string, now: number, reason: string): void {
    const rows = this.db
      .query("SELECT node_id, task_id FROM run_nodes WHERE run_id = ? AND status IN ('pending', 'waiting') ORDER BY node_id ASC")
      .all(runId) as { node_id: string; task_id: string }[];
    for (const row of rows) {
      this.db
        .query("UPDATE run_nodes SET status = 'cancelled', completed_at = ? WHERE run_id = ? AND node_id = ? AND status IN ('pending', 'waiting')")
        .run(now, runId, row.node_id);
      this.insertEvent(runId, row.node_id, row.task_id, 'node_cancelled', { reason, at: now }, now);
    }
  }

  private finalizeRun(runId: string, status: RunStatus, error: string | null, now: number): void {
    const result = this.db
      .query("UPDATE runs SET status = ?, error = ?, ended_at = ? WHERE id = ? AND status = 'running'")
      .run(status, error, now, runId);
    if (result.changes !== 1) {
      throw AppError.internal(`run \`${runId}\` was not running while finalizing as \`${status}\``);
    }
    const kind = status === 'succeeded' ? 'run_succeeded' : status === 'failed' ? 'run_failed' : 'run_cancelled';
    const payload = status === 'failed' ? { at: now, error } : { at: now };
    this.insertEvent(runId, null, null, kind, payload, now);
  }

  private insertEvent(
    runId: string,
    nodeId: string | null,
    taskId: string | null,
    kind: string,
    payload: unknown,
    now: number,
  ): void {
    this.db
      .query('INSERT INTO run_events (run_id, node_id, task_id, kind, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(runId, nodeId, taskId, kind, toJsonString(payload), now);
  }
}

function ensureApplied(changes: number, runId: string, nodeId: string): void {
  if (changes === 1) return;
  throw AppError.internal(`advance transition for run \`${runId}\` node \`${nodeId}\` matched ${changes} rows`);
}

function normalizeContent(content: string | undefined): string | null {
  if (content === undefined) return null;
  const trimmed = content.trim();
  return trimmed === '' ? null : trimmed;
}

function completionMatches(
  storedDecision: string | null,
  storedSummary: string | null,
  storedContent: string | null,
  storedOutput: string | null,
  nodeStatus: NodeStatus,
  request: CompleteTaskRequest,
  normalizedSummary: string,
  normalizedContent: string | null,
): boolean {
  const expectedStatus: NodeStatus = request.decision === 'approve' ? 'succeeded' : 'failed';
  if (nodeStatus !== expectedStatus) return false;
  if (storedDecision !== request.decision) return false;
  if (storedSummary !== normalizedSummary) return false;
  if ((storedContent ?? null) !== normalizedContent) return false;

  let storedValue: unknown = {};
  if (storedOutput !== null) {
    try {
      storedValue = JSON.parse(storedOutput) as unknown;
    } catch {
      return false;
    }
  }
  return jsonEquals(storedValue, request.output ?? {});
}

function charLength(value: string): number {
  return [...value].length;
}

export function nodeIsTerminal(status: NodeStatus): boolean {
  return nodeStatusIsTerminal(status);
}

export type { Decision };
export { parseOptionalJson };

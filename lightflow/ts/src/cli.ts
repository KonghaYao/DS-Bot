/** CLI parsing and command dispatch. Mirrors the Rust CLI surface. */

import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';

import { ensureDaemon, Client } from './client.ts';
import { resolveConfig, readRuntime, runtimePath, type Config } from './config.ts';
import { serve } from './daemon.ts';
import { AppError, isAppError, type ValidationDetail } from './errors.ts';
import type { RunDetail, RunSummary } from './model/run.ts';
import type { CompleteTaskRequest } from './model/task.ts';
import type { WorkflowDetail } from './model/workflow.ts';
import { VERSION } from './version.ts';

interface GlobalOptions {
  json: boolean;
  noStart: boolean;
  dataDir?: string;
  port?: number;
}

export async function runCli(argv: string[]): Promise<number> {
  if (argv.includes('--version') || argv.includes('-V')) {
    console.log(`lightflow ${VERSION}`);
    return 0;
  }
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    printHelp();
    return 0;
  }

  const { globals, rest } = parseGlobals(argv);
  try {
    return await dispatch(globals, rest);
  } catch (error) {
    reportError(error, globals.json);
    return 1;
  }
}

function parseGlobals(argv: string[]): { globals: GlobalOptions; rest: string[] } {
  const globals: GlobalOptions = { json: false, noStart: false };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--json') globals.json = true;
    else if (arg === '--no-start') globals.noStart = true;
    else if (arg === '--data-dir') {
      const value = argv[i + 1];
      if (value === undefined) throw new AppError('internal_error', 'usage: --data-dir requires a path');
      globals.dataDir = value;
      i += 1;
    } else if (arg.startsWith('--data-dir=')) globals.dataDir = arg.slice('--data-dir='.length);
    else if (arg === '--port') {
      const value = argv[i + 1];
      if (value === undefined) throw new AppError('internal_error', 'usage: --port requires an integer');
      globals.port = parsePort(value);
      i += 1;
    } else if (arg.startsWith('--port=')) globals.port = parsePort(arg.slice('--port='.length));
    else rest.push(arg);
  }
  return { globals, rest };
}

function parsePort(raw: string): number {
  if (!/^\d+$/.test(raw)) throw new AppError('internal_error', `usage: invalid port \`${raw}\``);
  const port = Number(raw);
  if (port > 65_535) throw new AppError('internal_error', `usage: invalid port \`${raw}\``);
  return port;
}

async function dispatch(globals: GlobalOptions, args: string[]): Promise<number> {
  const command = args[0];
  if (command === 'serve') {
    const config = resolveConfig(globals.dataDir, globals.port);
    await serve(config);
    return 0;
  }
  if (command === 'status') return statusCommand(globals);
  if (command === 'stop') return stopCommand(globals);
  if (command === 'workflow') return workflowCommand(globals, args.slice(1));
  if (command === 'run') return runCommand(globals, args.slice(1));
  if (command === 'task') return taskCommand(globals, args.slice(1));
  throw new AppError('internal_error', `usage: unknown command \`${command ?? ''}\``);
}

async function ensure(globals: GlobalOptions): Promise<{ client: Client; config: Config }> {
  const { client, config } = await ensureDaemon({
    dataDir: globals.dataDir,
    port: globals.port,
    noStart: globals.noStart,
  });
  return { client, config };
}

async function statusCommand(globals: GlobalOptions): Promise<number> {
  const config = resolveConfig(globals.dataDir, globals.port);
  const runtime = readRuntime(runtimePath(config));
  if (runtime === null) throw new AppError('internal_error', `daemon is not running (no runtime file at ${runtimePath(config)})`);
  const health = await new Client(`http://${runtime.host}:${runtime.port}`).health();
  output(globals, health, [
    ['status', health.status],
    ['version', health.version],
    ['pid', String(health.pid)],
    ['host', health.host],
    ['port', String(health.port)],
    ['data_dir', health.data_dir],
  ]);
  return 0;
}

async function stopCommand(globals: GlobalOptions): Promise<number> {
  const config = resolveConfig(globals.dataDir, globals.port);
  const runtime = readRuntime(runtimePath(config));
  if (runtime === null) throw new AppError('internal_error', `daemon is not running (no runtime file at ${runtimePath(config)})`);
  const client = new Client(`http://${runtime.host}:${runtime.port}`);
  await client.shutdown();
  output(globals, { status: 'stopped', data_dir: config.dataDir }, [['status', 'stopped'], ['data_dir', config.dataDir]]);
  return 0;
}

async function workflowCommand(globals: GlobalOptions, args: string[]): Promise<number> {
  const sub = args[0];
  if (sub === 'define') {
    const file = args[1];
    if (file === undefined) throw new AppError('internal_error', 'usage: workflow define <file|->');
    const yaml = await readSource(file);
    const { client } = await ensure(globals);
    const result = await client.defineWorkflow(yaml);
    output(globals, result, [
      ['name', result.name],
      ['version', String(result.version)],
      ['hash', result.hash],
      ['nodes', String(result.node_count)],
      ['created', String(result.created)],
    ]);
    return 0;
  }
  if (sub === 'list') {
    const { client } = await ensure(globals);
    const workflows = await client.listWorkflows();
    output(globals, workflows, [
      ['name', 'version', 'nodes', 'runs', 'last'],
      ...workflows.map((w) => [w.name, String(w.latest_version), String(w.node_count), String(w.run_counts.succeeded + w.run_counts.running + w.run_counts.failed + w.run_counts.cancelled), w.last_run?.status ?? '-']),
    ]);
    return 0;
  }
  if (sub === 'show') {
    const name = args[1];
    if (name === undefined) throw new AppError('internal_error', 'usage: workflow show <name> [--version N] [--yaml]');
    const version = optionInt(args, '--version');
    const yamlOnly = args.includes('--yaml');
    const { client } = await ensure(globals);
    const detail = version === undefined ? await client.getWorkflow(name) : await client.getWorkflowVersion(name, version);
    if (yamlOnly) {
      console.log(detail.yaml);
      return 0;
    }
    output(globals, detail, [
      ['name', detail.name],
      ['latest_version', 'latest_version' in detail ? String(detail.latest_version) : String(detail.version)],
      ['nodes', String(detail.definition.nodes.length)],
    ]);
    return 0;
  }
  if (sub === 'versions') {
    const name = args[1];
    if (name === undefined) throw new AppError('internal_error', 'usage: workflow versions <name>');
    const { client } = await ensure(globals);
    const detail = await client.getWorkflow(name);
    output(globals, detail.versions, [['version', 'hash', 'nodes', 'created'], ...detail.versions.map((v) => [String(v.version), v.hash, String(v.node_count), v.created_at])]);
    return 0;
  }
  if (sub === 'run') {
    const name = args[1];
    if (name === undefined) {
      throw new AppError('internal_error', 'usage: workflow run <name> [--version N] [--input <file|->] [--description <text>]');
    }
    const version = optionInt(args, '--version');
    const inputSource = optionValue(args, '--input');
    const input = inputSource === undefined ? {} : await readJsonObject(inputSource);
    const description = optionValue(args, '--description');
    const { client } = await ensure(globals);
    const run = await client.startRun(name, {
      input,
      ...(version === undefined ? {} : { version }),
      ...(description === undefined ? {} : { description }),
    });
    output(globals, run, [
      ['id', run.id],
      ['workflow', run.workflow],
      ['status', run.status],
      ['version', String(run.workflow_version)],
      ['description', run.description ?? '-'],
    ]);
    return 0;
  }
  throw new AppError('internal_error', `usage: unknown workflow command \`${sub ?? ''}\``);
}

async function runCommand(globals: GlobalOptions, args: string[]): Promise<number> {
  const sub = args[0];
  if (sub === 'list') {
    const { client } = await ensure(globals);
    const runs = await client.listRuns({
      ...(optionValue(args, '--workflow') === undefined ? {} : { workflow: optionValue(args, '--workflow')! }),
      ...(optionValue(args, '--status') === undefined ? {} : { status: optionValue(args, '--status')! }),
    });
    output(globals, runs, [['id', 'workflow', 'status', 'progress'], ...runs.map((r) => [r.id, r.workflow, r.status, progressText(r)])]);
    return 0;
  }
  if (sub === 'show') {
    const id = args[1];
    if (id === undefined) throw new AppError('internal_error', 'usage: run show <id>');
    const { client } = await ensure(globals);
    const detail = await client.getRun(id);
    output(globals, detail, [
      ['id', detail.id],
      ['workflow', detail.workflow],
      ['status', detail.status],
      ['description', detail.description ?? '-'],
      ['progress', progressText(detail)],
      ['ended_at', detail.ended_at ?? '-'],
    ]);
    return 0;
  }
  if (sub === 'cancel') {
    const id = args[1];
    if (id === undefined) throw new AppError('internal_error', 'usage: run cancel <id>');
    const { client } = await ensure(globals);
    const run = await client.cancelRun(id);
    output(globals, run, [['id', run.id], ['status', run.status]]);
    return 0;
  }
  if (sub === 'watch') {
    const id = args[1];
    if (id === undefined) throw new AppError('internal_error', 'usage: run watch <id>');
    return watchRun(globals, id, args);
  }
  throw new AppError('internal_error', `usage: unknown run command \`${sub ?? ''}\``);
}

async function taskCommand(globals: GlobalOptions, args: string[]): Promise<number> {
  const sub = args[0];
  if (sub === 'list') {
    const { client } = await ensure(globals);
    const tasks = await client.listTasks({
      ...(optionValue(args, '--workflow') === undefined ? {} : { workflow: optionValue(args, '--workflow')! }),
      ...(optionValue(args, '--run') === undefined ? {} : { run_id: optionValue(args, '--run')! }),
    });
    output(globals, tasks, [['task_id', 'node', 'title', 'waiting_since'], ...tasks.map((t) => [t.task_id, t.node_id, t.title, t.waiting_since])]);
    return 0;
  }
  if (sub === 'show') {
    const id = args[1];
    if (id === undefined) throw new AppError('internal_error', 'usage: task show <id>');
    const { client } = await ensure(globals);
    const task = await client.getTask(id);
    output(globals, task, [
      ['task_id', task.task_id],
      ['node_id', task.node_id],
      ['title', task.title],
      ['status', task.status],
    ]);
    return 0;
  }
  if (sub === 'complete') {
    const id = args[1];
    if (id === undefined) throw new AppError('internal_error', 'usage: task complete <id> ...');
    const replySource = optionValue(args, '--reply');
    let request: CompleteTaskRequest;
    if (replySource !== undefined) {
      if (args.includes('--decision') || args.includes('--summary') || args.includes('--output') || args.includes('--content') || args.includes('--actor')) {
        throw new AppError('internal_error', 'usage: --reply conflicts with --decision/--summary/--output/--content/--actor');
      }
      const value = JSON.parse(await readSource(replySource)) as Record<string, unknown>;
      request = normalizeRequest(value);
    } else {
      const decision = optionValue(args, '--decision');
      const summary = optionValue(args, '--summary');
      if (decision !== 'approve' && decision !== 'reject') throw new AppError('internal_error', 'usage: --decision approve|reject is required');
      if (summary === undefined) throw new AppError('internal_error', 'usage: --summary is required');
      const outputSource = optionValue(args, '--output');
      const contentSource = optionValue(args, '--content');
      if (outputSource === '-' && contentSource === '-') {
        throw new AppError('internal_error', '--output - and --content - cannot both read stdin; use --reply - instead');
      }
      const output = outputSource === undefined ? {} : await readJsonObject(outputSource);
      const content = contentSource === undefined ? undefined : await readSource(contentSource);
      const actor = optionValue(args, '--actor');
      request = { decision, summary, output, ...(content === undefined ? {} : { content }), ...(actor === undefined ? {} : { actor }) };
    }
    const { client } = await ensure(globals);
    const result = await client.completeTask(id, request);
    output(globals, result, [
      ['task_id', result.task_id],
      ['node_status', result.node_status],
      ['run_status', result.run_status],
      ['idempotent', String(result.idempotent)],
    ]);
    return 0;
  }
  throw new AppError('internal_error', `usage: unknown task command \`${sub ?? ''}\``);
}

function normalizeRequest(value: Record<string, unknown>): CompleteTaskRequest {
  const decision = value.decision;
  if (decision !== 'approve' && decision !== 'reject') throw new AppError('validation_error', 'decision must be approve or reject');
  if (typeof value.summary !== 'string') throw new AppError('validation_error', 'summary must be a string');
  if (value.content !== undefined && typeof value.content !== 'string') throw new AppError('validation_error', 'content must be a string');
  if (value.actor !== undefined && typeof value.actor !== 'string') throw new AppError('validation_error', 'actor must be a string');
  return {
    decision,
    summary: value.summary,
    output: value.output ?? {},
    ...(value.content === undefined ? {} : { content: value.content }),
    ...(value.actor === undefined ? {} : { actor: value.actor }),
  };
}

async function watchRun(globals: GlobalOptions, id: string, args: string[]): Promise<number> {
  const interval = Math.max(100, optionInt(args, '--interval-ms') ?? 1000);
  const skipInitial = args.includes('--skip-initial-waiting');
  const { client } = await ensure(globals);
  let previous = new Map<string, string>();
  let first = true;
  for (;;) {
    const detail = await client.getRun(id);
    if (first) {
      console.log(JSON.stringify({ type: 'snapshot', run_id: detail.id, workflow: detail.workflow, workflow_version: detail.workflow_version, status: detail.status, progress: detail.progress }));
      for (const node of detail.nodes) {
        console.log(JSON.stringify({ type: 'node', run_id: detail.id, node_id: node.node_id, task_id: node.task_id, node_type: node.type, title: node.title, status: node.status, previous: null, decision: node.decision, summary: node.summary, actor: node.actor, completed_at: node.completed_at }));
        if (!skipInitial && node.type === 'agent' && node.status === 'waiting') {
          console.log(JSON.stringify({ type: 'task_waiting', run_id: detail.id, task_id: node.task_id, node_id: node.node_id, title: node.title, waiting_since: node.waiting_since }));
        }
      }
      previous = new Map(detail.nodes.map((node) => [node.node_id, node.status]));
      first = false;
    } else {
      for (const node of detail.nodes) {
        const prior = previous.get(node.node_id);
        if (prior !== node.status) {
          console.log(JSON.stringify({ type: 'node', run_id: detail.id, node_id: node.node_id, task_id: node.task_id, node_type: node.type, title: node.title, status: node.status, previous: prior ?? null, decision: node.decision, summary: node.summary, actor: node.actor, completed_at: node.completed_at }));
          if (node.type === 'agent' && node.status === 'waiting') {
            console.log(JSON.stringify({ type: 'task_waiting', run_id: detail.id, task_id: node.task_id, node_id: node.node_id, title: node.title, waiting_since: node.waiting_since }));
          }
          previous.set(node.node_id, node.status);
        }
      }
    }
    if (detail.status !== 'running') {
      console.log(JSON.stringify({ type: 'run', run_id: detail.id, status: detail.status, progress: detail.progress, ended_at: detail.ended_at, error: detail.error }));
      return 0;
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

async function readSource(source: string): Promise<string> {
  if (source === '-') return Bun.stdin.text();
  return readFileSync(source, 'utf8');
}

async function readJsonObject(source: string): Promise<Record<string, unknown>> {
  const text = await readSource(source);
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch (error) {
    throw new AppError('validation_error', `invalid JSON: ${(error as Error).message}`);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AppError('validation_error', 'expected a JSON object');
  }
  return value as Record<string, unknown>;
}

function optionValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (value === undefined || value.startsWith('--')) throw new AppError('internal_error', `usage: ${name} requires a value`);
  return value;
}

function optionInt(args: string[], name: string): number | undefined {
  const raw = optionValue(args, name);
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) throw new AppError('internal_error', `usage: ${name} requires an integer`);
  return Number(raw);
}

function output(globals: GlobalOptions, value: unknown, rows: string[][]): void {
  if (globals.json || !process.stdout.isTTY) {
    console.log(JSON.stringify(value));
    return;
  }
  printTable(rows);
}

function printTable(rows: string[][]): void {
  if (rows.length === 0) return;
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => (row[column] ?? '').length)));
  for (const row of rows) {
    console.log(row.map((cell, column) => (cell ?? '').padEnd(widths[column]!)).join('  ').trimEnd());
  }
}

function progressText(run: RunSummary): string {
  const p = run.progress;
  return `total=${p.total} pending=${p.pending} waiting=${p.waiting} succeeded=${p.succeeded} failed=${p.failed} skipped=${p.skipped} cancelled=${p.cancelled}`;
}

function reportError(error: unknown, json: boolean): void {
  if (json) {
    let payload;
    if (isAppError(error)) {
      const details: ValidationDetail[] = error.details;
      payload = { error: { code: error.code, message: error.message, details } };
    } else {
      payload = { error: { code: 'error', message: (error as Error)?.message ?? String(error), details: [] } };
    }
    console.error(JSON.stringify(payload));
    return;
  }
  console.error(`error: ${(error as Error)?.message ?? String(error)}`);
}

function printHelp(): void {
  console.log(`lightflow ${VERSION}

Usage: lightflow [--json] [--no-start] [--data-dir PATH] [--port PORT] <command>

Commands:
  serve
  status
  stop
  workflow list|show <name>|versions <name>|define <file|->|run <name>
  run list|show <id>|cancel <id>|watch <id>
  task list|show <id>|complete <id>

Workflow run options:
  --version N          pin a workflow version (default: latest)
  --input <file|->     input JSON object from a file, or - for stdin
  --description <text> short human-readable description of what this run is for

Global options:
  --json          JSON output
  --no-start      do not auto-start the daemon
  --data-dir PATH data directory (default ~/.lightflow)
  --port PORT     daemon port (default 8787)`);
}

/** Typed HTTP client plus daemon discovery and detached startup. */

import { existsSync, openSync, readFileSync, closeSync, rmSync } from 'node:fs';
import { basename } from 'node:path';

import { AppError, type ValidationDetail } from './errors.ts';
import {
  createDataDir,
  resolveConfig,
  logPath,
  makeRuntimeFile,
  readRuntime,
  runtimeBaseUrl,
  runtimePath,
  type Config,
} from './config.ts';
import type { RuntimeFile } from './config.ts';
import type { RunDetail, RunSummary, StartRunRequest } from './model/run.ts';
import type { CompleteTaskRequest, CompleteTaskResult, TaskDetail, TaskSummary } from './model/task.ts';
import type { DefineResult, WorkflowDetail, WorkflowSummary, WorkflowVersionDetail } from './model/workflow.ts';
import { sleep } from './util.ts';

const DEFAULT_START_TIMEOUT_MS = 10_000;

export interface EnsureOptions {
  dataDir?: string;
  port?: number;
  binary?: string;
  startTimeoutMs?: number;
  noStart?: boolean;
}

export class Client {
  constructor(readonly baseUrl: string) {}

  async request<T>(method: string, path: string, body?: unknown, contentType = 'application/json'): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: body === undefined ? {} : { 'content-type': contentType },
        body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
      });
    } catch (error) {
      throw AppError.internal(`request to ${this.baseUrl}${path} failed: ${(error as Error).message}`);
    }
    const text = await response.text();
    let payload: unknown = null;
    if (text !== '') {
      try {
        payload = JSON.parse(text) as unknown;
      } catch (error) {
        throw AppError.internal(`failed to decode response from ${this.baseUrl}${path}: ${(error as Error).message}`);
      }
    }
    if (!response.ok) {
      const envelope = payload as { error?: { code?: string; message?: string; details?: ValidationDetail[] } } | null;
      throw new AppError(
        envelope?.error?.code ?? 'internal_error',
        envelope?.error?.message ?? `${method} ${path} failed with ${response.status}`,
        envelope?.error?.details ?? [],
      );
    }
    return payload as T;
  }

  async health(): Promise<RuntimeFile & { status: string }> {
    return this.request('GET', '/api/health');
  }

  async shutdown(): Promise<{ status: string }> {
    return this.request('POST', '/api/shutdown');
  }

  listWorkflows(limit = 50, offset = 0): Promise<WorkflowSummary[]> {
    return this.request('GET', `/api/workflows?limit=${limit}&offset=${offset}`);
  }

  defineWorkflow(yaml: string): Promise<DefineResult> {
    return this.request('POST', '/api/workflows', yaml, 'application/yaml');
  }

  getWorkflow(name: string): Promise<WorkflowDetail> {
    return this.request('GET', `/api/workflows/${encodeURIComponent(name)}`);
  }

  getWorkflowVersion(name: string, version: number): Promise<WorkflowVersionDetail> {
    return this.request('GET', `/api/workflows/${encodeURIComponent(name)}/versions/${version}`);
  }

  startRun(name: string, request: StartRunRequest): Promise<RunSummary> {
    return this.request('POST', `/api/workflows/${encodeURIComponent(name)}/runs`, request);
  }

  listRuns(params: { workflow?: string; status?: string; limit?: number; offset?: number } = {}): Promise<RunSummary[]> {
    const query = new URLSearchParams();
    if (params.workflow !== undefined) query.set('workflow', params.workflow);
    if (params.status !== undefined) query.set('status', params.status);
    query.set('limit', String(params.limit ?? 50));
    query.set('offset', String(params.offset ?? 0));
    return this.request('GET', `/api/runs?${query.toString()}`);
  }

  getRun(id: string): Promise<RunDetail> {
    return this.request('GET', `/api/runs/${encodeURIComponent(id)}`);
  }

  cancelRun(id: string): Promise<RunSummary> {
    return this.request('POST', `/api/runs/${encodeURIComponent(id)}/cancel`);
  }

  listTasks(params: { workflow?: string; run_id?: string; limit?: number; offset?: number } = {}): Promise<TaskSummary[]> {
    const query = new URLSearchParams();
    if (params.workflow !== undefined) query.set('workflow', params.workflow);
    if (params.run_id !== undefined) query.set('run_id', params.run_id);
    query.set('limit', String(params.limit ?? 50));
    query.set('offset', String(params.offset ?? 0));
    return this.request('GET', `/api/tasks?${query.toString()}`);
  }

  getTask(id: string): Promise<TaskDetail> {
    return this.request('GET', `/api/tasks/${encodeURIComponent(id)}`);
  }

  completeTask(id: string, request: CompleteTaskRequest): Promise<CompleteTaskResult> {
    return this.request('POST', `/api/tasks/${encodeURIComponent(id)}/complete`, request);
  }
}

export interface EnsuredDaemon {
  client: Client;
  config: Config;
  runtime: RuntimeFile;
  started: boolean;
}

/** Reuse a healthy daemon for the data dir, or spawn one and wait for health. */
export async function ensureDaemon(options: EnsureOptions = {}): Promise<EnsuredDaemon> {
  const config = resolveClientConfig(options);
  const existing = await connectIfHealthy(config);
  if (existing !== null) return { ...existing, config, started: false };

  if (options.noStart === true) {
    throw AppError.internal(`daemon is not running (no runtime file at ${runtimePath(config)})`);
  }

  createDataDir(config);
  removeStaleRuntime(config);
  const child = spawnDaemon(config);
  const timeout = options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    await sleep(50);
    const connected = await connectIfHealthy(config);
    if (connected !== null) return { ...connected, config, started: true };
    if (child.exitCode !== null) {
      throw AppError.internal(`daemon failed to start: ${daemonFailure(config, child.exitCode)}`);
    }
  }
  child.kill();
  throw AppError.internal(`daemon failed to start: ${daemonFailure(config, null)}`);
}

function resolveClientConfig(options: EnsureOptions): Config {
  return resolveConfig(options.dataDir, options.port);
}

async function connectIfHealthy(config: Config): Promise<{ client: Client; runtime: RuntimeFile } | null> {
  const runtime = readRuntime(runtimePath(config));
  if (runtime === null) return null;
  const client = new Client(runtimeBaseUrl(runtime));
  try {
    const health = await client.health();
    if (health.status !== 'ok') return null;
    return { client, runtime };
  } catch {
    return null;
  }
}

function removeStaleRuntime(config: Config): void {
  const path = runtimePath(config);
  if (existsSync(path)) {
    try {
      rmSync(path);
    } catch {
      // A live daemon may have replaced it; health is checked next.
    }
  }
}

interface ChildHandle {
  exitCode: number | null;
  kill(): void;
  unref(): void;
}

function spawnDaemon(config: Config): ChildHandle {
  const log = logPath(config);
  const fd = openSync(log, 'a');
  try {
    const binary = process.execPath;
    const bun = basename(binary).includes('bun');
    const args = bun
      ? [binary, process.argv[1] ?? 'src/main.ts', 'serve', '--data-dir', config.dataDir, '--port', String(config.port)]
      : [binary, 'serve', '--data-dir', config.dataDir, '--port', String(config.port)];
    const child = Bun.spawn({
      cmd: args,
      stdin: 'ignore',
      stdout: fd,
      stderr: fd,
      detached: true,
      onExit: () => {},
    }) as unknown as ChildHandle;
    child.unref();
    return child;
  } finally {
    closeSync(fd);
  }
}

function daemonFailure(config: Config, exitCode: number | null): string {
  const suffix = exitCode === null ? '' : ` (exit ${exitCode})`;
  try {
    const text = readFileSync(logPath(config), 'utf8');
    const tail = text.length > 8_192 ? text.slice(-8_192) : text;
    return `${suffix}\n--- tail of ${logPath(config)} ---\n${tail}`;
  } catch {
    return suffix;
  }
}

export { makeRuntimeFile };

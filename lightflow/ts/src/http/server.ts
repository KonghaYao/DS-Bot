/** Bun HTTP server for the Lightflow JSON API and embedded UI. */

import { AppError, YamlError, isAppError, type ValidationDetail } from '../errors.ts';
import type { Config, RuntimeFile } from '../config.ts';
import type { Engine } from '../engine/engine.ts';
import {
  getRun,
  getTask,
  getWorkflow,
  getWorkflowVersion,
  listRuns,
  listTasks,
  listWorkflows,
} from '../engine/read.ts';
import { parseRunStatus, type RunStatus } from '../model/run.ts';
import type { CompleteTaskRequest } from '../model/task.ts';
import { INDEX_HTML } from '../ui.ts';

const MAX_BODY_BYTES = 2 * 1024 * 1024;

export interface HttpState {
  engine: Engine;
  config: Config;
  runtime: RuntimeFile;
  requestShutdown: () => void;
}

export function createServer(state: HttpState, listenPort = state.runtime.port): ReturnType<typeof Bun.serve> {
  return Bun.serve({
    hostname: state.runtime.host,
    port: listenPort,
    fetch: (request) => handle(state, request),
    error: (error) => {
      console.error(`[lightflow] http error: ${(error as Error).message}`);
      return json(errorResponse(AppError.internal('unexpected server error')), 500);
    },
  });
}

async function handle(state: HttpState, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  try {
    if (method === 'GET' && path === '/') {
      return new Response(INDEX_HTML, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    if (method === 'GET' && path === '/api/health') {
      return json({
        status: 'ok',
        version: state.runtime.version,
        pid: state.runtime.pid,
        host: state.runtime.host,
        port: state.runtime.port,
        started_at: state.runtime.started_at,
        data_dir: state.runtime.data_dir,
      });
    }

    if (path === '/api/workflows') {
      if (method === 'GET') {
        return json(listWorkflows(state.engine.db, intParam(url, 'limit', 50), intParam(url, 'offset', 0)));
      }
      if (method === 'POST') {
        const yaml = await readBody(request);
        const result = state.engine.defineWorkflow(yaml);
        return json(result, result.created ? 201 : 200);
      }
      return methodNotAllowed('GET, POST');
    }

    const workflowMatch = /^\/api\/workflows\/([^/]+)$/.exec(path);
    if (workflowMatch !== null && method === 'GET') {
      return json(getWorkflow(state.engine.db, decodeURIComponent(workflowMatch[1]!)));
    }

    const versionMatch = /^\/api\/workflows\/([^/]+)\/versions\/([^/]+)$/.exec(path);
    if (versionMatch !== null && method === 'GET') {
      const name = decodeURIComponent(versionMatch[1]!);
      const rawVersion = decodeURIComponent(versionMatch[2]!);
      const version = Number(rawVersion);
      if (!Number.isInteger(version) || version < 0) {
        throw AppError.validation([{ path: 'version', message: `\`${rawVersion}\` is not a non-negative integer` }]);
      }
      return json(getWorkflowVersion(state.engine.db, name, version));
    }

    const startMatch = /^\/api\/workflows\/([^/]+)\/runs$/.exec(path);
    if (startMatch !== null && method === 'POST') {
      const name = decodeURIComponent(startMatch[1]!);
      const body = await readJson(request);
      const input = isRecord(body) && body.input !== undefined ? body.input : {};
      const version = isRecord(body) && body.version !== undefined ? body.version : undefined;
      const description = isRecord(body) && body.description !== undefined ? body.description : undefined;
      if (version !== undefined && (!Number.isInteger(version) || (version as number) < 1)) {
        throw AppError.validation([{ path: 'version', message: 'expected a positive integer' }]);
      }
      const run = state.engine.startRun(name, {
        input,
        ...(version === undefined ? {} : { version: version as number }),
        ...(description === undefined ? {} : { description: description as string }),
      });
      return json(run, 201);
    }

    if (path === '/api/runs' && method === 'GET') {
      const statusRaw = url.searchParams.get('status');
      let status: RunStatus | undefined;
      if (statusRaw !== null) {
        try {
          status = parseRunStatus(statusRaw);
        } catch {
          throw AppError.validation([{ path: 'status', message: `unknown run status \`${statusRaw}\`` }]);
        }
      }
      return json(listRuns(state.engine.db, {
        ...(url.searchParams.get('workflow') === null ? {} : { workflow: url.searchParams.get('workflow')! }),
        ...(status === undefined ? {} : { status }),
        limit: intParam(url, 'limit', 50),
        offset: intParam(url, 'offset', 0),
      }));
    }

    const runMatch = /^\/api\/runs\/([^/]+)$/.exec(path);
    if (runMatch !== null && method === 'GET') {
      return json(getRun(state.engine.db, decodeURIComponent(runMatch[1]!)));
    }
    const cancelMatch = /^\/api\/runs\/([^/]+)\/cancel$/.exec(path);
    if (cancelMatch !== null && method === 'POST') {
      return json(state.engine.cancelRun(decodeURIComponent(cancelMatch[1]!)));
    }

    if (path === '/api/tasks' && method === 'GET') {
      return json(listTasks(state.engine.db, {
        ...(url.searchParams.get('workflow') === null ? {} : { workflow: url.searchParams.get('workflow')! }),
        ...(url.searchParams.get('run_id') === null ? {} : { run_id: url.searchParams.get('run_id')! }),
        limit: intParam(url, 'limit', 50),
        offset: intParam(url, 'offset', 0),
      }));
    }

    const taskMatch = /^\/api\/tasks\/([^/]+)$/.exec(path);
    if (taskMatch !== null && method === 'GET') {
      return json(getTask(state.engine.db, decodeURIComponent(taskMatch[1]!)));
    }
    const completeMatch = /^\/api\/tasks\/([^/]+)\/complete$/.exec(path);
    if (completeMatch !== null && method === 'POST') {
      const body = await readJson(request);
      const completion = normalizeCompletion(body);
      return json(state.engine.completeTask(decodeURIComponent(completeMatch[1]!), completion));
    }

    if (path === '/api/shutdown' && method === 'POST') {
      setTimeout(state.requestShutdown, 50);
      return json({ status: 'shutting_down' }, 202);
    }

    throw AppError.notFound('route', 'unknown');
  } catch (error) {
    return apiError(error);
  }
}

function normalizeCompletion(body: unknown): CompleteTaskRequest {
  if (!isRecord(body)) throw AppError.validation([{ path: 'body', message: 'expected a JSON object' }]);
  const decision = body.decision;
  if (decision !== 'approve' && decision !== 'reject') {
    throw AppError.validation([{ path: 'decision', message: 'expected "approve" or "reject"' }]);
  }
  if (typeof body.summary !== 'string') {
    throw AppError.validation([{ path: 'summary', message: 'expected a string' }]);
  }
  if (body.content !== undefined && typeof body.content !== 'string') {
    throw AppError.validation([{ path: 'content', message: 'expected a string' }]);
  }
  if (body.actor !== undefined && typeof body.actor !== 'string') {
    throw AppError.validation([{ path: 'actor', message: 'expected a string' }]);
  }
  return {
    decision,
    summary: body.summary,
    output: body.output ?? {},
    ...(body.content === undefined ? {} : { content: body.content }),
    ...(body.actor === undefined ? {} : { actor: body.actor }),
  };
}

async function readBody(request: Request): Promise<string> {
  const length = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
    throw new AppError('payload_too_large', `request body must not exceed ${MAX_BODY_BYTES} bytes`);
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    throw new AppError('payload_too_large', `request body must not exceed ${MAX_BODY_BYTES} bytes`);
  }
  return text;
}

async function readJson(request: Request): Promise<unknown> {
  const text = await readBody(request);
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw AppError.validation([{ path: 'body', message: `invalid JSON request body: ${(error as Error).message}` }]);
  }
}

function intParam(url: URL, name: string, fallback: number): number {
  const raw = url.searchParams.get(name);
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw AppError.validation([{ path: name, message: `expected a non-negative integer, got \`${raw}\`` }]);
  }
  return value;
}

function apiError(error: unknown): Response {
  if (error instanceof YamlError) {
    const where = error.line === null ? '' : `line ${error.line}, column ${error.column ?? 0}: `;
    return json(errorResponse(new AppError('validation_error', error.message, [
      { path: 'yaml', message: `${where}${error.message}` },
    ])), 400);
  }
  if (isAppError(error)) {
    const status = error.code === 'not_found' ? 404
      : error.code === 'validation_error' || error.code === 'payload_too_large' ? 400
        : error.code === 'task_not_waiting' || error.code === 'task_not_assignable' ? 409
          : 500;
    if (status === 500) {
      console.error(`[lightflow] internal error: ${error.message}`);
      return json(errorResponse(new AppError('internal_error', 'internal server error')), 500);
    }
    return json(errorResponse(error), status);
  }
  console.error(`[lightflow] internal error: ${(error as Error)?.message ?? String(error)}`);
  return json(errorResponse(AppError.internal('unexpected error')), 500);
}

function errorResponse(error: AppError): { error: { code: string; message: string; details: ValidationDetail[] } } {
  return error.toJSON();
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function methodNotAllowed(allow: string): Response {
  return new Response(JSON.stringify({ error: { code: 'method_not_allowed', message: 'method not allowed', details: [] } }), {
    status: 405,
    headers: { 'content-type': 'application/json; charset=utf-8', allow },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';

import { openMigrated } from '../src/db.ts';
import { Engine } from '../src/engine/engine.ts';
import { createServer } from '../src/http/server.ts';
import { makeRuntimeFile, type Config } from '../src/config.ts';

const dir = mkdtempSync(join(tmpdir(), 'lightflow-ts-http-'));
const db = openMigrated(join(dir, 'lightflow.db'));
const engine = new Engine(db);
const config: Config = { dataDir: dir, port: 0 };
const runtime = makeRuntimeFile(config, 0, '0.3.0');
let closed = false;
const server = createServer({
  engine,
  config,
  runtime,
  requestShutdown: () => { closed = true; },
}, 0);
runtime.port = server.port ?? 0;
const base = `http://127.0.0.1:${runtime.port}`;

afterAll(() => {
  server.stop(true);
  db.close();
});

async function json(path: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const response = await fetch(`${base}${path}`, init);
  return { status: response.status, body: await response.json() };
}

describe('http', () => {
  test('serves the embedded UI and health', async () => {
    const page = await fetch(`${base}/`);
    expect(page.status).toBe(200);
    expect((await page.text()).length).toBeGreaterThan(100_000);
    const health = await json('/api/health');
    expect(health.body.status).toBe('ok');
    expect(health.body.port).toBe(runtime.port);
  });

  test('define, run, complete, and read back', async () => {
    const yaml = readFileSync(new URL('../../examples/content-demo.yaml', import.meta.url), 'utf8');
    const defined = await json('/api/workflows', { method: 'POST', body: yaml });
    expect(defined.status).toBe(201);
    expect(defined.body.name).toBe('content-demo');

    const started = await json('/api/workflows/content-demo/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: { topic: 'http' } }),
    });
    expect(started.status).toBe(201);
    const runId = started.body.id as string;

    const tasks = await json(`/api/tasks?run_id=${runId}`);
    expect(tasks.body).toHaveLength(1);
    const taskId = tasks.body[0].task_id as string;

    const completed = await json(`/api/tasks/${taskId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approve', summary: 'ok', content: 'note body' }),
    });
    expect(completed.status).toBe(200);
    expect(completed.body.node_status).toBe('succeeded');

    const retried = await json(`/api/tasks/${taskId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approve', summary: 'ok', content: 'note body' }),
    });
    expect(retried.status).toBe(200);
    expect(retried.body.idempotent).toBe(true);

    const conflicting = await json(`/api/tasks/${taskId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approve', summary: 'ok', content: 'different' }),
    });
    expect(conflicting.status).toBe(409);
    expect(conflicting.body.error.code).toBe('task_not_waiting');

    const run = await json(`/api/runs/${runId}`);
    expect(run.body.nodes.find((node: any) => node.node_id === 'draft').content).toBe('note body');
    expect(run.body.status).toBe('running');
  });

  test('a run started over HTTP keeps its description and rejects a non-string', async () => {
    const yaml = readFileSync(new URL('../../examples/content-demo.yaml', import.meta.url), 'utf8');
    await json('/api/workflows', { method: 'POST', body: yaml });
    const started = await json('/api/workflows/content-demo/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: { topic: 'http' }, description: '  Check the HTTP run description  ' }),
    });
    expect(started.status).toBe(201);
    expect(started.body.description).toBe('Check the HTTP run description');
    const detail = await json(`/api/runs/${started.body.id}`);
    expect(detail.body.description).toBe('Check the HTTP run description');
    const listed = await json('/api/runs?workflow=content-demo');
    expect(listed.body.find((row: any) => row.id === started.body.id).description).toBe('Check the HTTP run description');

    const bad = await json('/api/workflows/content-demo/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: { topic: 'http' }, description: 123 }),
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('validation_error');
    expect(bad.body.error.details[0].path).toBe('description');
  });

  test('unknown route and invalid body use the error envelope', async () => {
    const missing = await json('/api/nope');
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('not_found');
    const invalid = await json('/api/workflows', { method: 'POST', body: 'name: [unclosed' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('validation_error');
  });
});

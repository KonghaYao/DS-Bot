import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

import { openMigrated } from '../src/db.ts';
import { Engine } from '../src/engine/engine.ts';
import { getRun, getTask, listTasks } from '../src/engine/read.ts';

function setup(): { engine: Engine; db: ReturnType<typeof openMigrated> } {
  const dir = mkdtempSync(join(tmpdir(), 'lightflow-ts-'));
  const db = openMigrated(join(dir, 'lightflow.db'));
  return { engine: new Engine(db), db };
}

describe('engine', () => {
  test('review flow advances through the join and delay', async () => {
    const { engine, db } = setup();
    const yaml = readFileSync(new URL('../../examples/review.yaml', import.meta.url), 'utf8');
    expect(engine.defineWorkflow(yaml).version).toBe(1);
    expect(engine.defineWorkflow(yaml).created).toBe(false);

    const run = engine.startRun('review-pr', { input: { repo: 'acme/api', pr: 42 } });
    let tasks = listTasks(db, { run_id: run.id });
    expect(tasks.map((task) => task.node_id).sort()).toEqual(['review-api', 'review-ui']);

    for (const task of tasks) {
      engine.completeTask(task.task_id, { decision: 'approve', summary: 'ok', output: { risk: 'low' }, actor: 'tester' });
    }
    tasks = listTasks(db, { run_id: run.id });
    expect(tasks.map((task) => task.node_id)).toEqual(['signoff']);

    const detail = getTask(db, tasks[0]!.task_id);
    expect(detail.upstream['review-api']?.summary).toBe('ok');
    expect(detail.reply_spec.output.fields['verdict']?.type).toBe('string');

    engine.completeTask(tasks[0]!.task_id, { decision: 'approve', summary: 'ship', output: { verdict: 'ship' } });
    const running = getRun(db, run.id);
    expect(running.status).toBe('running');
    expect(running.progress.succeeded).toBe(5);

    engine.cancelRun(run.id);
    expect(getRun(db, run.id).status).toBe('cancelled');
    db.close();
  });

  test('content is stored and visible upstream', () => {
    const { engine, db } = setup();
    const yaml = readFileSync(new URL('../../examples/content-demo.yaml', import.meta.url), 'utf8');
    engine.defineWorkflow(yaml);
    const run = engine.startRun('content-demo', { input: { topic: 'notes' } });
    const draft = listTasks(db, { run_id: run.id })[0]!;
    engine.completeTask(draft.task_id, { decision: 'approve', summary: 'draft done', content: 'first note' });
    const review = listTasks(db, { run_id: run.id })[0]!;
    expect(review.node_id).toBe('review');
    const detail = getTask(db, review.task_id);
    expect(detail.upstream['draft']?.content).toBe('first note');
    engine.completeTask(review.task_id, { decision: 'approve', summary: 'review done', content: 'looks good' });
    const final = getRun(db, run.id);
    expect(final.status).toBe('succeeded');
    expect(final.nodes.find((node) => node.node_id === 'draft')?.content).toBe('first note');
    db.close();
  });
});

import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

import { openMigrated } from '../src/db.ts';
import { Engine } from '../src/engine/engine.ts';
import { getRun, getTask, listRuns, listTasks } from '../src/engine/read.ts';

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

  test('a run description is trimmed, stored, and visible in summaries, detail, task run info, and run_started', () => {
    const { engine, db } = setup();
    const yaml = readFileSync(new URL('../../examples/content-demo.yaml', import.meta.url), 'utf8');
    engine.defineWorkflow(yaml);

    const described = engine.startRun('content-demo', { input: { topic: 'notes' }, description: '  梳理今天的会议纪要  ' });
    expect(described.description).toBe('梳理今天的会议纪要');
    expect(getRun(db, described.id).description).toBe('梳理今天的会议纪要');
    expect(listRuns(db, { workflow: 'content-demo' }).find((run) => run.id === described.id)?.description).toBe('梳理今天的会议纪要');
    const task = listTasks(db, { run_id: described.id })[0]!;
    expect(getTask(db, task.task_id).run.description).toBe('梳理今天的会议纪要');
    const started = getRun(db, described.id).events.find((event) => event.kind === 'run_started');
    expect((started?.payload as { description?: string }).description).toBe('梳理今天的会议纪要');

    const blank = engine.startRun('content-demo', { input: { topic: 'notes' }, description: '   ' });
    expect(blank.description).toBeNull();
    const omitted = engine.startRun('content-demo', { input: { topic: 'notes' } });
    expect(omitted.description).toBeNull();
    expect(getRun(db, omitted.id).description).toBeNull();
    expect(listRuns(db, { workflow: 'content-demo' }).every((run) => run.id === described.id || run.id === blank.id || run.id === omitted.id)).toBe(true);
    expect(getRun(db, blank.id).events.find((event) => event.kind === 'run_started')?.payload).not.toHaveProperty('description');

    expect(() => engine.startRun('content-demo', { input: { topic: 'notes' }, description: 'x'.repeat(2001) }))
      .toThrowError(/description must be at most 2000 characters/);
    expect(() => engine.startRun('content-demo', { input: { topic: 'notes' }, description: 42 as unknown as string }))
      .toThrowError(/description must be a string/);
    const exact = engine.startRun('content-demo', { input: { topic: 'notes' }, description: 'y'.repeat(2000) });
    expect(exact.description?.length).toBe(2000);
    db.close();
  });

  test('opening an old database adds the run description column', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lightflow-ts-migrate-'));
    const path = join(dir, 'lightflow.db');
    const first = openMigrated(path);
    first.exec('ALTER TABLE runs DROP COLUMN description;');
    first.close();
    const reopened = openMigrated(path);
    const columns = reopened.query('PRAGMA table_info(runs)').all() as { name: string }[];
    expect(columns.some((column) => column.name === 'description')).toBe(true);
    reopened.close();
  });
});

import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

import { openMigrated } from '../src/db.ts';
import { Engine } from '../src/engine/engine.ts';
import { parseDefinition, expandDefinition } from '../src/model/definition.ts';
import { getRun, getTask, listTasks } from '../src/engine/read.ts';

describe('loop nodes', () => {
  test('expand a fixed loop into one body per iteration', () => {
    const definition = parseDefinition(readFileSync(new URL('../../examples/loop-demo.yaml', import.meta.url), 'utf8'));
    const expanded = expandDefinition(definition);
    expect(expanded.nodes).toHaveLength(9);
    expect(expanded.nodes.map((node) => node.id)).toContain('improve#1.critique');
    expect(expanded.nodes.map((node) => node.id)).toContain('improve#3.revise');
    expect(expanded.nodes.find((node) => node.id === 'improve')?.type).toBe('join');
    expect(expanded.nodes.find((node) => node.id === 'improve#2.critique')?.needs).toEqual(['improve#1.revise']);
  });

  test('rejects malformed loops', () => {
    expect(() => parseDefinition(`
name: bad
nodes:
  - id: loop
    type: loop
    title: Loop
`)).toThrow(/iterations/);

    expect(() => parseDefinition(`
name: bad
nodes:
  - id: loop
    type: loop
    title: Loop
    iterations: 2
    body:
      - id: a
        type: agent
        title: A
        needs: [outside]
`)).toThrow(/same loop body/);

    expect(() => parseDefinition(`
name: bad
nodes:
  - id: loop
    type: loop
    title: Loop
    iterations: 2
    body:
      - id: inner
        type: loop
        title: Inner
        iterations: 2
        body:
          - id: a
            type: noop
            title: A
`)).toThrow(/nested loops/);
  });

  test('runs every iteration in order and exposes loop context', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lightflow-ts-loop-'));
    const db = openMigrated(join(dir, 'lightflow.db'));
    const engine = new Engine(db);
    const yaml = readFileSync(new URL('../../examples/loop-demo.yaml', import.meta.url), 'utf8');
    engine.defineWorkflow(yaml);
    const run = engine.startRun('loop-demo', { input: { topic: 'loops' } });
    expect(run.progress.total).toBe(9);

    const seen: string[] = [];
    let task = listTasks(db, { run_id: run.id })[0]!;
    expect(task.node_id).toBe('improve#1.critique');

    for (let iteration = 1; iteration <= 3; iteration += 1) {
      for (const nodeId of ['critique', 'revise']) {
        task = listTasks(db, { run_id: run.id })[0]!;
        expect(task.node_id).toBe(`improve#${iteration}.${nodeId}`);
        const detail = getTask(db, task.task_id);
        expect(detail.loop).toEqual({ node_id: 'improve', iteration, iterations: 3 });
        if (iteration > 1) {
          expect(Object.keys(detail.upstream)).toContain(`improve#${iteration - 1}.revise`);
        }
        seen.push(task.node_id);
        engine.completeTask(task.task_id, {
          decision: 'approve',
          summary: `${nodeId} ${iteration}`,
          content: `content ${iteration}`,
        });
      }
    }

    expect(seen).toHaveLength(6);
    const final = getRun(db, run.id);
    expect(final.status).toBe('succeeded');
    expect(final.nodes.find((node) => node.node_id === 'improve')?.status).toBe('succeeded');
    expect(final.definition.nodes.find((node) => node.id === 'improve')?.type).toBe('loop');
    db.close();
  });
});

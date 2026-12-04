import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

import { openMigrated } from '../src/db.ts';
import { Engine } from '../src/engine/engine.ts';
import { getTask, listTasks } from '../src/engine/read.ts';
import { parseDefinition } from '../src/model/definition.ts';

const yaml = `name: team-demo
nodes:
  - id: lead
    type: agent
    mode: board
    title: Lead a board team
    instructions: Coordinate workers through the board.
`;

describe('agent modes', () => {
  test('defaults to single and exposes board mode in the task', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lightflow-ts-mode-'));
    const db = openMigrated(join(dir, 'lightflow.db'));
    const engine = new Engine(db);
    engine.defineWorkflow(yaml);
    const run = engine.startRun('team-demo', { input: {} });
    const task = listTasks(db, { run_id: run.id })[0]!;
    expect(getTask(db, task.task_id).mode).toBe('board');
    db.close();
  });

  test('rejects mode on non-agent nodes', () => {
    expect(() => parseDefinition(`name: bad
nodes:
  - id: start
    type: noop
    mode: board
    title: Start
`)).toThrow(/only allowed on agent/);
  });
});

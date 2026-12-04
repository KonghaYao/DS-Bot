import { describe, expect, test } from 'bun:test';

import { planAdvance, type AdvanceNode } from '../src/engine/advance.ts';

function node(id: string, node_type: AdvanceNode['node_type'], needs: string[] = [], join: AdvanceNode['join'] = 'all'): AdvanceNode {
  return { id, node_type, needs, join, status: 'pending', not_before: null, delay_ms: 0, error: null };
}

function withStatus(node: AdvanceNode, status: AdvanceNode['status']): AdvanceNode {
  return { ...node, status };
}

describe('advance planner', () => {
  test('noop chain advances within one tick', () => {
    const plan = planAdvance([
      node('a', 'noop'),
      node('b', 'noop', ['a']),
      node('c', 'noop', ['b']),
    ], 1000);
    expect(plan.transitions).toHaveLength(3);
    expect(plan.transitions.every((t) => t.kind === 'succeeded')).toBe(true);
    expect(plan.run_status).toBe('succeeded');
  });

  test('join all waits then skips when a dependency fails', () => {
    const nodes = [
      withStatus(node('a', 'agent'), 'succeeded'),
      withStatus(node('b', 'agent'), 'waiting'),
      node('join', 'join', ['a', 'b']),
    ];
    let plan = planAdvance(nodes, 1000);
    expect(plan.transitions).toHaveLength(0);
    expect(plan.run_status).toBeNull();

    const failed = nodes.map((n) => n.id === 'b' ? { ...n, status: 'failed' as const, error: 'nope' } : n);
    plan = planAdvance(failed, 1000);
    expect(plan.transitions).toEqual([{ kind: 'skipped', node_id: 'join', reason: 'upstream_failed' }]);
    expect(plan.run_status).toBe('failed');
    expect(plan.run_error).toBe('nope');
  });

  test('join all skips on cancelled dependency', () => {
    const plan = planAdvance([
      withStatus(node('a', 'agent'), 'cancelled'),
      withStatus(node('b', 'agent'), 'succeeded'),
      node('join', 'join', ['a', 'b']),
    ], 1000);
    expect(plan.transitions).toEqual([{ kind: 'skipped', node_id: 'join', reason: 'upstream_failed' }]);
    expect(plan.run_status).toBe('cancelled');
  });

  test('join any advances on first success', () => {
    const nodes = [
      withStatus(node('a', 'agent'), 'succeeded'),
      withStatus(node('b', 'agent'), 'waiting'),
      node('join', 'join', ['a', 'b'], 'any'),
      node('after', 'noop', ['join']),
    ];
    let plan = planAdvance(nodes, 1000);
    expect(plan.transitions).toEqual([
      { kind: 'succeeded', node_id: 'join' },
      { kind: 'succeeded', node_id: 'after' },
    ]);
    expect(plan.run_status).toBeNull();

    const allDone = nodes.map((n) => ({ ...n, status: 'succeeded' as const }));
    plan = planAdvance(allDone, 1000);
    expect(plan.run_status).toBe('succeeded');
  });

  test('join any skips when all dependencies terminal without success', () => {
    let plan = planAdvance([
      withStatus(node('a', 'noop'), 'failed'),
      withStatus(node('b', 'noop'), 'skipped'),
      node('join', 'join', ['a', 'b'], 'any'),
    ], 1000);
    expect(plan.transitions).toEqual([{ kind: 'skipped', node_id: 'join', reason: 'upstream_failed' }]);
    expect(plan.run_status).toBe('failed');

    plan = planAdvance([
      withStatus(node('a', 'noop'), 'skipped'),
      withStatus(node('b', 'agent'), 'waiting'),
      node('join', 'join', ['a', 'b'], 'any'),
    ], 1000);
    expect(plan.transitions).toHaveLength(0);
    expect(plan.run_status).toBeNull();
  });

  test('delay waits until not_before then unblocks downstream', () => {
    const delay = { ...node('wait', 'delay'), delay_ms: 100 };
    const nodes = [delay, node('after', 'noop', ['wait'])];
    let plan = planAdvance(nodes, 1000);
    expect(plan.transitions).toEqual([
      { kind: 'waiting', node_id: 'wait', ready_at: 1000, not_before: 1100 },
    ]);
    expect(plan.run_status).toBeNull();

    const waiting = nodes.map((n) => n.id === 'wait' ? { ...n, status: 'waiting' as const, not_before: 1100 } : n);
    plan = planAdvance(waiting, 1099);
    expect(plan.transitions).toHaveLength(0);

    plan = planAdvance(waiting, 1100);
    expect(plan.transitions).toEqual([
      { kind: 'succeeded', node_id: 'wait' },
      { kind: 'succeeded', node_id: 'after' },
    ]);
    expect(plan.run_status).toBe('succeeded');
  });

  test('agents become waiting without not_before', () => {
    const plan = planAdvance([node('agent', 'agent')], 50);
    expect(plan.transitions).toEqual([
      { kind: 'waiting', node_id: 'agent', ready_at: 50, not_before: null },
    ]);
    expect(plan.run_status).toBeNull();
  });

  test('unreachable pending nodes are skipped as fallback', () => {
    const plan = planAdvance([
      node('a', 'noop', ['b']),
      node('b', 'noop', ['a']),
    ], 1000);
    expect(plan.transitions).toHaveLength(2);
    expect(plan.transitions.every((t) => t.kind === 'skipped' && t.reason === 'unreachable')).toBe(true);
    expect(plan.run_status).toBe('succeeded');
  });

  test('completed run is reported terminal without transitions', () => {
    const plan = planAdvance([
      withStatus(node('a', 'noop'), 'succeeded'),
      withStatus(node('b', 'noop'), 'succeeded'),
    ], 1000);
    expect(plan.transitions).toHaveLength(0);
    expect(plan.run_status).toBe('succeeded');
  });
});

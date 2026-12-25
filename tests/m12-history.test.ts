import { describe, expect, it } from 'vitest';
import { applyOps, diff, History } from '../src/lib/history';

type N = { id: string; x: number; note: string };
const a: N = { id: 'a', x: 0, note: 'one' };

describe('canvas undo', () => {
  it('merges a drag into one step and keeps a teammate edit on undo', () => {
    const h = new History<N, { id: string }>();
    const mid = [{ ...a, x: 5 }];
    const end = [{ ...mid[0], x: 9 }];
    h.record({ nodes: diff([a], mid) }, 'move:a', 1000);
    h.record({ nodes: diff(mid, end) }, 'move:a', 1100);
    const step = h.undo()!;
    expect(h.undo()).toBeUndefined();
    const now = [{ ...end[0], note: 'teammate' }];
    const undone = applyOps(now, step.nodes, 'undo');
    expect(undone).toEqual([{ id: 'a', x: 0, note: 'teammate' }]);
    expect(applyOps(undone, h.redo()!.nodes, 'redo')).toEqual(now);
  });

  it('brings back a deleted card, and a new edit drops the redo stack', () => {
    const h = new History<N, { id: string }>();
    h.record({ nodes: diff([a], []) });
    expect(applyOps([], h.undo()!.nodes, 'undo')).toEqual([a]);
    h.record({ nodes: diff([], [a]) });
    expect(h.redo()).toBeUndefined();
  });
});

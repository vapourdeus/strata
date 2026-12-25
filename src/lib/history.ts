/*
 * Per-person undo for the canvas: only your own edits are recorded, and undoing an edit restores
 * just the fields it changed, so teammates' later changes to the same card survive.
 */
type Item = { id: string };
type Op<T> = { before?: T; after?: T };
export type Ops<T extends Item> = Map<string, Op<T>>;

export function diff<T extends Item>(prev: T[], next: T[]): Ops<T> {
  const ops: Ops<T> = new Map();
  const before = new Map(prev.map((x) => [x.id, x]));
  for (const item of next) {
    const old = before.get(item.id);
    if (old !== item) ops.set(item.id, { before: old, after: item });
    before.delete(item.id);
  }
  for (const old of before.values()) ops.set(old.id, { before: old });
  return ops;
}

/** Move `list` from the `from` side of each op to the `to` side. */
export function applyOps<T extends Item>(list: T[], ops: Ops<T>, direction: 'undo' | 'redo'): T[] {
  let out = list;
  for (const [id, op] of ops) {
    const from = direction === 'undo' ? op.after : op.before;
    const to = direction === 'undo' ? op.before : op.after;
    if (!to) out = out.filter((x) => x.id !== id);
    else if (!from) out = out.some((x) => x.id === id) ? out : [...out, to];
    else {
      const toRec = to as Record<string, unknown>;
      const fromRec = from as Record<string, unknown>;
      const changed = Object.entries(toRec).filter(([k, v]) => v !== fromRec[k]);
      const removed = Object.keys(fromRec).filter((k) => !(k in toRec));
      // A card a teammate has since deleted stays deleted.
      out = out.map((x) => {
        if (x.id !== id) return x;
        const next: Record<string, unknown> = { ...x, ...Object.fromEntries(changed) };
        for (const k of removed) delete next[k];
        return next as T;
      });
    }
  }
  return out;
}

export type Step<N extends Item, E extends Item> = { nodes: Ops<N>; edges: Ops<E> };

export class History<N extends Item, E extends Item> {
  private past: (Step<N, E> & { tag?: string; at: number })[] = [];
  private future: (Step<N, E> & { tag?: string; at: number })[] = [];

  /** Records with the same tag in quick succession (a drag, a delete and its links) are one step. */
  record(change: Partial<Step<N, E>>, tag?: string, now = Date.now()) {
    if (!change.nodes?.size && !change.edges?.size) return;
    this.future = [];
    let step = this.past[this.past.length - 1];
    if (!tag || !step || step.tag !== tag || now - step.at > 600) {
      step = { nodes: new Map(), edges: new Map(), tag, at: now };
      this.past.push(step);
      if (this.past.length > 100) this.past.shift();
    }
    step.at = now;
    for (const [id, op] of change.nodes ?? []) step.nodes.set(id, { before: step.nodes.has(id) ? step.nodes.get(id)!.before : op.before, after: op.after });
    for (const [id, op] of change.edges ?? []) step.edges.set(id, { before: step.edges.has(id) ? step.edges.get(id)!.before : op.before, after: op.after });
  }

  undo(): Step<N, E> | undefined {
    const step = this.past.pop();
    if (step) this.future.push(step);
    return step;
  }

  redo(): Step<N, E> | undefined {
    const step = this.future.pop();
    if (step) this.past.push({ ...step, tag: undefined });
    return step;
  }

  clear() {
    this.past = [];
    this.future = [];
  }
}

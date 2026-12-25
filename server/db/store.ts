/* Repository layer: maps the frontend entity shapes in src/types/strata.ts onto SQLite rows. */
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { Change, CollectionMap, CollectionName } from '../../src/types/strata';
import type { Db } from './client';
import * as s from './schema';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

/** Drop null/undefined values and internal columns so entities match the frontend types. */
export function clean<T>(row: Row, drop: string[] = []): T {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === null || v === undefined || k === 'sortOrder' || drop.includes(k)) continue;
    out[k] = v;
  }
  return out as T;
}

interface ChildDesc {
  table: SQLiteTable & Row;
  fk: string;
  key: string;
  toRow: (child: Row, parentId: string, idx: number) => Row;
  fromRow: (row: Row) => Row;
}

interface CollectionDesc {
  table: SQLiteTable & Row;
  /** New items sort before existing ones (boards that show newest first). */
  prepend?: boolean;
  toRow: (item: Row) => Row;
  fromRow: (row: Row) => Row;
  children?: ChildDesc[];
  extraDrop?: string[];
}

const pick = (item: Row, keys: string[]) => {
  const out: Row = {};
  for (const k of keys) out[k] = item[k] ?? null;
  return out;
};

const suggestionChild = (): ChildDesc => ({
  table: s.docSuggestions as any,
  fk: 'docId',
  key: 'suggestions',
  toRow: (c, docId, idx) => ({
    ...pick(c, ['id', 'author', 'createdAt', 'beforeText', 'afterText', 'reason', 'status']),
    docId,
    sortOrder: idx,
  }),
  fromRow: (r) => clean(r, ['docId']),
});

const DESCS: Record<CollectionName, CollectionDesc> = {
  projects: {
    table: s.projects as any,
    toRow: (p) =>
      pick(p, [
        'id',
        'name',
        'summary',
        'floorplanSlug',
        'floorplanUrl',
        'repoUrl',
        'repoPath',
        'repoManaged',
        'previewCommand',
        'milestones',
        'isOnboarding',
        'leadMemberId',
        'aiReviewEnabled',
        'maxConcurrentRuns',
        'access',
        'issueSync',
        'cloudMirror',
      ]),
    fromRow: (r) => clean(r),
  },
  boards: {
    table: s.canvasBoards as any,
    toRow: (b) => pick(b, ['id', 'projectId', 'name', 'scope', 'finalizedAt', 'finalizedHash']),
    fromRow: (r) => clean(r),
  },
  nodes: {
    table: s.canvasNodes as any,
    toRow: (n) =>
      pick(n, [
        'id',
        'projectId',
        'boardId',
        'title',
        'note',
        'kind',
        'authorId',
        'generatedByModel',
        'wireframeVariant',
        'fileMeta',
        'assetUrl',
        'status',
        'x',
        'y',
        'width',
        'height',
        'votes',
        'milestone',
      ]),
    fromRow: (r) => clean(r),
    children: [
      {
        table: s.canvasComments as any,
        fk: 'nodeId',
        key: 'comments',
        toRow: (c, nodeId, idx) => ({ ...pick(c, ['id', 'authorId', 'authorName', 'text', 'attachments']), nodeId, sortOrder: idx }),
        fromRow: (r) => clean(r, ['nodeId']),
      },
    ],
  },
  edges: {
    table: s.canvasEdges as any,
    toRow: (e) => ({ id: e.id, projectId: e.projectId, boardId: e.boardId, fromId: e.from, toId: e.to }),
    fromRow: (r) => ({ id: r.id, projectId: r.projectId, boardId: r.boardId, from: r.fromId, to: r.toId }),
  },
  roomMessages: {
    table: s.canvasRoomMessages as any,
    toRow: (m) =>
      pick(m, ['id', 'projectId', 'boardId', 'senderName', 'senderType', 'modelId', 'timestamp', 'text', 'replyTo', 'attachments', 'createdNodeId', 'status', 'suggestedCard']),
    fromRow: (r) => clean(r),
  },
  files: {
    table: s.driveFiles as any,
    prepend: true,
    toRow: (f) =>
      pick(f, [
        'id',
        'projectId',
        'parentId',
        'name',
        'kind',
        'sizeLabel',
        'updatedAt',
        'updatedBy',
        'syncState',
        'previewText',
        'size',
        'mimeType',
        'storagePath',
        'remoteId',
        'remoteModified',
        'localModified',
      ]),
    // parentId null is meaningful (root folder), so restore it after clean().
    fromRow: (r) => ({ ...clean<Row>(r), parentId: r.parentId ?? null }),
  },
  connectors: {
    table: s.connectors as any,
    toRow: (c) => pick(c, ['id', 'name', 'category', 'status', 'detail', 'kind', 'url', 'tools']),
    fromRow: (r) => clean(r),
  },
  threads: {
    table: s.agentThreads as any,
    prepend: true,
    toRow: (t) =>
      pick(t, ['id', 'projectId', 'title', 'runnerId', 'reasoning', 'linkedTaskId', 'branch', 'worktreePath', 'status', 'updatedAt']),
    fromRow: (r) => clean(r),
    children: [
      {
        table: s.chatMessages as any,
        fk: 'threadId',
        key: 'messages',
        toRow: (m, threadId, idx) => ({
          ...pick(m, [
            'id',
            'role',
            'senderName',
            'senderHandle',
            'runnerId',
            'timestamp',
            'text',
            'attachments',
            'linkedTaskId',
            'filesTouched',
            'question',
            'quotaWarning',
            'streaming',
            'simulated',
          ]),
          threadId,
          sortOrder: idx,
        }),
        fromRow: (r) => clean(r, ['threadId']),
      },
    ],
  },
  channels: {
    table: s.humanChannels as any,
    prepend: true,
    toRow: (ch) => pick(ch, ['id', 'projectId', 'name', 'topic', 'updatedAt']),
    fromRow: (r) => clean(r),
    children: [
      {
        table: s.humanMessages as any,
        fk: 'channelId',
        key: 'messages',
        toRow: (m, channelId, idx) => ({
          ...pick(m, [
            'id',
            'role',
            'senderId',
            'senderName',
            'senderHandle',
            'runnerId',
            'timestamp',
            'text',
            'attachments',
            'mentions',
            'byDelegateFor',
            'linkedTaskId',
            'linkedContextId',
            'streaming',
          ]),
          channelId,
          sortOrder: idx,
        }),
        fromRow: (r) => clean(r, ['channelId']),
      },
    ],
  },
  contextDocs: {
    table: s.contextDocs as any,
    toRow: (d) => pick(d, ['id', 'projectId', 'section', 'title', 'updatedAt', 'updatedBy', 'summary', 'blocks', 'sourceBoardId']),
    fromRow: (r) => clean(r),
    children: [
      suggestionChild(),
      {
        table: s.docComments as any,
        fk: 'docId',
        key: 'comments',
        toRow: (c, docId, idx) => ({
          ...pick(c, ['id', 'author', 'timestamp', 'quote', 'body', 'resolved']),
          resolved: !!c.resolved,
          docId,
          sortOrder: idx,
        }),
        fromRow: (r) => clean(r, ['docId']),
      },
    ],
  },
  blueprints: {
    table: s.blueprints as any,
    toRow: (b) =>
      pick(b, ['id', 'projectId', 'category', 'title', 'updatedAt', 'summary', 'files', 'body', 'mermaidDiagram', 'sourceBoardId', 'parentId']),
    fromRow: (r) => clean(r),
    children: [suggestionChild()],
  },
  tasks: {
    table: s.tasks as any,
    prepend: true,
    toRow: (t) =>
      pick(t, [
        'id',
        'projectId',
        'title',
        'milestone',
        'status',
        'assigneeId',
        'dueDate',
        'runnerId',
        'reasoning',
        'description',
        'checklist',
        'comments',
        'linkedContextId',
        'linkedBlueprintId',
        'sourceBoardId',
        'generatedHash',
        'blockedQuestion',
        'reviewerId',
        'askBeforeResume',
        'sendTarget',
        'autoResumes',
        'heldRun',
        'branch',
        'pr',
        'handoffNote',
        'aiReview',
        'blockedBy',
        'autoRun',
        'githubIssue',
        'startWeek',
        'durationWeeks',
      ]),
    fromRow: (r) => clean(r),
  },
  feedback: {
    table: s.feedbackItems as any,
    prepend: true,
    toRow: (f) =>
      pick(f, ['id', 'projectId', 'reporter', 'createdAt', 'status', 'content', 'quote', 'themeId', 'linkedTaskId']),
    fromRow: (r) => clean(r),
  },
  themes: {
    table: s.feedbackThemes as any,
    toRow: (t) => pick(t, ['id', 'projectId', 'title', 'brief', 'status', 'quotes', 'linkedTaskId']),
    fromRow: (r) => clean(r),
  },
  inbox: {
    table: s.inboxItems as any,
    prepend: true,
    toRow: (i) =>
      pick(i, [
        'id',
        'projectId',
        'recipientId',
        'kind',
        'title',
        'body',
        'taskId',
        'threadId',
        'messageId',
        'channelId',
        'boardId',
        'contextId',
        'senderId',
        'senderName',
        'createdAt',
        'readAt',
        'doneAt',
        'doneBy',
        'aiAnswer',
        'aiMeta',
      ]),
    fromRow: (r) => clean(r),
  },
};

export const COLLECTIONS = Object.keys(DESCS) as CollectionName[];
export const isCollection = (name: string): name is CollectionName => name in DESCS;

/** Fields that live only on the server and are never sent to browsers. */
const SERVER_ONLY: Partial<Record<CollectionName, string[]>> = { threads: ['worktreePath'] };

// Strictly increasing: a wrapping per-ms counter reordered rows written in the same millisecond.
let lastOrder = 0;
const nextOrder = () => (lastOrder = Math.max(lastOrder + 1, Date.now() * 10));

export class Store {
  constructor(readonly db: Db) {}

  private async loadRows(name: CollectionName, ids?: string[]): Promise<Row[]> {
    const d = DESCS[name];
    const q = this.db.select().from(d.table as any);
    const rows: Row[] = ids
      ? await q.where(inArray((d.table as any).id, ids)).orderBy(asc((d.table as any).sortOrder))
      : await q.orderBy(asc((d.table as any).sortOrder));
    if (!rows.length) return [];
    const items = rows.map((r) => d.fromRow(r));
    for (const child of d.children ?? []) {
      const parentIds = rows.map((r) => r.id as string);
      const childRows: Row[] = await this.db
        .select()
        .from(child.table as any)
        .where(inArray(child.table[child.fk], parentIds))
        .orderBy(asc(child.table.sortOrder));
      const grouped = new Map<string, Row[]>();
      for (const cr of childRows) {
        const list = grouped.get(cr[child.fk]) ?? [];
        list.push(child.fromRow(cr));
        grouped.set(cr[child.fk], list);
      }
      items.forEach((it) => (it[child.key] = grouped.get(it.id) ?? []));
    }
    return items;
  }

  /** Load a collection as sent to browsers. */
  async all<K extends CollectionName>(name: K): Promise<CollectionMap[K][]> {
    const drop = SERVER_ONLY[name] ?? [];
    const rows = await this.loadRows(name);
    return rows.map((r) => (drop.length ? clean(r, drop) : r)) as CollectionMap[K][];
  }

  /** Load a collection including server-only fields (never send directly to browsers). */
  async allInternal<K extends CollectionName>(name: K): Promise<(CollectionMap[K] & Row)[]> {
    return (await this.loadRows(name)) as (CollectionMap[K] & Row)[];
  }

  /** Load one entity, including server-only fields. */
  async get<K extends CollectionName>(name: K, id: string): Promise<(CollectionMap[K] & Row) | undefined> {
    const [row] = await this.loadRows(name, [id]);
    return row as (CollectionMap[K] & Row) | undefined;
  }

  async save<K extends CollectionName>(name: K, item: CollectionMap[K] | Row): Promise<void> {
    const d = DESCS[name];
    const entity = item as Row;
    const row = d.toRow(entity);
    // Keep server-only columns when a browser sends the entity back without them,
    // while allowing internal server callers to explicitly clear them (e.g. `{ ...t, worktreePath: undefined }`).
    for (const k of SERVER_ONLY[name] ?? []) if (row[k] === null && !(k in entity)) delete row[k];
    const { id: _id, ...updateSet } = row;
    const stmts: any[] = [
      this.db
        .insert(d.table as any)
        .values({ ...row, sortOrder: d.prepend ? -nextOrder() : nextOrder() })
        .onConflictDoUpdate({ target: (d.table as any).id, set: updateSet }),
    ];
    for (const child of d.children ?? []) {
      const list: Row[] = Array.isArray(entity[child.key]) ? entity[child.key] : [];
      stmts.push(this.db.delete(child.table as any).where(eq(child.table[child.fk], entity.id)));
      list.forEach((c, idx) => {
        stmts.push(this.db.insert(child.table as any).values(child.toRow(c, entity.id, idx)));
      });
    }
    await this.db.batch(stmts as [any, ...any[]]);
  }

  async remove(name: CollectionName, id: string): Promise<void> {
    const d = DESCS[name];
    const stmts: any[] = [this.db.delete(d.table as any).where(eq((d.table as any).id, id))];
    for (const child of d.children ?? []) {
      stmts.push(this.db.delete(child.table as any).where(eq(child.table[child.fk], id)));
    }
    await this.db.batch(stmts as [any, ...any[]]);
  }

  /** Strip server-only fields before sending an entity over HTTP or WebSocket. */
  stripServerOnly<K extends CollectionName>(name: K, item: CollectionMap[K] | Row): CollectionMap[K] {
    const drop = SERVER_ONLY[name] ?? [];
    return (drop.length ? clean(item as Row, drop) : item) as CollectionMap[K];
  }

  /** Insert a single child row without deleting or rewriting sibling rows. */
  async appendChild<K extends CollectionName>(
    collection: K,
    parentId: string,
    childKey: string,
    item: Row,
    parentPatch?: Row
  ): Promise<void> {
    const d = DESCS[collection];
    const child = d.children?.find((c) => c.key === childKey);
    if (!child) throw new Error(`Unknown child "${childKey}" on collection "${collection}"`);
    const stmts: any[] = [
      this.db
        .insert(child.table as any)
        .values(child.toRow(item, parentId, nextOrder()))
        .onConflictDoNothing(),
    ];
    if (parentPatch && Object.keys(parentPatch).length > 0) {
      const full = d.toRow(parentPatch);
      const patchSet: Row = {};
      for (const k of Object.keys(parentPatch)) {
        if (k in full && k !== 'id') patchSet[k] = full[k];
      }
      if (Object.keys(patchSet).length > 0) {
        stmts.push(this.db.update(d.table as any).set(patchSet).where(eq((d.table as any).id, parentId)));
      }
    }
    await this.db.batch(stmts as [any, ...any[]]);
  }

  /** Update a single child row in place without touching sibling rows or sortOrder. */
  async updateChild<K extends CollectionName>(
    collection: K,
    parentId: string,
    childKey: string,
    childId: string,
    item: Row,
    parentPatch?: Row
  ): Promise<void> {
    const d = DESCS[collection];
    const child = d.children?.find((c) => c.key === childKey);
    if (!child) throw new Error(`Unknown child "${childKey}" on collection "${collection}"`);
    const row = child.toRow({ ...item, id: childId }, parentId, 0);
    delete row.id;
    delete row.sortOrder;
    delete row[child.fk];
    const stmts: any[] = [
      this.db
        .update(child.table as any)
        .set(row)
        .where(and(eq(child.table.id, childId), eq(child.table[child.fk], parentId))),
    ];
    if (parentPatch && Object.keys(parentPatch).length > 0) {
      const full = d.toRow(parentPatch);
      const patchSet: Row = {};
      for (const k of Object.keys(parentPatch)) {
        if (k in full && k !== 'id') patchSet[k] = full[k];
      }
      if (Object.keys(patchSet).length > 0) {
        stmts.push(this.db.update(d.table as any).set(patchSet).where(eq((d.table as any).id, parentId)));
      }
    }
    await this.db.batch(stmts as [any, ...any[]]);
  }

  /** Apply a list of changes in order and return them with server-only fields stripped. */
  async apply(changes: Change[]): Promise<Change[]> {
    const out: Change[] = [];
    for (const ch of changes) {
      if (ch.op === 'upsert') {
        await this.save(ch.collection, ch.item as Row);
        const drop = SERVER_ONLY[ch.collection] ?? [];
        out.push(drop.length ? { ...ch, item: clean(ch.item as Row, drop) } : ch);
      } else {
        await this.remove(ch.collection, ch.id);
        out.push(ch);
      }
    }
    return out;
  }

  async getSetting<T>(key: string): Promise<T | undefined> {
    const [row] = await this.db.select().from(s.settings).where(eq(s.settings.key, key));
    return row ? (row.value as T) : undefined;
  }

  async setSetting(key: string, value: unknown): Promise<void> {
    await this.db
      .insert(s.settings)
      .values({ key, value })
      .onConflictDoUpdate({ target: s.settings.key, set: { value } });
  }
}

export const upsert = <K extends CollectionName>(collection: K, item: CollectionMap[K] | Row): Change => ({
  collection,
  op: 'upsert',
  item: item as { id: string },
});
export const del = (collection: CollectionName, id: string): Change => ({ collection, op: 'delete', id });

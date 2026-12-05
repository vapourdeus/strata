import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MEMBERS } from './members';
import { RUNNERS } from './runners';
import type {
  AgentModelId,
  AgentRunner,
  AgentRunnerStatus,
  Change,
  CollectionMap,
  CollectionName,
  Member,
  MemberId,
  WorkspaceSnapshot,
} from '../types/strata';
import { api, clientId, wsUrl } from './api';

export type Collections = { [K in CollectionName]: CollectionMap[K][] };
export type Updater<T> = T[] | ((prev: T[]) => T[]);
export interface Cursor {
  clientId: string;
  name: string;
  x: number;
  y: number;
}
export type SyncStatus = 'loading' | 'live' | 'offline';

/** Collections the server orders newest first. */
const PREPEND: CollectionName[] = ['files', 'threads', 'tasks', 'feedback'];

const EMPTY: Collections = {
  projects: [],
  boards: [],
  nodes: [],
  edges: [],
  roomMessages: [],
  files: [],
  connectors: [],
  threads: [],
  contextDocs: [],
  blueprints: [],
  tasks: [],
  feedback: [],
  themes: [],
};

export function applyChanges(cols: Collections, changes: Change[]): Collections {
  if (!changes.length) return cols;
  const next = { ...cols } as Record<CollectionName, { id: string }[]>;
  for (const ch of changes) {
    const list = next[ch.collection];
    if (!list) continue;
    if (ch.op === 'delete') {
      next[ch.collection] = list.filter((x) => x.id !== ch.id);
      continue;
    }
    const idx = list.findIndex((x) => x.id === ch.item.id);
    if (idx >= 0) {
      const copy = list.slice();
      copy[idx] = ch.item;
      next[ch.collection] = copy;
    } else next[ch.collection] = PREPEND.includes(ch.collection) ? [ch.item, ...list] : [...list, ch.item];
  }
  return next as Collections;
}

/**
 * Live workspace state. Reads the snapshot from the server, applies broadcast changes from other
 * tabs and agents, and persists local edits (debounced per item, so drags stay smooth).
 */
export function useWorkspace(projectId: string, boardId: string | undefined, onNotice: (text: string) => void) {
  const [cols, setCols] = useState<Collections>(EMPTY);
  const colsRef = useRef(cols);
  const [status, setStatus] = useState<SyncStatus>('loading');
  const statusRef = useRef<SyncStatus>('loading');
  const [members, setMembers] = useState<Record<MemberId, Member>>(MEMBERS);
  const [runners, setRunners] = useState<Record<AgentModelId, AgentRunner & Partial<AgentRunnerStatus>>>(RUNNERS);
  const [onboardingComplete, setOnboardingComplete] = useState<boolean | null>(null);
  const [cursors, setCursors] = useState<Cursor[]>([]);
  const socketRef = useRef<WebSocket | null>(null);
  const pending = useRef(new Map<string, { timer: ReturnType<typeof setTimeout>; run: () => void }>());
  const noticeRef = useRef(onNotice);
  noticeRef.current = onNotice;

  const replace = useCallback((next: Collections) => {
    colsRef.current = next;
    setCols(next);
  }, []);

  const apply = useCallback((changes: Change[] | undefined) => {
    if (changes?.length) replace(applyChanges(colsRef.current, changes));
  }, [replace]);

  const load = useCallback(async () => {
    try {
      const snap = await api<WorkspaceSnapshot>('/api/workspace');
      const next = {} as Record<CollectionName, unknown[]>;
      for (const k of Object.keys(EMPTY) as CollectionName[]) next[k] = snap[k] ?? [];
      replace(next as Collections);
      if (snap.members?.length) setMembers(Object.fromEntries(snap.members.map((m) => [m.id, m])) as Record<MemberId, Member>);
      if (snap.runners?.length) setRunners(Object.fromEntries(snap.runners.map((r) => [r.id, r])) as Record<AgentModelId, AgentRunnerStatus>);
      setOnboardingComplete(!!snap.onboardingComplete);
      statusRef.current = 'live';
      setStatus('live');
    } catch {
      if (statusRef.current !== 'live') {
        statusRef.current = 'offline';
        setStatus('offline');
        setOnboardingComplete(false);
      }
    }
  }, [replace]);

  useEffect(() => {
    void load();
  }, [load]);

  // A model picked in any ModelMenu updates every runner label at once.
  useEffect(() => {
    const onRunners = (e: Event) => {
      const list = (e as CustomEvent<AgentRunnerStatus[]>).detail;
      if (list?.length) setRunners(Object.fromEntries(list.map((r) => [r.id, r])) as Record<AgentModelId, AgentRunnerStatus>);
    };
    window.addEventListener('strata:runners', onRunners);
    return () => window.removeEventListener('strata:runners', onRunners);
  }, []);

  // One socket per tab; it moves to the active canvas board so presence stays scoped.
  useEffect(() => {
    if (status !== 'live') return;
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    const path = boardId
      ? `/ws/canvas/${encodeURIComponent(projectId)}/${encodeURIComponent(boardId)}?client=${clientId}`
      : `/ws?client=${clientId}`;
    const connect = () => {
      const ws = new WebSocket(wsUrl(path));
      socketRef.current = ws;
      ws.onopen = () => {
        if (attempts > 0) void load();
        attempts = 0;
      };
      ws.onmessage = (ev) => {
        let msg: { type: string; changes?: Change[]; origin?: string; cursors?: Cursor[]; boardId?: string; text?: string };
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if (msg.type === 'changes' && msg.origin !== clientId) apply(msg.changes);
        else if (msg.type === 'presence' && msg.boardId === boardId) setCursors((msg.cursors ?? []).filter((c) => c.clientId !== clientId));
        else if (msg.type === 'notice' && msg.text) noticeRef.current(msg.text);
      };
      ws.onclose = () => {
        if (socketRef.current === ws) socketRef.current = null;
        if (closed) return;
        attempts++;
        retry = setTimeout(connect, Math.min(10_000, 500 * 2 ** attempts));
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      socketRef.current?.close();
      socketRef.current = null;
      setCursors([]);
    };
  }, [status, projectId, boardId, apply, load]);

  const persist = useCallback((name: CollectionName, item: { id: string } | null, id: string) => {
    if (statusRef.current !== 'live') return;
    const key = `${name}:${id}`;
    const prior = pending.current.get(key);
    if (prior) clearTimeout(prior.timer);
    const run = () => {
      pending.current.delete(key);
      const path = `/api/collections/${name}/${encodeURIComponent(id)}`;
      const req = item ? api(path, { method: 'PUT', json: item }) : api(path, { method: 'DELETE' });
      req.catch((e: Error) => noticeRef.current(`Could not save: ${e.message}`));
    };
    pending.current.set(key, { timer: setTimeout(run, item ? 250 : 0), run });
  }, []);

  /** setState-compatible setter that also persists whatever items changed. */
  const update = useCallback(
    <K extends CollectionName>(name: K, updater: Updater<CollectionMap[K]>) => {
      const prev = colsRef.current[name];
      const next = typeof updater === 'function' ? updater(prev) : updater;
      if (next === prev) return;
      replace({ ...colsRef.current, [name]: next });
      const before = new Map(prev.map((x) => [x.id, x]));
      for (const item of next) {
        if (before.get(item.id) !== item) persist(name, item, item.id);
        before.delete(item.id);
      }
      for (const id of before.keys()) persist(name, null, id);
    },
    [persist, replace]
  );

  const setters = useMemo(() => {
    const make = <K extends CollectionName>(name: K) => (u: Updater<CollectionMap[K]>) => update(name, u);
    return {
      setProjects: make('projects'),
      setBoards: make('boards'),
      setNodes: make('nodes'),
      setEdges: make('edges'),
      setRoomMessages: make('roomMessages'),
      setFiles: make('files'),
      setConnectors: make('connectors'),
      setThreads: make('threads'),
      setContextDocs: make('contextDocs'),
      setBlueprints: make('blueprints'),
      setTasks: make('tasks'),
      setFeedback: make('feedback'),
    };
  }, [update]);

  const lastCursor = useRef(0);
  const sendCursor = useCallback((x: number, y: number, name: string) => {
    const now = Date.now();
    if (now - lastCursor.current < 50) return;
    lastCursor.current = now;
    const ws = socketRef.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'cursor', x: Math.round(x), y: Math.round(y), name }));
  }, []);

  const refreshRunners = useCallback(async () => {
    try {
      const list = await api<AgentRunnerStatus[]>('/api/runners');
      setRunners(Object.fromEntries(list.map((r) => [r.id, r])) as Record<AgentModelId, AgentRunnerStatus>);
    } catch {
      /* offline */
    }
  }, []);

  return {
    cols,
    status,
    live: status === 'live',
    members,
    runners,
    onboardingComplete,
    setOnboardingComplete,
    cursors,
    apply,
    reload: load,
    refreshRunners,
    sendCursor,
    ...setters,
  };
}

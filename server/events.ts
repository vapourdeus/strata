import type { Change } from '../src/types/strata';

export interface Socket {
  send(data: string): void;
  close?(code?: number, reason?: string): void;
  readonly readyState: number;
}

export interface Presence {
  clientId: string;
  name: string;
  x: number;
  y: number;
  at: number;
}

interface Client {
  socket: Socket;
  clientId: string;
  projectId?: string;
  boardId?: string;
  name?: string;
  userId?: string;
  role?: string;
  memberId?: string;
}

type ProjectAccessEntry = { memberId: string; role: 'editor' | 'viewer' };

export type ServerEvent =
  | { type: 'changes'; changes: Change[]; origin?: string }
  | { type: 'presence'; boardId: string; cursors: Presence[]; here: { clientId: string; name: string }[] }
  | { type: 'typing'; boardId: string; clientId: string; name: string }
  | { type: 'hello'; clientId: string }
  | { type: 'notice'; text: string };

/**
 * Broadcast hub. Every socket receives workspace changes; cursor presence only goes to
 * sockets on the same canvas board.
 */
export class Hub {
  private clients = new Set<Client>();
  private cursors = new Map<string, Map<string, Presence>>();
  private projectAccess = new Map<string, ProjectAccessEntry[] | undefined>();
  /** Test hook: every broadcast is also recorded here. */
  readonly log: ServerEvent[] = [];

  setProjectAccess(projectId: string, access?: ProjectAccessEntry[]): void {
    this.projectAccess.set(projectId, access);
  }

  join(socket: Socket, clientId: string, projectId?: string, boardId?: string, userId?: string, role?: string, memberId?: string): Client {
    const client: Client = { socket, clientId, projectId, boardId, userId, role, memberId };
    this.clients.add(client);
    this.sendTo(client, { type: 'hello', clientId });
    if (boardId) this.sendTo(client, { type: 'presence', boardId, cursors: this.boardCursors(boardId), here: this.boardHere(boardId) });
    return client;
  }

  disconnectUser(userId: string): void {
    for (const c of [...this.clients]) {
      if (c.userId === userId) {
        try {
          c.socket.close?.(4001, 'Session ended');
        } catch {
          /* already closed */
        }
        this.leave(c);
      }
    }
  }

  leave(client: Client): void {
    this.clients.delete(client);
    if (client.boardId) {
      this.cursors.get(client.boardId)?.delete(client.clientId);
      this.broadcastPresence(client.boardId);
    }
  }

  get size(): number {
    return this.clients.size;
  }

  private sendTo(client: Client, event: ServerEvent) {
    if (client.socket.readyState !== 1) return;
    try {
      client.socket.send(JSON.stringify(event));
    } catch {
      /* socket closed mid-send */
    }
  }

  private canSeeChange(client: Client, ch: Change): boolean {
    if (!client.role || client.role === 'owner') return true;
    let projectId: string | undefined;
    if (ch.collection === 'projects') {
      projectId = ch.op === 'upsert' ? ch.item.id : ch.id;
    } else if (ch.op === 'upsert') {
      projectId = (ch.item as { projectId?: string }).projectId;
    }
    if (!projectId) return true;
    const access = this.projectAccess.get(projectId);
    if (access && access.length > 0) {
      return !!client.memberId && access.some((a) => a.memberId === client.memberId);
    }
    if (client.role === 'guest') return false;
    return true;
  }

  broadcast(changes: Change[], origin?: string): void {
    if (!changes.length) return;
    for (const ch of changes) {
      if (ch.collection === 'projects') {
        if (ch.op === 'upsert') {
          const item = ch.item as { id: string; access?: ProjectAccessEntry[] };
          this.projectAccess.set(item.id, item.access);
        } else {
          this.projectAccess.delete(ch.id);
        }
      }
    }
    const event: ServerEvent = { type: 'changes', changes, origin };
    this.log.push(event);
    if (this.log.length > 200) this.log.shift();
    for (const c of this.clients) {
      if (!c.role || c.role === 'owner') {
        this.sendTo(c, event);
      } else {
        const visible = changes.filter((ch) => this.canSeeChange(c, ch));
        if (visible.length) this.sendTo(c, { type: 'changes', changes: visible, origin });
      }
    }
  }

  notice(text: string): void {
    const event: ServerEvent = { type: 'notice', text };
    this.log.push(event);
    if (this.log.length > 200) this.log.shift();
    for (const c of this.clients) this.sendTo(c, event);
  }

  /** Everyone with this board open, named or not yet, one entry per person name. */
  private boardHere(boardId: string): { clientId: string; name: string }[] {
    const seen = new Map<string, { clientId: string; name: string }>();
    for (const c of this.clients) if (c.boardId === boardId && c.name && !seen.has(c.name)) seen.set(c.name, { clientId: c.clientId, name: c.name });
    return [...seen.values()];
  }

  private boardCursors(boardId: string): Presence[] {
    const now = Date.now();
    const map = this.cursors.get(boardId);
    if (!map) return [];
    for (const [id, p] of map) if (now - p.at > 30_000) map.delete(id);
    return [...map.values()];
  }

  updateCursor(client: Client, x: number, y: number, name: string): void {
    if (!client.boardId) return;
    const map = this.cursors.get(client.boardId) ?? new Map<string, Presence>();
    map.set(client.clientId, { clientId: client.clientId, name, x, y, at: Date.now() });
    this.cursors.set(client.boardId, map);
    this.broadcastPresence(client.boardId);
  }

  private broadcastPresence(boardId: string): void {
    const event: ServerEvent = { type: 'presence', boardId, cursors: this.boardCursors(boardId), here: this.boardHere(boardId) };
    for (const c of this.clients) if (c.boardId === boardId) this.sendTo(c, event);
  }

  /** Handle a raw client message. */
  receive(client: Client, raw: string): void {
    let msg: { type?: string; x?: number; y?: number; name?: string };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    const name = String(msg.name ?? 'Guest').slice(0, 40);
    if (msg.type === 'cursor' && typeof msg.x === 'number' && typeof msg.y === 'number') {
      client.name = name;
      this.updateCursor(client, msg.x, msg.y, name);
    } else if (msg.type === 'here' && client.boardId) {
      client.name = name;
      this.broadcastPresence(client.boardId);
    } else if (msg.type === 'typing' && client.boardId) {
      client.name = name;
      const event: ServerEvent = { type: 'typing', boardId: client.boardId, clientId: client.clientId, name };
      for (const c of this.clients) if (c.boardId === client.boardId && c !== client) this.sendTo(c, event);
    }
  }
}

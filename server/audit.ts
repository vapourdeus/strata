/* Audit log: records workspace mutations and authentication events, pruning beyond 50,000 rows and never storing secrets. */
import { and, desc, eq, lt, or, sql } from 'drizzle-orm';
import type { Store } from './db/store';
import { auditLog } from './db/schema';
import { uid } from './util';

export const AUDIT_MAX_ROWS = 50_000;

export interface AuditEntry {
  id: string;
  timestamp: number;
  actorId: string | null;
  actorName: string | null;
  action: string;
  collection: string | null;
  entityId: string | null;
  projectId: string | null;
  detail: string | null;
}

export interface AuditInput {
  id?: string;
  timestamp?: number;
  actorId?: string | null;
  actorName?: string | null;
  action: string;
  collection?: string | null;
  entityId?: string | null;
  projectId?: string | null;
  detail?: string | null;
}

export interface AuditQuery {
  projectId?: string;
  actor?: string;
  before?: number;
  limit?: number;
}

const SECRET_RE = /(?:password|passwd|secret|token|authorization|cookie|api[_-]?key|scrypt\$)\s*[:=]?\s*\S+/gi;

function sanitizeDetail(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(SECRET_RE, '[redacted]').trim().slice(0, 500);
  return cleaned || null;
}

/** Insert an audit row and prune oldest rows beyond AUDIT_MAX_ROWS. */
export async function recordAudit(store: Store, input: AuditInput): Promise<AuditEntry> {
  const row: AuditEntry = {
    id: input.id ?? uid('aud'),
    timestamp: input.timestamp ?? Date.now(),
    actorId: input.actorId ?? null,
    actorName: input.actorName ?? null,
    action: input.action,
    collection: input.collection ?? null,
    entityId: input.entityId ?? null,
    projectId: input.projectId ?? null,
    detail: sanitizeDetail(input.detail),
  };
  await store.db.insert(auditLog).values(row);

  const [countRow] = await store.db.select({ count: sql<number>`count(*)` }).from(auditLog);
  const total = Number(countRow?.count ?? 0);
  if (total > AUDIT_MAX_ROWS) {
    const excess = total - AUDIT_MAX_ROWS;
    await store.db.$client.execute({
      sql: `DELETE FROM audit_log WHERE id IN (SELECT id FROM audit_log ORDER BY timestamp ASC, id ASC LIMIT ?)`,
      args: [excess],
    });
  }
  return row;
}

/** Query audit rows newest-first with optional projectId, actor, before cursor, and limit filters. */
export async function queryAudit(store: Store, filters: AuditQuery = {}): Promise<AuditEntry[]> {
  const conditions = [];
  if (filters.projectId) {
    conditions.push(eq(auditLog.projectId, filters.projectId));
  }
  if (filters.actor) {
    conditions.push(or(eq(auditLog.actorId, filters.actor), eq(auditLog.actorName, filters.actor)));
  }
  if (typeof filters.before === 'number' && Number.isFinite(filters.before)) {
    conditions.push(lt(auditLog.timestamp, filters.before));
  }
  const limit = Math.max(1, Math.min(200, Math.floor(filters.limit ?? 50)));
  const q = store.db.select().from(auditLog);
  const rows = conditions.length
    ? await q.where(and(...conditions)).orderBy(desc(auditLog.timestamp), desc(auditLog.id)).limit(limit)
    : await q.orderBy(desc(auditLog.timestamp), desc(auditLog.id)).limit(limit);
  return rows;
}

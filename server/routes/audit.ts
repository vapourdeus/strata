/* Owner-only audit log query, digest test-send, and two-way GitHub issues sync routes. */
import { Hono } from 'hono';
import { z } from 'zod';
import type { InboxItem } from '../../src/types/strata';
import { requireOwner } from '../access/routes';
import { queryAudit } from '../audit';
import type { AppContext } from '../context';
import { syncProjectIssues } from '../integrations/issueSync';
import { buildDigestEmail } from '../notify/digest';

export function auditRoutes(ctx: AppContext) {
  const app = new Hono();

  /** Owner-only audit log query with optional projectId, actor, before cursor, and limit. */
  app.get('/audit', async (c) => {
    if (!requireOwner(c)) return c.json({ error: 'Only the owner can view the audit log' }, 403);
    const projectId = c.req.query('projectId') || undefined;
    const actor = c.req.query('actor') || undefined;
    const beforeRaw = c.req.query('before');
    const limitRaw = c.req.query('limit');
    const before = beforeRaw ? Number(beforeRaw) : undefined;
    const limit = limitRaw ? Number(limitRaw) : undefined;
    const items = await queryAudit(ctx.store, {
      projectId,
      actor,
      before: Number.isFinite(before) ? before : undefined,
      limit: Number.isFinite(limit) ? limit : undefined,
    });
    return c.json({ items });
  });

  /** Owner-only test send for the inbox email digest. */
  app.post('/inbox/digest/test', async (c) => {
    const owner = requireOwner(c);
    if (!owner) return c.json({ error: 'Only the owner can send a test digest' }, 403);
    const body = z
      .object({ to: z.string().email().optional() })
      .safeParse(await c.req.json().catch(() => ({})));
    const to = (body.success ? body.data.to : undefined) ?? owner.email;
    if (!to) return c.json({ error: 'Enter an email address' }, 400);
    const mailView = await ctx.mail.view().catch(() => null);
    if (!mailView?.configured) return c.json({ ok: false, error: 'Set up email in Settings first' }, 400);

    const allInbox = await ctx.store.all('inbox');
    const unread = allInbox.filter((i) => i.recipientId === owner.memberId && !i.readAt && !i.doneAt);
    const items: InboxItem[] = unread.length
      ? unread
      : [
          {
            id: 'digest-sample',
            projectId: '',
            recipientId: owner.memberId ?? 'owner',
            kind: 'note',
            title: 'Sample digest notification from Strata',
            body: 'Unread mentions, agent questions, and reviews appear here.',
            createdAt: Date.now(),
          },
        ];

    const email = buildDigestEmail(owner.name || 'Owner', items);
    try {
      await ctx.mail.send({ to, ...email });
      return c.json({ ok: true, to, count: items.length });
    } catch (e) {
      return c.json({ ok: false, error: `The mail server said: ${(e as Error).message.slice(0, 200)}` }, 400);
    }
  });

  /** Two-way GitHub issues sync for a project. */
  app.post('/projects/:projectId/issues/sync', async (c) => {
    const res = await syncProjectIssues(ctx, c.req.param('projectId'), c.req.header('x-strata-client'));
    if (!res.ok) return c.json({ error: res.error }, res.status);
    return c.json(res);
  });

  return app;
}

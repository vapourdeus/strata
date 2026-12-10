import { Hono } from 'hono';
import { z } from 'zod';
import type { Change, ConnectorItem } from '../../src/types/strata';
import { INITIAL_CONNECTORS } from '../../src/data/mockData';
import { commit, type AppContext } from '../context';
import { del, upsert } from '../db/store';
import { requireOwner } from '../access/routes';
import { COMPOSIO_APPS, ComposioBridge } from '../integrations/composio';
import { McpClient } from '../integrations/mcpClient';
import { approveTaskMerge, CONFLICT_RESUME_PROMPT, syncProjectPullRequests } from '../integrations/repoFlow';
import { actorId } from '../inbox';
import { resumeAgent } from './threads';
import { uid } from '../util';

const NATIVE: Record<string, { provider: 'github' | 'google' | 'microsoft'; detail: string }> = {
  'conn-github': { provider: 'github', detail: 'Syncs branches, pull requests, CI checks and direct merges (native adapter)' },
  'conn-gdrive': { provider: 'google', detail: 'Two-way folder mirror for Files via Drive API v3 delta sync' },
  'conn-sharepoint': { provider: 'microsoft', detail: 'Two-way document library mirror via Microsoft Graph delta' },
};

/** A key in .env wins; otherwise the one the owner pasted in Connectors. */
async function composioKey(ctx: AppContext): Promise<{ key?: string; fromEnv: boolean }> {
  if (ctx.config.env.COMPOSIO_API_KEY) return { key: ctx.config.env.COMPOSIO_API_KEY, fromEnv: true };
  return { key: (await ctx.auth.credential('composio'))?.accessToken ?? undefined, fromEnv: false };
}

/** Keep built-in connectors present on fresh installs and in step with real credentials (status is never just a toggle). */
export async function refreshNativeConnectors(ctx: AppContext): Promise<void> {
  const status = await ctx.auth.status();
  const existing = await ctx.store.all('connectors');
  const existingIds = new Set(existing.map((r) => r.id));
  const changes: Change[] = [];
  const rows: ConnectorItem[] = [...existing];
  // Fresh installs skip sample seeding, so ensure the built-in connector catalog always exists.
  for (const base of INITIAL_CONNECTORS) {
    if (!existingIds.has(base.id)) {
      const seeded: ConnectorItem = {
        ...base,
        status: base.id === 'conn-mcp' ? 'connected' : 'available',
        kind: base.category === 'MCP' ? 'mcp' : base.category === 'Bridge' ? 'composio' : 'native',
      };
      rows.push(seeded);
      changes.push(upsert('connectors', seeded));
    }
  }
  for (const row of rows) {
    let next: ConnectorItem | undefined;
    const native = NATIVE[row.id];
    if (native) {
      const s = status.find((p) => p.key === native.provider)!;
      // A Google Drive or OneDrive folder on this computer works without signing in.
      const ready = s.connected || !!s.syncFolder;
      next = { ...row, kind: 'native', status: ready ? 'connected' : 'available', detail: s.syncFolder && !s.connected ? s.detail : s.connected ? `${native.detail}. ${s.detail}.` : `${native.detail}. ${s.detail}` };
    } else if (row.id === 'conn-composio') {
      const { key, fromEnv } = await composioKey(ctx);
      next = {
        ...row,
        kind: 'composio',
        status: key ? 'connected' : 'available',
        detail: key ? `Composio bridge active${fromEnv ? ' via COMPOSIO_API_KEY' : ''}` : 'Optional: add a Composio API key for 1-click OAuth to 250+ SaaS apps',
      };
    }
    if (next && (next.status !== row.status || next.detail !== row.detail || next.kind !== row.kind)) {
      const idx = changes.findIndex((ch) => ch.op === 'upsert' && ch.collection === 'connectors' && ch.item.id === next!.id);
      if (idx >= 0) changes[idx] = upsert('connectors', next);
      else changes.push(upsert('connectors', next));
    }
  }
  if (changes.length) await commit(ctx, changes);
}

export function connectorRoutes(ctx: AppContext) {
  const app = new Hono();

  /** Add an open-source MCP server by URL: handshake, list its tools, save it. */
  app.post('/connectors/mcp', async (c) => {
    if (!requireOwner(c)) return c.json({ error: 'Only the workspace owner can add MCP servers' }, 403);
    const body = z.object({ url: z.string().url().max(500), name: z.string().max(60).optional(), token: z.string().max(500).optional() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Enter a valid MCP server URL' }, 400);
    const parsedUrl = new URL(body.data.url);
    const host = parsedUrl.hostname.toLowerCase();
    if (
      (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') ||
      host === '169.254.169.254' ||
      host === 'metadata.google.internal' ||
      host === 'metadata.goog' ||
      host.startsWith('169.254.')
    ) {
      return c.json({ error: 'This MCP server address is not allowed' }, 400);
    }
    const headers: Record<string, string> = body.data.token ? { authorization: `Bearer ${body.data.token}` } : {};
    let connector: ConnectorItem;
    try {
      const client = new McpClient(body.data.url, ctx.fetch, headers);
      const info = await client.connect();
      const tools = await client.listTools();
      connector = {
        id: uid('mcp'),
        name: (body.data.name || info.name).slice(0, 40),
        category: 'MCP',
        status: 'connected',
        kind: 'mcp',
        url: body.data.url,
        tools: tools.map((t) => t.name).slice(0, 100),
        detail: `${tools.length} tool${tools.length === 1 ? '' : 's'} available at ${new URL(body.data.url).host}`,
      };
    } catch (e) {
      connector = {
        id: uid('mcp'),
        name: (body.data.name || new URL(body.data.url).host).slice(0, 40),
        category: 'MCP',
        status: 'available',
        kind: 'mcp',
        url: body.data.url,
        tools: [],
        detail: `Could not connect: ${(e as Error).message.slice(0, 120)}`,
      };
    }
    const changes = await commit(ctx, [upsert('connectors', connector)], c.req.header('x-strata-client'));
    return c.json({ connector, changes });
  });

  app.post('/connectors/:id/refresh', async (c) => {
    const row = (await ctx.store.get('connectors', c.req.param('id'))) as ConnectorItem | undefined;
    if (!row) return c.json({ error: 'Connector not found' }, 404);
    if (row.kind !== 'mcp' || !row.url) {
      await refreshNativeConnectors(ctx);
      return c.json({ connector: await ctx.store.get('connectors', row.id) });
    }
    let next: ConnectorItem;
    try {
      const client = new McpClient(row.url, ctx.fetch);
      await client.connect();
      const tools = await client.listTools();
      next = { ...row, status: 'connected', tools: tools.map((t) => t.name), detail: `${tools.length} tools available at ${new URL(row.url).host}` };
    } catch (e) {
      next = { ...row, status: 'available', detail: `Could not connect: ${(e as Error).message.slice(0, 120)}` };
    }
    const changes = await commit(ctx, [upsert('connectors', next)], c.req.header('x-strata-client'));
    return c.json({ connector: next, changes });
  });

  app.delete('/connectors/:id', async (c) => {
    const row = (await ctx.store.get('connectors', c.req.param('id'))) as ConnectorItem | undefined;
    if (!row || row.kind !== 'mcp') return c.json({ error: 'Only custom MCP connectors can be removed' }, 400);
    return c.json({ changes: await commit(ctx, [del('connectors', row.id)], c.req.header('x-strata-client')) });
  });

  /** Paste a Composio API key. It is checked against Composio before it is saved. */
  app.post('/connectors/composio/key', async (c) => {
    if (!requireOwner(c)) return c.json({ error: 'Only the workspace owner can add the Composio key' }, 403);
    if ((await composioKey(ctx)).fromEnv) return c.json({ error: 'COMPOSIO_API_KEY is set in .env. Change it there.' }, 409);
    const body = z.object({ apiKey: z.string().trim().min(8).max(500) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Paste your Composio API key' }, 400);
    try {
      await new ComposioBridge(body.data.apiKey, ctx.fetch).toolkits(1);
    } catch (e) {
      return c.json({ error: `Composio did not accept that key: ${(e as Error).message}` }, 400);
    }
    await ctx.auth.saveCredential('composio', { method: 'api-key', accessToken: body.data.apiKey, refreshToken: null, expiresAt: null, account: null });
    await refreshNativeConnectors(ctx);
    return c.json({ ok: true });
  });

  app.delete('/connectors/composio/key', async (c) => {
    if (!requireOwner(c)) return c.json({ error: 'Only the workspace owner can remove the Composio key' }, 403);
    await ctx.auth.disconnect('composio');
    await refreshNativeConnectors(ctx);
    return c.json({ ok: true });
  });

  /** GitHub, GitLab, Slack, Google Drive and more, connected through Composio's sign-in pages. */
  app.get('/connectors/composio/apps', async (c) => {
    const bridge = new ComposioBridge((await composioKey(ctx)).key, ctx.fetch);
    if (!bridge.enabled) return c.json({ enabled: false, apps: [] });
    try {
      const conns = await bridge.connections();
      const apps = COMPOSIO_APPS.map((a) => {
        const mine = conns.filter((x) => x.slug === a.slug);
        const status = mine.some((x) => x.status === 'ACTIVE') ? 'connected' : mine.some((x) => x.status === 'INITIATED' || x.status === 'INITIALIZING') ? 'pending' : 'available';
        return { ...a, status };
      });
      return c.json({ enabled: true, apps });
    } catch (e) {
      return c.json({ enabled: true, apps: [], error: (e as Error).message }, 502);
    }
  });

  app.post('/connectors/composio/apps/:slug/connect', async (c) => {
    if (!requireOwner(c)) return c.json({ error: 'Only the workspace owner can connect apps' }, 403);
    const slug = c.req.param('slug');
    if (!COMPOSIO_APPS.some((a) => a.slug === slug)) return c.json({ error: 'Unknown app' }, 404);
    try {
      const bridge = new ComposioBridge((await composioKey(ctx)).key, ctx.fetch);
      const link = await bridge.connectLink(slug, `${ctx.config.publicUrl}/?connected=${encodeURIComponent(slug)}`);
      return c.json({ url: link.url });
    } catch (e) {
      return c.json({ error: (e as Error).message }, 502);
    }
  });

  app.delete('/connectors/composio/apps/:slug', async (c) => {
    if (!requireOwner(c)) return c.json({ error: 'Only the workspace owner can disconnect apps' }, 403);
    try {
      const bridge = new ComposioBridge((await composioKey(ctx)).key, ctx.fetch);
      for (const conn of await bridge.connections()) if (conn.slug === c.req.param('slug')) await bridge.disconnect(conn.id);
      return c.json({ ok: true });
    } catch (e) {
      return c.json({ error: (e as Error).message }, 502);
    }
  });

  app.get('/connectors/composio/toolkits', async (c) => {
    const bridge = new ComposioBridge((await composioKey(ctx)).key, ctx.fetch);
    if (!bridge.enabled) return c.json({ enabled: false, toolkits: [] });
    try {
      return c.json({ enabled: true, toolkits: await bridge.toolkits() });
    } catch (e) {
      return c.json({ enabled: true, toolkits: [], error: (e as Error).message }, 502);
    }
  });

  /** Two-way GitHub PR sync: state, checks, approvals, review comments & conflict flags. */
  app.post('/projects/:projectId/github/sync', async (c) => {
    const res = await syncProjectPullRequests(ctx, c.req.param('projectId'), c.req.header('x-strata-client'));
    if (res.error) return c.json({ error: res.error, mode: res.status === 409 ? 'local' : undefined }, (res.status ?? 500) as 400 | 404 | 409 | 500);
    return c.json({ matched: res.matched, changes: res.changes });
  });

  /** Direct merge from the Tasks board (uses real GitHub API merge or real local git merge). */
  app.post('/tasks/:taskId/merge', async (c) => {
    const taskId = c.req.param('taskId');
    const me = await actorId(ctx, c);
    const origin = c.req.header('x-strata-client');
    const res = await approveTaskMerge(ctx, {
      taskId,
      actorId: me,
      origin,
      onConflictResume: async (t, actor) => {
        await resumeAgent(ctx, { taskId: t.id, actorId: actor, prompt: CONFLICT_RESUME_PROMPT, manual: true, origin });
      },
    });
    if (!res.ok) return c.json({ error: res.error, conflict: res.conflict, blocked: res.blocked, changes: res.changes ?? [] }, res.status);
    return c.json({ changes: res.changes, note: res.note, remote: res.remote });
  });

  return app;
}

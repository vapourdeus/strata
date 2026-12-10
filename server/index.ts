import net from 'node:net';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { WebSocketServer } from 'ws';
import { attachStatic, createApp } from './app';
import { attachTerminalSocket } from './routes/surfaces';
import { authorize, peerOfReq } from './access/routes';
import { parsePreviewIdFromPath, resolvePreviewTargetFromContext, stripStrataCookies } from './preview/manager';
import { loadDotEnv } from './config';
import { syncProjectPullRequests } from './integrations/repoFlow';
import { syncProjectIssues } from './integrations/issueSync';
import { runDigestTick } from './notify/digest';
import { startScheduleTimer } from './agents/scheduler';
import { uid } from './util';

loadDotEnv(process.cwd());

const { app, ctx } = await createApp();
// The built app is served here in production, and in development for people you share with
// (they never reach the Vite dev server).
attachStatic(app, path.resolve('dist'));

const server = serve({ fetch: app.fetch, port: ctx.config.port, hostname: process.env.HOST ?? '127.0.0.1' }, async (info) => {
  const mode = await ctx.access.mode();
  console.log(`[strata] server on http://${info.address}:${info.port} (mode: ${mode}, runners: ${ctx.config.runnerMode}, db: ${ctx.config.dbUrl})`);
  if (mode !== 'local') {
    const code = await ctx.access.ensureClaimCode();
    if (code) {
      console.log('[strata] This workspace has no owner yet. Open this link to create the owner account:');
      console.log(`[strata]   ${ctx.config.publicUrl}/claim?code=${code}`);
    }
    // If this workspace was previously saved for Tailscale sharing, restore its proxy/forwarder on boot.
    const addr = await ctx.address.info().catch(() => null);
    if (addr && addr.reach === 'tailscale' && !ctx.share.serverDeployment) {
      if (addr.url.startsWith('https://')) {
        void ctx.share.startTailscale().catch(() => undefined);
      } else if (addr.url.includes(`:${ctx.share.lanPort}`)) {
        void ctx.share.startLan().catch(() => undefined);
      }
    }
  }
});

/**
 * WebSocket sync:
 *   /ws                              workspace changes only
 *   /ws/canvas/:projectId/:boardId   workspace changes plus live cursors for that board
 */
const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', async (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const m = url.pathname.match(/^\/ws(?:\/canvas\/([^/]+)\/([^/]+))?\/?$/);
  const termMatch = url.pathname.match(/^\/ws\/terminal\/([^/]+)\/?$/);
  const previewPathMatch = parsePreviewIdFromPath(url.pathname);
  const previewFallbackId =
    !m && !termMatch && !previewPathMatch
      ? resolvePreviewTargetFromContext({
          pathname: url.pathname,
          referer: req.headers.referer,
          cookie: req.headers.cookie,
        })
      : null;
  const previewTargetId = previewPathMatch?.targetId ?? previewFallbackId;
  const origin = req.headers.origin;
  const host = req.headers.host;
  let originOk = true;
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      originOk = originHost === host || /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(originHost);
    } catch {
      originOk = false;
    }
  }
  const matched = Boolean(m || termMatch || previewTargetId);
  const auth = matched && originOk
    ? await authorize(ctx.access, { peer: peerOfReq(req), host: req.headers.host, cookie: req.headers.cookie }).catch(() => ({ ok: false as const }))
    : { ok: false as const };
  if (!matched || !originOk || !auth.ok) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  if (previewTargetId) {
    const addr = ctx.previews?.targetAddress(previewTargetId);
    if (!addr) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const upstreamPath =
      (previewPathMatch
        ? addr.keepBasePrefix
          ? url.pathname
          : previewPathMatch.restPath
        : url.pathname) + url.search;
    const upstream = net.connect(addr.port, addr.host, () => {
      const reqLines = [`${req.method || 'GET'} ${upstreamPath} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const k = req.rawHeaders[i];
        const low = k.toLowerCase();
        if (low === 'cookie') {
          const fwdCookie = stripStrataCookies(req.rawHeaders[i + 1]);
          if (fwdCookie) reqLines.push(`${k}: ${fwdCookie}`);
          continue;
        }
        const v =
          low === 'host'
            ? `${addr.host}:${addr.port}`
            : low === 'origin'
              ? `http://${addr.host}:${addr.port}`
              : req.rawHeaders[i + 1];
        reqLines.push(`${k}: ${v}`);
      }
      upstream.write(`${reqLines.join('\r\n')}\r\n\r\n`);
      if (head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
    upstream.on('close', () => socket.destroy());
    socket.on('close', () => upstream.destroy());
    return;
  }
  if (termMatch) {
    const isOwner = auth.who.local || auth.who.user?.role === 'owner';
    if (!isOwner) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const threadId = decodeURIComponent(termMatch[1]);
    wss.handleUpgrade(req, socket, head, (ws) => {
      void attachTerminalSocket(ctx, ws, threadId);
    });
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    const clientId = url.searchParams.get('client') || uid('c');
    const client = ctx.hub.join(
      ws,
      clientId,
      m![1] && decodeURIComponent(m![1]),
      m![2] && decodeURIComponent(m![2]),
      auth.who.user?.id,
      auth.who.user?.role,
      auth.who.user?.memberId
    );
    ws.on('message', (data) => ctx.hub.receive(client, String(data)));
    ws.on('close', () => ctx.hub.leave(client));
  });
});

// Refresh GitHub PR state and synced issues every 60 seconds while anyone is connected.
const prSyncTimer = setInterval(async () => {
  if (ctx.hub.size === 0) return;
  const projects = await ctx.store.all('projects').catch(() => []);
  for (const p of projects) {
    if (p.repoUrl) {
      await syncProjectPullRequests(ctx, p.id).catch(() => undefined);
      if (p.issueSync?.enabled) {
        await syncProjectIssues(ctx, p.id).catch(() => undefined);
      }
    }
  }
}, 60_000);
prSyncTimer.unref();
const scheduleTimer = startScheduleTimer(ctx);
const digestTimer = setInterval(() => {
  void runDigestTick(ctx).catch(() => undefined);
}, 60_000);
digestTimer.unref();

const shutdown = async () => {
  clearInterval(prSyncTimer);
  clearInterval(scheduleTimer);
  clearInterval(digestTimer);
  await ctx.previews?.stopAll().catch(() => undefined);
  await ctx.share.stopAll().catch(() => undefined);
  wss.close();
  server.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

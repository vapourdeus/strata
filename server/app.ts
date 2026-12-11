import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { AuthService, authRoutes } from './auth/oauth';
import { AccessService } from './access/service';
import { ShareService } from './access/share';
import { AddressService, type TailscaleInfo } from './access/address';
import { accessGuard, accessRoutes } from './access/routes';
import { AccountPool } from './runners/accounts';
import { MailService, type TransportFactory } from './access/mail';
import { loadConfig, type Config } from './config';
import { openDb } from './db/client';
import { seedIfEmpty, upgradeSample } from './db/seed';
import { Store } from './db/store';
import { Hub } from './events';
import { Orchestrator } from './runners/orchestrator';
import type { AppContext } from './context';
import { workspaceRoutes } from './routes/workspace';
import { canvasRoutes } from './routes/canvas';
import { projectRoutes } from './routes/projects';
import { threadRoutes } from './routes/threads';
import { channelRoutes } from './routes/channels';
import { inboxRoutes } from './routes/inbox';
import { accountRoutes } from './routes/accounts';
import { fileRoutes } from './routes/files';
import { connectorRoutes } from './routes/connectors';
import { importRoutes } from './routes/import';
import { feedbackApi, feedbackRoutes } from './routes/feedback';
import { previewRoutes } from './routes/preview';
import { astroRoutes } from './routes/astro';
import { PreviewManager } from './preview/manager';
import { syncRoots } from './integrations/mirror';

export interface CreateOptions {
  config?: Partial<Config>;
  fetch?: typeof fetch;
  detectCli?: (cli: string) => Promise<{ ok: boolean; version: string }>;
  /** 'sample' loads the example workspace (tests); a real install starts empty. */
  seed?: 'sample' | 'none' | boolean;
  tailscaleStatus?: () => Promise<TailscaleInfo>;
  /** Stand-in mail transport for tests. */
  mailTransport?: TransportFactory;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.json': 'application/json',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};
export const mimeFor = (file: string) => MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';

/** Serve a file from inside `root`, refusing any path that escapes it. */
export function serveFrom(root: string, rel: string): Response | null {
  const resolved = path.resolve(root, rel.replace(/^\/+/, ''));
  if (!resolved.startsWith(path.resolve(root) + path.sep) && resolved !== path.resolve(root)) return null;
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return null;
  return new Response(fs.readFileSync(resolved), {
    headers: { 'content-type': mimeFor(resolved), 'cache-control': 'no-cache' },
  });
}

export async function createApp(opts: CreateOptions = {}) {
  const config = loadConfig(opts.config);
  fs.mkdirSync(config.dataDir, { recursive: true });
  const db = await openDb(config.dbUrl);
  const store = new Store(db);
  if (opts.seed === 'sample' || opts.seed === true) await seedIfEmpty(store);
  else await upgradeSample(store);
  const fetchFn = opts.fetch ?? fetch;
  // eslint-disable-next-line prefer-const
  let ctx: AppContext;
  const auth = new AuthService(store, config, fetchFn, opts.detectCli, () => syncRoots(ctx));
  const accounts = new AccountPool(store, config.dataDir);
  auth.signInProblem = (provider) => accounts.signInError(undefined, provider);
  const access = new AccessService(store, config);
  const address = new AddressService(store, config, fetchFn, opts.tailscaleStatus);
  const previews = new PreviewManager({
    isTeam: async () => (await access.mode()) !== 'local',
    teamHost: async () => {
      const info = await address.info().catch(() => null);
      if (info?.url) {
        try {
          return new URL(info.url).hostname;
        } catch {
          /* fallback */
        }
      }
      return 'localhost';
    },
    bindHost: process.env.HOST === '127.0.0.1' ? '0.0.0.0' : process.env.HOST || '0.0.0.0',
  });
  ctx = {
    config,
    store,
    hub: new Hub(),
    auth,
    access,
    share: new ShareService(config),
    address,
    runners: new Orchestrator(
      auth,
      config,
      fetchFn,
      async () => (await store.getSetting<Record<string, string>>('modelPrefs')) ?? {},
      accounts,
      async () => (await store.getSetting<Record<string, 'low' | 'medium' | 'high' | 'max'>>('reasoningPrefs')) ?? {}
    ),
    accounts,
    mail: new MailService(store, config.env, opts.mailTransport),
    previews,
    fetch: fetchFn,
    jobs: new Set(),
  };

  await ctx.address.init();

  const app = new Hono();
  app.onError((err, c) => {
    console.error('[strata]', err);
    return c.json({ error: err.message }, 500);
  });

  // Cross-site request guard: browsers send Origin on cross-site writes; only our own UI may write.
  app.use('/api/*', async (c, next) => {
    if (c.req.method === 'GET' || c.req.method === 'HEAD' || c.req.method === 'OPTIONS') return next();
    const origin = c.req.header('origin');
    if (origin) {
      const host = c.req.header('host');
      let ok = origin === config.publicUrl;
      try {
        ok = ok || new URL(origin).host === host;
      } catch {
        ok = false;
      }
      if (!ok) return c.json({ error: 'Cross-site request refused' }, 403);
    }
    return next();
  });

  // Sign-in and Just me checks for everything except health, sign-in itself and the bearer-key feedback API.
  app.use('/api/*', accessGuard(ctx.access));
  app.use('/floorplans/*', accessGuard(ctx.access));

  app.get('/api/health', (c) => c.json({ ok: true, runnerMode: config.runnerMode, instance: ctx.address.instanceId }));
  app.route('/api/access', accessRoutes(ctx.access, ctx.share, undefined, ctx.address, store, ctx.mail));
  app.route('/api', workspaceRoutes(ctx));
  app.route('/api/auth', authRoutes(auth, store, config));
  app.route('/api', canvasRoutes(ctx));
  app.route('/api', projectRoutes(ctx));
  app.route('/api', threadRoutes(ctx));
  app.route('/api', channelRoutes(ctx));
  app.route('/api', inboxRoutes(ctx));
  app.route('/api', accountRoutes(ctx));
  app.route('/api', fileRoutes(ctx));
  app.route('/api', connectorRoutes(ctx));
  app.route('/api', importRoutes(ctx));
  app.route('/api', previewRoutes(ctx));
  app.route('/api', astroRoutes(ctx));
  app.route('/api', feedbackRoutes(ctx));
  app.route('/v2', feedbackApi(ctx));

  // Runtime-compiled Floorplans and generated canvas assets.
  app.get('/floorplans/*', (c) => {
    const rel = decodeURIComponent(c.req.path.slice('/floorplans/'.length));
    return serveFrom(path.join(config.dataDir, 'floorplans'), rel) ?? c.notFound();
  });

  return { app, ctx };
}

/** In production the same server also serves the built frontend from dist/. */
export function attachStatic(app: Hono, distDir: string) {
  app.get('*', (c) => {
    const rel = decodeURIComponent(c.req.path);
    return serveFrom(distDir, rel === '/' ? 'index.html' : rel) ?? serveFrom(distDir, 'index.html') ?? c.notFound();
  });
}

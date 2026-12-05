import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { AuthService, authRoutes } from './auth/oauth';
import { AccessService } from './access/service';
import { ShareService } from './access/share';
import { accessGuard, accessRoutes } from './access/routes';
import { loadConfig, type Config } from './config';
import { openDb } from './db/client';
import { ensureConnectors } from './db/seed';
import { Store } from './db/store';
import { Hub } from './events';
import { Orchestrator } from './runners/orchestrator';
import type { AppContext } from './context';
import { workspaceRoutes } from './routes/workspace';
import { canvasRoutes } from './routes/canvas';
import { projectRoutes } from './routes/projects';
import { threadRoutes } from './routes/threads';
import { fileRoutes } from './routes/files';
import { connectorRoutes } from './routes/connectors';
import { importRoutes } from './routes/import';
import { feedbackApi, feedbackRoutes } from './routes/feedback';
import { emailRoutes } from './routes/email';
import { syncRoots } from './integrations/mirror';

export interface CreateOptions {
  config?: Partial<Config>;
  fetch?: typeof fetch;
  detectCli?: (cli: string) => Promise<{ ok: boolean; version: string }>;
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
  '.webmanifest': 'application/manifest+json',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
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
  await ensureConnectors(store);
  const fetchFn = opts.fetch ?? fetch;
  // eslint-disable-next-line prefer-const
  let ctx: AppContext;
  const auth = new AuthService(store, config, fetchFn, opts.detectCli, () => syncRoots(ctx));
  ctx = {
    config,
    store,
    hub: new Hub(),
    auth,
    access: new AccessService(store, config),
    share: new ShareService(config),
    runners: new Orchestrator(auth, config, fetchFn, async () => (await store.getSetting<Record<string, string>>('modelPrefs')) ?? {}),
    fetch: fetchFn,
    jobs: new Set(),
  };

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

  app.get('/api/health', (c) => c.json({ ok: true, runnerMode: config.runnerMode }));
  app.route('/api/access', accessRoutes(ctx.access, ctx.share, undefined, ctx));
  app.route('/api', emailRoutes(ctx));
  app.route('/api', workspaceRoutes(ctx));
  app.route('/api/auth', authRoutes(auth, store, config));
  app.route('/api', canvasRoutes(ctx));
  app.route('/api', projectRoutes(ctx));
  app.route('/api', threadRoutes(ctx));
  app.route('/api', fileRoutes(ctx));
  app.route('/api', connectorRoutes(ctx));
  app.route('/api', importRoutes(ctx));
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

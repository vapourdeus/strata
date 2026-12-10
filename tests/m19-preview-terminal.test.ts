import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  parsePreviewIdFromPath,
  PREVIEW_COOKIE_NAME,
  previewProxyPath,
  resolvePreviewTargetFromContext,
  rewritePreviewLocation,
  stripHopByHopHeaders,
  stripStrataCookies,
  withViteFlags,
} from '../server/preview/manager';
import { clampPtySize, encodePtyResize, parsePtyResizeControl, spawnInteractivePty } from '../server/runners/pty';
import { makeApp } from './helpers';

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanup.length) {
    try {
      await cleanup.pop()!();
    } catch {
      /* best effort */
    }
  }
});

describe('preview proxy helpers', () => {
  it('injects --port and --base for Vite commands without duplicating existing flags', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-vite-flags-'));
    cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo', scripts: { dev: 'vite' } }));

    const local = withViteFlags(dir, 'npm run dev', 4123);
    expect(local).toEqual({ command: 'npm run dev -- --port 4123', keepBasePrefix: false });

    const team = withViteFlags(dir, 'npm run dev', 4123, { basePath: previewProxyPath('main:p1') });
    expect(team).toEqual({
      command: 'npm run dev -- --port 4123 --base /preview/main%3Ap1/',
      keepBasePrefix: true,
    });

    const yarn = withViteFlags(dir, 'yarn dev', 4124, { basePath: '/preview/t1/' });
    expect(yarn).toEqual({ command: 'yarn dev --port 4124 --base /preview/t1/', keepBasePrefix: true });

    const chained = withViteFlags(dir, 'npm install && npm run dev', 4125, { basePath: '/preview/t2/' });
    expect(chained).toEqual({
      command: 'npm install && npm run dev -- --port 4125 --base /preview/t2/',
      keepBasePrefix: true,
    });

    const nonVite = withViteFlags(dir, 'node server.cjs', 4123, { basePath: '/preview/t1/' });
    expect(nonVite).toEqual({ command: 'node server.cjs', keepBasePrefix: false });

    // Already specifies --base in package.json -> do not duplicate
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo', scripts: { dev: 'vite --base /custom/' } }));
    const customBase = withViteFlags(dir, 'npm run dev', 4126, { basePath: '/preview/t3/' });
    expect(customBase).toEqual({ command: 'npm run dev -- --port 4126', keepBasePrefix: false });
  });

  it('resolves preview sub-resource context from referer or cookie while protecting Strata routes', () => {
    expect(parsePreviewIdFromPath('/preview/main%3Aproj-1/assets/app.js')).toEqual({
      targetId: 'main:proj-1',
      encodedPrefix: '/preview/main%3Aproj-1',
      restPath: '/assets/app.js',
    });

    expect(
      resolvePreviewTargetFromContext({
        pathname: '/@vite/client',
        referer: 'http://strata.ts.net/preview/main%3Aproj-1/',
      })
    ).toBe('main:proj-1');

    expect(
      resolvePreviewTargetFromContext({
        pathname: '/static/logo.png',
        cookie: `strata_session=abc; ${PREVIEW_COOKIE_NAME}=main%3Aproj-2`,
      })
    ).toBe('main:proj-2');

    // Referer wins over stale cookie
    expect(
      resolvePreviewTargetFromContext({
        pathname: '/src/main.tsx',
        referer: 'http://strata.ts.net/preview/task-9/',
        cookie: `${PREVIEW_COOKIE_NAME}=old-target`,
      })
    ).toBe('task-9');

    // Reserved Strata routes must never be hijacked
    for (const reserved of ['/', '/api/workspace', '/api/health', '/ws', '/ws/terminal/th1', '/floorplans/a.html', '/v2/feedback', '/preview/x/', '/login', '/claim', '/invite']) {
      expect(
        resolvePreviewTargetFromContext({
          pathname: reserved,
          referer: 'http://strata.ts.net/preview/main%3Aproj-1/',
          cookie: `${PREVIEW_COOKIE_NAME}=main%3Aproj-1`,
        })
      ).toBeNull();
    }
  });

  it('rewrites redirect Location headers and strips hop-by-hop headers and Strata cookies', () => {
    expect(rewritePreviewLocation('/dashboard?tab=1', 'main:p1')).toBe('/preview/main%3Ap1/dashboard?tab=1');
    expect(rewritePreviewLocation('http://127.0.0.1:4123/login', 'main:p1', 'http://127.0.0.1:4123')).toBe(
      '/preview/main%3Ap1/login'
    );
    expect(rewritePreviewLocation('/preview/main%3Ap1/already', 'main:p1')).toBe('/preview/main%3Ap1/already');
    expect(rewritePreviewLocation('https://example.com/oauth', 'main:p1', 'http://127.0.0.1:4123')).toBe(
      'https://example.com/oauth'
    );

    const raw = new Headers({
      'content-type': 'text/html',
      connection: 'keep-alive, x-custom-hop',
      'keep-alive': 'timeout=5',
      'transfer-encoding': 'chunked',
      'x-custom-hop': 'drop-me',
      'content-encoding': 'gzip',
      'x-keep': 'yes',
    });
    raw.append('set-cookie', 'app_a=1; Path=/');
    raw.append('set-cookie', 'app_b=2; Path=/');
    const clean = stripHopByHopHeaders(raw, { forResponse: true });
    expect(clean.get('content-type')).toBe('text/html');
    expect(clean.get('x-keep')).toBe('yes');
    expect(clean.get('connection')).toBeNull();
    expect(clean.get('keep-alive')).toBeNull();
    expect(clean.get('transfer-encoding')).toBeNull();
    expect(clean.get('x-custom-hop')).toBeNull();
    expect(clean.get('content-encoding')).toBeNull();
    expect(clean.getSetCookie()).toEqual(['app_a=1; Path=/', 'app_b=2; Path=/']);

    expect(stripStrataCookies(`strata_session=secret; ${PREVIEW_COOKIE_NAME}=main%3Ap1; app_sid=42`)).toBe('app_sid=42');
    expect(stripStrataCookies('strata_session=secret')).toBeUndefined();
  });

  it('proxies /preview/:id/*, rewrites redirects, preserves set-cookie, and routes sub-resources via referer/cookie', async () => {
    // Start a lightweight upstream test server
    const upstream = http.createServer((req, res) => {
      if (req.url === '/go') {
        res.writeHead(302, { location: '/welcome' });
        res.end();
        return;
      }
      if (req.url === '/sub/app.js') {
        res.writeHead(200, { 'content-type': 'text/javascript' });
        res.end('window.__PREVIEW_OK = true;');
        return;
      }
      res.writeHead(200, {
        'content-type': 'text/html',
        'set-cookie': 'preview_pref=1; Path=/',
      });
      res.end('<html>ok</html>');
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()));
    const addr = upstream.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    cleanup.push(() => new Promise<void>((resolve) => upstream.close(() => resolve())));

    const t = await makeApp();
    cleanup.push(async () => {
      await t.ctx.previews?.stopAll();
    });
    const created = await t.post('/api/projects', { name: 'ProxyTest' });
    const project = created.data.project;
    const targetId = `main:${project.id}`;

    // Start a tiny preview process that prints the already-running upstream URL
    const started = await t.post('/api/previews/start', {
      projectId: project.id,
      command: `node -e "console.log('http://127.0.0.1:${port}'); setInterval(() => {}, 60000);"`,
    });
    expect(started.status).toBe(200);
    expect(started.data.preview.proxyPath).toBe(previewProxyPath(targetId));

    let snap = started.data.preview;
    for (let i = 0; i < 30 && snap.state !== 'running'; i++) {
      await new Promise((r) => setTimeout(r, 100));
      snap = (await t.get(`/api/previews/${encodeURIComponent(targetId)}`)).data.preview;
    }
    expect(snap.state).toBe('running');

    // Direct /preview/:targetId/* preserves upstream Set-Cookie and sets strata_preview cookie
    const rootRes = await t.app.request(previewProxyPath(targetId));
    expect(rootRes.status).toBe(200);
    expect(await rootRes.text()).toBe('<html>ok</html>');
    const cookies = rootRes.headers.getSetCookie();
    expect(cookies.some((c) => c.startsWith('preview_pref=1'))).toBe(true);
    expect(cookies.some((c) => c.startsWith(`${PREVIEW_COOKIE_NAME}=${encodeURIComponent(targetId)}; Path=/`))).toBe(true);

    // Redirect location is rewritten to keep /preview/<id> prefix
    const redirRes = await t.app.request(`${previewProxyPath(targetId)}go`);
    expect(redirRes.status).toBe(302);
    expect(redirRes.headers.get('location')).toBe(`/preview/${encodeURIComponent(targetId)}/welcome`);

    // Sub-resource routed via Referer
    const refRes = await t.app.request('/sub/app.js', {
      headers: { referer: `http://localhost:8787${previewProxyPath(targetId)}` },
    });
    expect(refRes.status).toBe(200);
    expect(await refRes.text()).toBe('window.__PREVIEW_OK = true;');

    // Sub-resource routed via strata_preview cookie
    const cookieRes = await t.app.request('/sub/app.js', {
      headers: { cookie: `${PREVIEW_COOKIE_NAME}=${encodeURIComponent(targetId)}` },
    });
    expect(cookieRes.status).toBe(200);
    expect(await cookieRes.text()).toBe('window.__PREVIEW_OK = true;');

    // Strata's own /api/health still wins even when strata_preview cookie is present
    const healthRes = await t.app.request('/api/health', {
      headers: { cookie: `${PREVIEW_COOKIE_NAME}=${encodeURIComponent(targetId)}` },
    });
    expect(healthRes.status).toBe(200);
    expect((await healthRes.json()).ok).toBe(true);
  });
});

describe('interactive PTY helpers', () => {
  it('clamps, encodes, and parses PTY resize control sequences', () => {
    expect(clampPtySize(120, 40)).toEqual({ cols: 120, rows: 40 });
    expect(clampPtySize(2, 999)).toEqual({ cols: 10, rows: 200 });
    expect(clampPtySize(Number.NaN, Number.POSITIVE_INFINITY)).toEqual({ cols: 80, rows: 24 });

    const seq = encodePtyResize(132, 43);
    expect(seq).toBe('\x1b]9999;resize;132;43\x07');

    const parsed = parsePtyResizeControl(`echo hi${seq}\n${encodePtyResize(90, 30)}`);
    expect(parsed.text).toBe('echo hi\n');
    expect(parsed.resizes).toEqual([
      { cols: 132, rows: 43 },
      { cols: 90, rows: 30 },
    ]);
  });

  it('spawns a real interactive PTY with cwd and TIOCSWINSZ resize on POSIX', async () => {
    if (process.platform === 'win32') return;
    const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'strata-pty-test-')));
    cleanup.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const child = spawnInteractivePty('/bin/sh', ['-i'], tmpDir, { ...process.env, TERM: 'xterm-256color' });
    let out = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      out += chunk;
    });

    child.stdin?.write(encodePtyResize(111, 37));
    child.stdin?.write('pwd; stty size; exit 0\n');

    const code = await new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => {
        try {
          if (child.pid) process.kill(-child.pid, 'SIGKILL');
        } catch {
          /* ignore */
        }
        resolve(-1);
      }, 8000);
      child.on('close', (c) => {
        clearTimeout(timer);
        resolve(c);
      });
    });

    expect(code).toBe(0);
    expect(out).toContain(tmpDir);
    expect(out).toContain('37 111');
  });
});

/* Preview manager: runs a project's start command in a worktree (or main repo), detects URLs, proxies for teammates, and cleans up reliably. */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { run } from '../util';

export type PreviewState = 'starting' | 'running' | 'exited' | 'failed' | 'stopped';

export interface PreviewSnapshot {
  targetId: string;
  projectId: string;
  taskId?: string;
  state: PreviewState;
  command: string;
  url?: string;
  localUrl?: string;
  proxyPath: string;
  proxyPort?: number;
  exitCode?: number | null;
  logs: string[];
  startedAt: number;
  lastActivityAt: number;
}

interface ActivePreview extends PreviewSnapshot {
  proc?: ChildProcess;
  proxy?: http.Server;
  targetPort?: number;
  targetHost?: string;
  keepBasePrefix?: boolean;
}

export const PREVIEW_COOKIE_NAME = 'strata_preview';

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const RESERVED_PREFIXES = ['/api', '/ws', '/floorplans', '/v2', '/preview', '/claim', '/login', '/invite'];

export function previewProxyPath(targetId: string): string {
  return `/preview/${encodeURIComponent(targetId)}/`;
}

export function parsePreviewIdFromPath(pathname: string): { targetId: string; encodedPrefix: string; restPath: string } | null {
  const m = pathname.match(/^\/preview\/([^/]+)(\/.*)?$/);
  if (!m) return null;
  let targetId: string;
  try {
    targetId = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  return {
    targetId,
    encodedPrefix: `/preview/${encodeURIComponent(targetId)}`,
    restPath: m[2] || '/',
  };
}

export function extractPreviewIdFromReferer(referer?: string | null): string | null {
  if (!referer) return null;
  try {
    const parsed = new URL(referer);
    return parsePreviewIdFromPath(parsed.pathname)?.targetId ?? null;
  } catch {
    return parsePreviewIdFromPath(referer)?.targetId ?? null;
  }
}

export function extractPreviewIdFromCookie(cookie?: string | null): string | null {
  if (!cookie) return null;
  for (const part of cookie.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    if (k === PREVIEW_COOKIE_NAME) {
      const val = part.slice(eq + 1).trim();
      if (!val) return null;
      try {
        return decodeURIComponent(val);
      } catch {
        return val;
      }
    }
  }
  return null;
}

export function isStrataReservedPath(pathname: string): boolean {
  if (pathname === '/' || pathname === '') return true;
  return RESERVED_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

export function resolvePreviewTargetFromContext(opts: {
  pathname: string;
  referer?: string | null;
  cookie?: string | null;
}): string | null {
  if (isStrataReservedPath(opts.pathname)) return null;
  return extractPreviewIdFromReferer(opts.referer) ?? extractPreviewIdFromCookie(opts.cookie);
}

export function rewritePreviewLocation(location: string, targetId: string, upstreamOrigin?: string): string {
  const prefix = `/preview/${encodeURIComponent(targetId)}`;
  if (!location) return location;
  if (location === prefix || location.startsWith(`${prefix}/`) || location.startsWith(`${prefix}?`)) {
    return location;
  }
  if (location.startsWith('/') && !location.startsWith('//')) {
    return `${prefix}${location}`;
  }
  if (upstreamOrigin && (location === upstreamOrigin || location.startsWith(`${upstreamOrigin}/`) || location.startsWith(`${upstreamOrigin}?`))) {
    const rest = location.slice(upstreamOrigin.length) || '/';
    if (rest === prefix || rest.startsWith(`${prefix}/`) || rest.startsWith(`${prefix}?`)) {
      return rest;
    }
    return `${prefix}${rest.startsWith('/') ? rest : `/${rest}`}`;
  }
  return location;
}

export function stripHopByHopHeaders(headers: Headers, opts?: { forResponse?: boolean }): Headers {
  const out = new Headers();
  const connTokens = new Set<string>();
  const connHeader = headers.get('connection');
  if (connHeader) {
    for (const token of connHeader.split(',')) {
      const t = token.trim().toLowerCase();
      if (t) connTokens.add(t);
    }
  }
  headers.forEach((value, key) => {
    const low = key.toLowerCase();
    if (low === 'set-cookie') return;
    if (HOP_BY_HOP.has(low) || connTokens.has(low)) return;
    if (opts?.forResponse && (low === 'content-encoding' || low === 'content-length')) return;
    out.append(key, value);
  });
  if (opts?.forResponse) {
    const setCookies = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
    for (const sc of setCookies) {
      out.append('set-cookie', sc);
    }
  }
  return out;
}

export function stripStrataCookies(cookieHeader: string | null | undefined): string | undefined {
  if (!cookieHeader) return undefined;
  const kept = cookieHeader
    .split(';')
    .map((p) => p.trim())
    .filter((p) => {
      if (!p) return false;
      const eq = p.indexOf('=');
      const name = (eq === -1 ? p : p.slice(0, eq)).trim();
      return name !== 'strata_session' && name !== PREVIEW_COOKIE_NAME;
    });
  return kept.length ? kept.join('; ') : undefined;
}

const MAX_PREVIEWS = 3;
const IDLE_MS = 30 * 60_000;
const MAX_LOGS = 200;
const PROXY_MIN = 5300;
const PROXY_MAX = 5399;
const COMMON_DEV_PORTS = [3000, 3001, 4173, 5173, 5174, 8000, 8080];

const URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::\]|\[::1\]):(\d+)(?:\/[^\s"'<>)]*)?/i;
const NETWORK_URL_RE = /https?:\/\/(\d{1,3}(?:\.\d{1,3}){3}):(\d+)(?:\/[^\s"'<>)]*)?/i;

function isLoopbackPortOccupied(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port });
    const done = (occupied: boolean) => {
      sock.destroy();
      resolve(occupied);
    };
    sock.setTimeout(60);
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
    sock.once('timeout', () => done(false));
  });
}

function firstNonLoopbackIpv4(): string | undefined {
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const info of list ?? []) {
      if (info.family === 'IPv4' && !info.internal && info.address) return info.address;
    }
  }
  return undefined;
}

export function withViteFlags(
  cwd: string,
  command: string,
  freePort: number,
  opts?: { basePath?: string }
): { command: string; keepBasePrefix: boolean } {
  // Handle chained commands like `npm install && npm run dev` by transforming only the final segment.
  const chainIdx = command.lastIndexOf('&&');
  const head = chainIdx >= 0 ? command.slice(0, chainIdx + 2) : '';
  const tail = (chainIdx >= 0 ? command.slice(chainIdx + 2) : command).trim();

  let isVite = false;
  let devScript = '';
  let needsDashDash = false;

  if (/^(?:npx\s+)?vite(\s|$)/i.test(tail)) {
    isVite = true;
  } else {
    const isNpmLike = /^(npm|pnpm)\s+run\s+dev$/i.test(tail);
    const isYarnLike = /^(yarn|bun)\s+(run\s+)?dev$/i.test(tail);
    if (isNpmLike || isYarnLike) {
      const pkgPath = path.join(cwd, 'package.json');
      if (fs.existsSync(pkgPath)) {
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, string> };
          devScript = pkg.scripts?.dev?.trim() ?? '';
          if (/^vite(\s|$)/i.test(devScript)) {
            isVite = true;
            needsDashDash = isNpmLike;
          }
        } catch {
          /* ignore */
        }
      }
    }
  }

  if (!isVite) return { command, keepBasePrefix: false };

  const hasPort = /\s--port\b/.test(tail) || /\s--port\b/.test(devScript);
  const hasBase = /\s--base\b/.test(tail) || /\s--base\b/.test(devScript);
  const flags: string[] = [];
  if (!hasPort) flags.push('--port', String(freePort));
  let keepBasePrefix = false;
  if (opts?.basePath && !hasBase) {
    flags.push('--base', opts.basePath);
    keepBasePrefix = true;
  }
  if (!flags.length) return { command, keepBasePrefix };
  const sep = needsDashDash ? ' -- ' : ' ';
  const updatedTail = `${tail}${sep}${flags.join(' ')}`;
  return { command: head ? `${head} ${updatedTail}` : updatedTail, keepBasePrefix };
}

function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function listenProxy(server: http.Server, host: string, usedPorts: Set<number>): Promise<number> {
  return new Promise((resolve, reject) => {
    let port = PROXY_MIN;
    const tryNext = () => {
      while (port <= PROXY_MAX && usedPorts.has(port)) port++;
      if (port > PROXY_MAX) {
        reject(new Error('No free preview proxy port in 5300-5399'));
        return;
      }
      const p = port++;
      const onErr = () => {
        server.removeListener('listening', onListen);
        tryNext();
      };
      const onListen = () => {
        server.removeListener('error', onErr);
        resolve(p);
      };
      server.once('error', onErr);
      server.once('listening', onListen);
      server.listen(p, host);
    };
    tryNext();
  });
}

/** Detect the start command from package.json (dev -> start) or saved previewCommand. */
export function detectStartCommand(cwd: string, savedCommand?: string): string | null {
  const pkgPath = path.join(cwd, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const hasDev = !!pkg.scripts?.dev;
      const hasStart = !!pkg.scripts?.start;
      if (hasDev || hasStart) {
        const pm = fs.existsSync(path.join(cwd, 'pnpm-lock.yaml'))
          ? 'pnpm'
          : fs.existsSync(path.join(cwd, 'yarn.lock'))
            ? 'yarn'
            : fs.existsSync(path.join(cwd, 'bun.lockb')) || fs.existsSync(path.join(cwd, 'bun.lock'))
              ? 'bun'
              : 'npm';
        const runScript = hasDev ? (pm === 'yarn' ? 'yarn dev' : `${pm} run dev`) : `${pm} start`;
        const hasDeps = Object.keys(pkg.dependencies ?? {}).length > 0 || Object.keys(pkg.devDependencies ?? {}).length > 0;
        const needsInstall = hasDeps && !fs.existsSync(path.join(cwd, 'node_modules'));
        return needsInstall ? `${pm} install && ${runScript}` : runScript;
      }
    } catch {
      /* fall through to savedCommand */
    }
  }
  return savedCommand?.trim() || null;
}

/** Kill a child process and its full descendant process tree (Windows taskkill /T /F or POSIX process group). */
export async function killProcessTree(proc: ChildProcess | undefined): Promise<void> {
  if (!proc?.pid) return;
  const pid = proc.pid;
  if (process.platform === 'win32') {
    await run('taskkill', ['/PID', String(pid), '/T', '/F'], { timeoutMs: 10_000 }).catch(() => undefined);
    return;
  }
  // Even if the shell wrapper exited, detached grandchild dev servers can still be alive in process group -pid.
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      proc.kill('SIGTERM');
    } catch {
      /* already dead */
    }
  }
  await new Promise((r) => setTimeout(r, 250));
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    /* already dead */
  }
}

export class PreviewManager {
  private items = new Map<string, ActivePreview>();
  private locks = new Map<string, Promise<unknown>>();
  private idleTimer: ReturnType<typeof setInterval>;

  constructor(
    private opts: {
      isTeam: () => Promise<boolean>;
      teamHost: () => Promise<string>;
      bindHost?: string;
      authorizeCookie?: (cookieHeader?: string) => Promise<boolean>;
    }
  ) {
    this.idleTimer = setInterval(() => {
      const now = Date.now();
      for (const item of [...this.items.values()]) {
        if ((item.state === 'starting' || item.state === 'running') && now - item.lastActivityAt > IDLE_MS) {
          void this.stopByTarget(item.targetId);
        }
      }
    }, 60_000);
    this.idleTimer.unref();
  }

  private snapshot(p: ActivePreview): PreviewSnapshot {
    return {
      targetId: p.targetId,
      projectId: p.projectId,
      taskId: p.taskId,
      state: p.state,
      command: p.command,
      url: p.url,
      localUrl: p.localUrl,
      proxyPath: previewProxyPath(p.targetId),
      proxyPort: p.proxyPort,
      exitCode: p.exitCode,
      logs: p.logs.slice(-MAX_LOGS),
      startedAt: p.startedAt,
      lastActivityAt: p.lastActivityAt,
    };
  }

  get(targetId: string): PreviewSnapshot | undefined {
    const p = this.items.get(targetId);
    if (!p) return undefined;
    p.lastActivityAt = Date.now();
    return this.snapshot(p);
  }

  targetAddress(targetId: string): { host: string; port: number; keepBasePrefix: boolean } | undefined {
    const p = this.items.get(targetId);
    if (!p || !p.targetPort || (p.state !== 'running' && p.state !== 'starting')) return undefined;
    p.lastActivityAt = Date.now();
    return { host: p.targetHost || '127.0.0.1', port: p.targetPort, keepBasePrefix: !!p.keepBasePrefix };
  }

  list(projectId?: string): PreviewSnapshot[] {
    return [...this.items.values()]
      .filter((p) => !projectId || p.projectId === projectId)
      .map((p) => this.snapshot(p));
  }

  async start(args: {
    targetId: string;
    projectId: string;
    taskId?: string;
    cwd: string;
    command: string;
  }): Promise<PreviewSnapshot> {
    const prev = this.locks.get(args.targetId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(() => this.startUnlocked(args));
    this.locks.set(args.targetId, next);
    try {
      return await next;
    } finally {
      if (this.locks.get(args.targetId) === next) this.locks.delete(args.targetId);
    }
  }

  private async startUnlocked(args: {
    targetId: string;
    projectId: string;
    taskId?: string;
    cwd: string;
    command: string;
  }): Promise<PreviewSnapshot> {
    // Stop existing preview for the same target if any
    if (this.items.has(args.targetId)) {
      await this.stopByTarget(args.targetId);
    }

    // Enforce max 3 concurrent active previews: starting a 4th stops the oldest
    const running = [...this.items.values()]
      .filter((p) => p.state === 'starting' || p.state === 'running')
      .sort((a, b) => a.startedAt - b.startedAt);
    while (running.length >= MAX_PREVIEWS) {
      const oldest = running.shift()!;
      await this.stopByTarget(oldest.targetId);
    }

    const freePort = await pickFreePort();
    // Snapshot which common dev ports were ALREADY bound on 127.0.0.1 before spawning (avoids Windows 0.0.0.0 vs 127.0.0.1 dual-bind collisions).
    const preOccupied = new Set<number>();
    await Promise.all(
      COMMON_DEV_PORTS.map(async (p) => {
        if (await isLoopbackPortOccupied(p)) preOccupied.add(p);
      })
    );
    const team = await this.opts.isTeam().catch(() => false);
    const { command: launchCommand, keepBasePrefix } = withViteFlags(
      args.cwd,
      args.command,
      freePort,
      team ? { basePath: previewProxyPath(args.targetId) } : undefined
    );
    const now = Date.now();
    const entry: ActivePreview = {
      targetId: args.targetId,
      projectId: args.projectId,
      taskId: args.taskId,
      state: 'starting',
      command: launchCommand,
      proxyPath: previewProxyPath(args.targetId),
      keepBasePrefix,
      logs: [],
      startedAt: now,
      lastActivityAt: now,
    };
    this.items.set(args.targetId, entry);

    const proc = spawn(launchCommand, {
      cwd: args.cwd,
      shell: true,
      detached: process.platform !== 'win32',
      env: { ...process.env, PORT: String(freePort), VITE_PORT: String(freePort), FORCE_COLOR: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    entry.proc = proc;

    let urlDetected = false;
    const appendOutput = (chunk: Buffer) => {
      entry.lastActivityAt = Date.now();
      const text = chunk.toString('utf8');
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').trimEnd();
        if (!line) continue;
        entry.logs.push(line);
        if (entry.logs.length > MAX_LOGS) entry.logs.splice(0, entry.logs.length - MAX_LOGS);

        if (!urlDetected) {
          const m = line.match(URL_RE);
          if (m) {
            urlDetected = true;
            const detectedPort = Number(m[1]) || freePort;
            const upstreamHost = preOccupied.has(detectedPort) ? firstNonLoopbackIpv4() ?? '127.0.0.1' : '127.0.0.1';
            void this.attachUrl(entry, detectedPort, upstreamHost);
          }
        } else if (entry.targetPort && preOccupied.has(entry.targetPort)) {
          // If the child later prints a Network IPv4 URL for its wildcard-bound port, prefer that exact IPv4 over 127.0.0.1.
          const netMatch = line.match(NETWORK_URL_RE);
          if (netMatch && Number(netMatch[2]) === entry.targetPort && netMatch[1] !== '127.0.0.1' && netMatch[1] !== '0.0.0.0') {
            entry.targetHost = netMatch[1];
            entry.localUrl = `http://${netMatch[1]}:${entry.targetPort}`;
          }
        }
      }
    };

    proc.stdout?.on('data', appendOutput);
    proc.stderr?.on('data', appendOutput);

    proc.on('error', (err) => {
      entry.logs.push(`Process error: ${err.message}`);
      entry.state = 'failed';
      entry.exitCode = -1;
    });

    proc.on('close', (code) => {
      entry.exitCode = code;
      if (entry.state === 'stopped') return;
      if (code === 0) {
        entry.state = urlDetected ? 'stopped' : 'exited';
      } else {
        entry.state = 'failed';
      }
      if (entry.proxy) {
        entry.proxy.close();
        entry.proxy = undefined;
      }
    });

    return this.snapshot(entry);
  }

  private async attachUrl(entry: ActivePreview, port: number, initialHost = '127.0.0.1'): Promise<void> {
    if (entry.state === 'stopped' || entry.state === 'failed') return;
    entry.targetPort = port;
    entry.targetHost = initialHost;
    entry.localUrl = `http://${initialHost === '127.0.0.1' ? 'localhost' : initialHost}:${port}`;
    const team = await this.opts.isTeam().catch(() => false);
    if (!team) {
      entry.url = entry.localUrl;
      entry.state = 'running';
      return;
    }

    try {
      const used = new Set<number>();
      for (const it of this.items.values()) {
        if (it.proxyPort) used.add(it.proxyPort);
      }
      const proxy = http.createServer(async (req, res) => {
        if (this.opts.authorizeCookie) {
          const ok = await this.opts.authorizeCookie(req.headers.cookie).catch(() => false);
          if (!ok) {
            res.writeHead(401, { 'content-type': 'text/plain' });
            res.end('Sign in to Strata to view this preview.');
            return;
          }
        }
        entry.lastActivityAt = Date.now();
        const upstreamHost = entry.targetHost || '127.0.0.1';
        const fwdHeaders: http.IncomingHttpHeaders = { ...req.headers, host: `${upstreamHost}:${port}` };
        if (fwdHeaders.origin) {
          fwdHeaders.origin = `http://${upstreamHost}:${port}`;
        }
        const proxyReq = http.request(
          {
            hostname: upstreamHost,
            port,
            path: req.url || '/',
            method: req.method,
            headers: fwdHeaders,
          },
          (proxyRes) => {
            res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
            proxyRes.pipe(res);
          }
        );
        proxyReq.on('error', (e) => {
          if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
          res.end(`Preview backend unavailable: ${e.message}`);
        });
        req.pipe(proxyReq);
      });

      // Forward WebSockets (for Vite HMR / game room sockets)
      proxy.on('upgrade', async (req, clientSocket, head) => {
        if (this.opts.authorizeCookie) {
          const ok = await this.opts.authorizeCookie(req.headers.cookie).catch(() => false);
          if (!ok) {
            clientSocket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
            clientSocket.destroy();
            return;
          }
        }
        entry.lastActivityAt = Date.now();
        const upstreamHost = entry.targetHost || '127.0.0.1';
        const upstream = net.connect(port, upstreamHost, () => {
          const reqLines = [`${req.method || 'GET'} ${req.url || '/'} HTTP/${req.httpVersion}`];
          for (let i = 0; i < req.rawHeaders.length; i += 2) {
            const k = req.rawHeaders[i];
            const low = k.toLowerCase();
            const v = low === 'host' ? `${upstreamHost}:${port}` : low === 'origin' ? `http://${upstreamHost}:${port}` : req.rawHeaders[i + 1];
            reqLines.push(`${k}: ${v}`);
          }
          upstream.write(`${reqLines.join('\r\n')}\r\n\r\n`);
          if (head.length) upstream.write(head);
          upstream.pipe(clientSocket);
          clientSocket.pipe(upstream);
        });
        upstream.on('error', () => clientSocket.destroy());
        clientSocket.on('error', () => upstream.destroy());
      });

      const host = this.opts.bindHost || '0.0.0.0';
      const proxyPort = await listenProxy(proxy, host, used);
      entry.proxy = proxy;
      entry.proxyPort = proxyPort;
      const teamHost = await this.opts.teamHost().catch(() => 'localhost');
      entry.url = `http://${teamHost}:${proxyPort}`;
      entry.state = 'running';
    } catch {
      entry.url = entry.localUrl;
      entry.state = 'running';
    }
  }

  async stopByTarget(targetId: string): Promise<PreviewSnapshot | undefined> {
    const entry = this.items.get(targetId);
    if (!entry) return undefined;
    entry.state = 'stopped';
    if (entry.proxy) {
      await new Promise<void>((r) => entry.proxy!.close(() => r()));
      entry.proxy = undefined;
      entry.proxyPort = undefined;
    }
    await killProcessTree(entry.proc);
    entry.proc = undefined;
    return this.snapshot(entry);
  }

  async stopAll(): Promise<void> {
    clearInterval(this.idleTimer);
    await Promise.all([...this.items.keys()].map((id) => this.stopByTarget(id)));
  }
}

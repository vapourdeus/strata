import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;

export const sizeLabel = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

export const slugify = (text: string, max = 40) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, max)
    .replace(/-$/, '') || 'untitled';

/** UI copy rule: no em dashes and no exclamation marks in anything we show. */
export const tidyCopy = (text: string) =>
  text
    .replace(/\s*—\s*/g, ', ')
    .replace(/–/g, '-')
    .replace(/!(?=\s|$)/g, '.');

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

const envValue = (env: NodeJS.ProcessEnv, name: string) => env[Object.keys(env).find((k) => k.toUpperCase() === name) ?? name];

/** Find a bare command on PATH the way cmd.exe does, trying each PATHEXT extension in order. */
export function resolveWindowsCommand(cmd: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (path.extname(cmd) || /[\\/]/.test(cmd)) return undefined;
  const exts = (envValue(env, 'PATHEXT') || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const dirs = (envValue(env, 'PATH') || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = path.join(dir, cmd + ext);
      if (fs.existsSync(full)) return full;
    }
  }
  return undefined;
}

// Escaping for cmd.exe, as in cross-spawn (MIT). Shims re-expand %* through a second cmd layer, so arguments are escaped twice.
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
const escapeCmdArg = (arg: string) => {
  const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return quoted.replace(CMD_META, '^$1').replace(CMD_META, '^$1');
};

/**
 * Windows cannot start .cmd and .bat files without a shell, and CLIs installed with npm (codex, gemini) are .cmd shims.
 * Route those through cmd.exe with every argument escaped. Native executables and other platforms are unchanged.
 */
export function platformCommand(
  cmd: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): { cmd: string; args: string[]; verbatim: boolean } {
  if (platform !== 'win32') return { cmd, args, verbatim: false };
  const resolved = resolveWindowsCommand(cmd, env);
  if (!resolved || !/\.(cmd|bat)$/i.test(resolved)) return { cmd, args, verbatim: false };
  const line = [resolved.replace(CMD_META, '^$1'), ...args.map(escapeCmdArg)].join(' ');
  return { cmd: envValue(env, 'COMSPEC') || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], verbatim: true };
}

export function run(cmd: string, args: string[], opts: { cwd?: string; timeoutMs?: number; input?: string; env?: NodeJS.ProcessEnv } = {}): Promise<ExecResult> {
  const launch = platformCommand(cmd, args, opts.env ?? process.env);
  return new Promise((resolve) => {
    const child = execFile(
      launch.cmd,
      launch.args,
      { cwd: opts.cwd, timeout: opts.timeoutMs ?? 60_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, env: opts.env, windowsVerbatimArguments: launch.verbatim },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr || (err && !stderr ? err.message : '')) });
      }
    );
    if (opts.input !== undefined) {
      child.stdin?.end(opts.input);
    }
  });
}

/** Spawn a process and stream stdout line by line. */
export function streamLines(
  cmd: string,
  args: string[],
  opts: { cwd?: string; input?: string; timeoutMs?: number; onLine: (line: string) => void; signal?: AbortSignal; env?: Record<string, string> }
): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    let child;
    let viaShell = false;
    try {
      const env = opts.env ? { ...process.env, ...opts.env } : undefined;
      const launch = platformCommand(cmd, args, env ?? process.env);
      viaShell = launch.verbatim;
      child = spawn(launch.cmd, launch.args, {
        cwd: opts.cwd,
        windowsHide: true,
        windowsVerbatimArguments: launch.verbatim,
        stdio: ['pipe', 'pipe', 'pipe'],
        ...(env ? { env } : {}),
      });
    } catch (e) {
      resolve({ code: 127, stderr: String(e) });
      return;
    }
    // Killing cmd.exe leaves the CLI it started running, so end the whole tree.
    const stop = () => {
      if (viaShell && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => child.kill());
      else child.kill();
    };
    let buf = '';
    let stderr = '';
    const timer = setTimeout(stop, opts.timeoutMs ?? 15 * 60_000);
    opts.signal?.addEventListener('abort', stop);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        if (line.trim()) opts.onLine(line);
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (c: string) => {
      if (stderr.length < 20_000) stderr += c;
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: 127, stderr: stderr + String(e) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (buf.trim()) opts.onLine(buf.trim());
      resolve({ code: code ?? 1, stderr });
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(opts.input ?? '');
  });
}

export const nowLabel = () => 'Just now';

export const isoDate = (offsetDays = 0) => {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return d.toISOString().slice(0, 10);
};

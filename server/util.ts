import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';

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

export function run(cmd: string, args: string[], opts: { cwd?: string; timeoutMs?: number; input?: string; env?: NodeJS.ProcessEnv } = {}): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = execFile(
      cmd,
      args,
      { cwd: opts.cwd, timeout: opts.timeoutMs ?? 60_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, env: opts.env },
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
    try {
      child = spawn(cmd, args, { cwd: opts.cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], ...(opts.env ? { env: { ...process.env, ...opts.env } } : {}) });
    } catch (e) {
      resolve({ code: 127, stderr: String(e) });
      return;
    }
    let buf = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill(), opts.timeoutMs ?? 15 * 60_000);
    opts.signal?.addEventListener('abort', () => child.kill());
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

/** Run a command with streaming bounded output and process-group kill on timeout so child processes never orphan. */
export function runBounded(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; maxOutput?: number; env?: NodeJS.ProcessEnv } = {}
): Promise<{ code: number; output: string; timedOut: boolean }> {
  const maxOutput = opts.maxOutput ?? 200_000;
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const isPosix = process.platform !== 'win32';
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, {
        cwd: opts.cwd,
        env: opts.env,
        detached: isPosix,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      resolve({ code: 127, output: String(e), timedOut: false });
      return;
    }

    let out = '';
    let timedOut = false;
    let settled = false;
    const append = (chunk: string) => {
      out += chunk;
      if (out.length > maxOutput * 2) out = out.slice(-maxOutput);
    };
    const killTree = () => {
      if (!child.pid) return;
      if (isPosix) {
        try {
          process.kill(-child.pid, 'SIGTERM');
        } catch {
          try {
            child.kill('SIGTERM');
          } catch {
            /* already exited */
          }
        }
        setTimeout(() => {
          try {
            if (child.pid) process.kill(-child.pid, 'SIGKILL');
          } catch {
            /* already exited */
          }
        }, 1500).unref();
      } else {
        execFile('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }, () => undefined);
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, timeoutMs);

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);

    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const finalOut = timedOut ? `${out.slice(-maxOutput)}\n[Timed out after ${Math.round(timeoutMs / 1000)}s]` : out.slice(-maxOutput);
      resolve({ code, output: finalOut, timedOut });
    };

    child.on('error', (e) => {
      append(String(e));
      finish(127);
    });
    child.on('close', (code) => finish(timedOut ? 124 : (code ?? 1)));
  });
}

export const nowLabel = () => 'Just now';

export const isoDate = (offsetDays = 0) => {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return d.toISOString().slice(0, 10);
};

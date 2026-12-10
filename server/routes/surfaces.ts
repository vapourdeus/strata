/* Surface routes for an agent thread's worktree: file browser, terminal commands and git push, pull and pull request. */
import fs from 'node:fs';
import path from 'node:path';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { AgentThread, Project, TaskItem } from '../../src/types/strata';
import type { AppContext } from '../context';
import { requireOwner } from '../access/routes';
import { actorId, isRunning, ownerMemberId, projectLeadId } from '../inbox';
import { encodePtyResize, spawnInteractivePty } from '../runners/pty';
import { authorArgs, baseBranch, commitWorktree, fetchOrigin, gitEnv, pushBranch } from '../runners/worktrees';
import { finalizeTaskRun, getTaskDiff, githubForProject, memberGitAuthor } from '../integrations/repoFlow';
import { run, runBounded } from '../util';

type ThreadRow = AgentThread & { worktreePath?: string };

const MAX_FILE_BYTES = 512 * 1024;
const MAX_OUTPUT = 200_000;
const EXEC_SENSITIVE_ENV = /^(STRATA_|SMTP_|GITHUB_CLIENT_SECRET|GOOGLE_CLIENT_SECRET|MICROSOFT_CLIENT_SECRET|COMPOSIO_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY)/i;

const runningExecs = new Map<string, number>();

function sanitizedExecEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !EXEC_SENSITIVE_ENV.test(k)) env[k] = v;
  }
  return env;
}

/** Resolve a repo-relative path inside the worktree, or null when it escapes it. */
export function insideWorktree(root: string, rel: string): string | null {
  const full = path.resolve(root, rel);
  const relToRoot = path.relative(root, full);
  if (!relToRoot || relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) return null;
  if (relToRoot.split(path.sep).some((seg) => seg.toLowerCase() === '.git')) return null;
  return full;
}

/** Resolve symlinks too and confirm the real target still lives inside the real worktree root. */
async function resolveInsideRealWorktree(root: string, rel: string): Promise<string | null> {
  const lexical = insideWorktree(root, rel);
  if (!lexical) return null;
  const [realRoot, realFull] = await Promise.all([
    fs.promises.realpath(root).catch(() => null),
    fs.promises.realpath(lexical).catch(() => null),
  ]);
  if (!realRoot || !realFull) return null;
  const relToReal = path.relative(realRoot, realFull);
  if (!relToReal || relToReal.startsWith('..') || path.isAbsolute(relToReal)) return null;
  if (relToReal.split(path.sep).some((seg) => seg.toLowerCase() === '.git')) return null;
  return realFull;
}

export function surfaceRoutes(ctx: AppContext) {
  const app = new Hono();

  const load = async (threadId: string) => {
    const thread = (await ctx.store.get('threads', threadId)) as ThreadRow | undefined;
    if (!thread?.worktreePath || !fs.existsSync(thread.worktreePath)) return null;
    const task = thread.linkedTaskId ? ((await ctx.store.get('tasks', thread.linkedTaskId)) as TaskItem | undefined) : undefined;
    return { thread, dir: thread.worktreePath, task };
  };
  const noWorktree = (c: Context) => c.json({ error: 'This thread has no worktree yet. Dispatch it as a task first.' }, 404);

  /** Owner, project lead or the task's assignee may change the branch. */
  const canWrite = async (c: Context, task?: TaskItem) => {
    if (requireOwner(c)) return true;
    if (!task) return false;
    const me = await actorId(ctx, c);
    return me === task.assigneeId || me === (await ownerMemberId(ctx)) || me === (await projectLeadId(ctx, task.projectId));
  };

  app.get('/threads/:threadId/git', async (c) => {
    const s = await load(c.req.param('threadId'));
    if (!s) return noWorktree(c);
    const diff = s.task ? await getTaskDiff(ctx, s.task.id) : null;
    const files = diff && !('error' in diff) ? diff.files : [];
    const status = await run('git', ['status', '--porcelain'], { cwd: s.dir, env: gitEnv() });
    return c.json({
      branch: s.task?.branch || s.thread.branch,
      base: diff && !('error' in diff) ? diff.base : undefined,
      pr: s.task?.pr ?? null,
      fileCount: files.length,
      additions: files.reduce((n, f) => n + f.additions, 0),
      deletions: files.reduce((n, f) => n + f.deletions, 0),
      uncommitted: status.stdout.split(/\r?\n/).filter(Boolean).length,
      ...(diff && 'error' in diff ? { diffError: diff.error } : {}),
    });
  });

  app.get('/threads/:threadId/files', async (c) => {
    const s = await load(c.req.param('threadId'));
    if (!s) return noWorktree(c);
    const res = await run('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: s.dir, env: gitEnv() });
    if (res.code !== 0) return c.json({ error: res.stderr.trim() || 'Could not list files' }, 500);
    const files = res.stdout.split(/\r?\n/).filter(Boolean);
    return c.json({ files: files.slice(0, 5000), truncated: files.length > 5000 });
  });

  app.get('/threads/:threadId/files/content', async (c) => {
    const s = await load(c.req.param('threadId'));
    if (!s) return noWorktree(c);
    const rel = c.req.query('path') || '';
    const lexical = insideWorktree(s.dir, rel);
    if (!lexical) return c.json({ error: 'Invalid path' }, 400);
    const full = await resolveInsideRealWorktree(s.dir, rel);
    if (!full) return c.json({ error: 'File not found' }, 404);
    if (!requireOwner(c)) {
      const normalizedRel = path.relative(s.dir, lexical);
      const base = path.basename(normalizedRel).toLowerCase();
      if (base === '.env' || base.startsWith('.env.')) return c.json({ error: 'Forbidden' }, 403);
      const ignored = await run('git', ['check-ignore', '-q', '--', normalizedRel], { cwd: s.dir, env: gitEnv() });
      if (ignored.code === 0) return c.json({ error: 'Forbidden' }, 403);
    }
    const stat = await fs.promises.stat(full).catch(() => null);
    if (!stat?.isFile()) return c.json({ error: 'File not found' }, 404);
    if (stat.size > MAX_FILE_BYTES) return c.json({ error: 'File is too large to show' }, 413);
    const buf = await fs.promises.readFile(full);
    if (buf.includes(0)) return c.json({ error: 'Binary file' }, 415);
    return c.json({ content: buf.toString('utf8') });
  });

  /** Terminal: runs one shell command in the worktree. Owner only, since it runs on the host. */
  app.post('/threads/:threadId/exec', async (c) => {
    if (!requireOwner(c)) return c.json({ error: 'Only the workspace owner can run terminal commands' }, 403);
    const body = z.object({ command: z.string().min(1).max(4000) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid command' }, 400);
    const threadId = c.req.param('threadId');
    const s = await load(threadId);
    if (!s) return noWorktree(c);
    const active = runningExecs.get(threadId) ?? 0;
    if (active >= 2) return c.json({ error: 'Too many commands running for this thread. Wait for one to finish.' }, 429);
    runningExecs.set(threadId, active + 1);
    try {
      const shell = process.platform === 'win32' ? ['cmd.exe', ['/d', '/s', '/c', body.data.command]] as const : ['sh', ['-c', body.data.command]] as const;
      const res = await runBounded(shell[0], [...shell[1]], { cwd: s.dir, timeoutMs: 60_000, maxOutput: MAX_OUTPUT, env: sanitizedExecEnv() });
      return c.json({ code: res.code, output: res.output });
    } finally {
      const left = (runningExecs.get(threadId) ?? 1) - 1;
      if (left <= 0) runningExecs.delete(threadId);
      else runningExecs.set(threadId, left);
    }
  });

  app.post('/threads/:threadId/git', async (c) => {
    const body = z.object({ action: z.enum(['push', 'pull', 'pr']) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid action' }, 400);
    const s = await load(c.req.param('threadId'));
    if (!s) return noWorktree(c);
    if (!(await canWrite(c, s.task))) return c.json({ error: 'Only the assignee, project lead or owner can change this branch' }, 403);
    const project = s.task ? ((await ctx.store.get('projects', s.task.projectId)) as Project | undefined) : undefined;
    if (!s.task || !project) return c.json({ error: 'This thread is not linked to a task' }, 400);
    if (isRunning(s.task.id)) return c.json({ error: 'An agent is currently working in this worktree. Wait for the run to finish.' }, 409);
    const branch = s.task.branch || s.thread.branch;
    if (!branch) return c.json({ error: 'This task has no branch yet' }, 400);
    const { repo, client, token } = await githubForProject(ctx, project);
    const origin = c.req.header('x-strata-client');

    if (body.data.action === 'pr') {
      if (!repo || !client) return c.json({ error: 'Connect the project to GitHub to open a pull request' }, 400);
      const next = await finalizeTaskRun(ctx, { task: s.task, thread: s.thread, summary: '', actorId: await actorId(ctx, c), origin });
      if (!next.pr) return c.json({ error: 'Could not open a pull request. Check that this branch has changes against the base branch.' }, 400);
      return c.json({ ok: true, pr: next.pr });
    }

    if (body.data.action === 'push') {
      try {
        await commitWorktree({ dir: s.dir, message: `${s.task.title} (${s.task.id})`, author: await memberGitAuthor(ctx, s.task.assigneeId) });
      } catch (e) {
        return c.json({ error: (e as Error).message }, 500);
      }
      const pushed = await pushBranch({ dir: s.dir, branch, token });
      return pushed.ok ? c.json({ ok: true }) : c.json({ error: pushed.error }, 500);
    }

    // Pull: bring the latest base branch into this branch; abort cleanly on conflicts so nothing is left half merged.
    const fetched = await fetchOrigin(s.dir, token);
    if (!fetched.ok) return c.json({ error: fetched.error }, 500);
    const repoInfo = repo && client ? await client.getRepo(repo.owner, repo.repo).catch(() => null) : null;
    const base = await baseBranch(project.repoPath || s.dir, repoInfo?.defaultBranch);
    const author = await memberGitAuthor(ctx, await actorId(ctx, c));
    const hasOrigin = (await run('git', ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${base}`], { cwd: s.dir, env: gitEnv() })).code === 0;
    const targetRef = hasOrigin ? `refs/remotes/origin/${base}` : `refs/heads/${base}`;
    const merged = await run('git', [...authorArgs(author), 'merge', '--no-edit', targetRef], { cwd: s.dir, timeoutMs: 120_000, env: gitEnv() });
    if (merged.code !== 0) {
      await run('git', ['merge', '--abort'], { cwd: s.dir, env: gitEnv() });
      return c.json({ error: `Could not merge ${base} cleanly: ${(merged.stderr || merged.stdout).trim().slice(0, 400)}` }, 409);
    }
    return c.json({ ok: true, output: merged.stdout.trim() });
  });

  return app;
}

const TERMINAL_IDLE_MS = 30 * 60_000;

/** Attach an interactive streaming PTY shell session over WebSocket for an agent thread's worktree (owner only). */
export async function attachTerminalSocket(
  ctx: AppContext,
  ws: { send: (data: string) => void; close: (code?: number, reason?: string) => void; on: (ev: string, fn: (data: unknown) => void) => void; readyState: number },
  threadId: string
): Promise<void> {
  const send = (msg: Record<string, unknown>) => {
    if (ws.readyState === 1) {
      try {
        ws.send(JSON.stringify(msg));
      } catch {
        /* socket closed */
      }
    }
  };
  const thread = (await ctx.store.get('threads', threadId)) as ThreadRow | undefined;
  if (!thread?.worktreePath || !fs.existsSync(thread.worktreePath)) {
    send({ type: 'error', message: 'This thread has no worktree yet. Dispatch it as a task first.' });
    ws.close(4004, 'No worktree');
    return;
  }

  const isWin = process.platform === 'win32';
  const shellCmd = isWin
    ? 'cmd.exe'
    : process.env.SHELL && fs.existsSync(process.env.SHELL)
      ? process.env.SHELL
      : fs.existsSync('/bin/bash')
        ? '/bin/bash'
        : '/bin/sh';
  const shellArgs = isWin ? [] : ['-i'];
  let child;
  try {
    child = spawnInteractivePty(shellCmd, shellArgs, thread.worktreePath, {
      ...sanitizedExecEnv(),
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
    });
  } catch (e) {
    send({ type: 'error', message: `Could not start shell: ${(e as Error).message}` });
    ws.close(1011, 'Spawn failed');
    return;
  }

  const killGroup = (sig: NodeJS.Signals) => {
    if (!child.pid) return;
    if (!isWin) {
      try {
        process.kill(-child.pid, sig);
        return;
      } catch {
        /* fallback */
      }
    }
    try {
      child.kill(sig);
    } catch {
      /* already exited */
    }
  };

  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const resetIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      send({ type: 'error', message: 'Terminal closed after 30 minutes of inactivity.' });
      killGroup('SIGTERM');
      setTimeout(() => killGroup('SIGKILL'), 1000).unref();
      try {
        ws.close(1000, 'Idle timeout');
      } catch {
        /* closed */
      }
    }, TERMINAL_IDLE_MS);
    idleTimer.unref();
  };
  const clearIdle = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  resetIdle();
  send({ type: 'ready', cwd: thread.worktreePath });
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    resetIdle();
    send({ type: 'data', data: chunk });
  });
  child.stderr?.on('data', (chunk: string) => {
    resetIdle();
    send({ type: 'data', data: chunk });
  });
  child.on('close', (code) => {
    clearIdle();
    send({ type: 'exit', code: code ?? 0 });
    try {
      ws.close(1000, 'Shell exited');
    } catch {
      /* closed */
    }
  });
  child.on('error', (e) => {
    send({ type: 'error', message: e.message });
  });

  ws.on('message', (raw) => {
    let msg: { type?: string; data?: string; signal?: string; cols?: number; rows?: number };
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    resetIdle();
    if (msg.type === 'input' && typeof msg.data === 'string' && msg.data.length <= 16_384) {
      try {
        child.stdin?.write(msg.data);
      } catch {
        /* stdin closed */
      }
    } else if (msg.type === 'resize' && typeof msg.cols === 'number' && typeof msg.rows === 'number') {
      if (!isWin) {
        try {
          child.stdin?.write(encodePtyResize(msg.cols, msg.rows));
        } catch {
          /* stdin closed */
        }
      }
    } else if (msg.type === 'signal' && msg.signal === 'SIGINT') {
      try {
        child.stdin?.write('\x03');
      } catch {
        killGroup('SIGINT');
      }
    }
  });

  ws.on('close', () => {
    clearIdle();
    killGroup('SIGTERM');
    setTimeout(() => killGroup('SIGKILL'), 1000).unref();
  });
}

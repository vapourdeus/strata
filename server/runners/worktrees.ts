import fs from 'node:fs';
import path from 'node:path';
import { run } from '../util';

export interface GitAuthor {
  name: string;
  email: string;
}

export interface Worktree {
  path: string;
  branch: string;
  base: string;
  repoPath: string;
  repoCreated: boolean;
  /** Always `git` now that every project has a real repository. */
  source: 'git';
}

export interface DiffFileSummary {
  path: string;
  additions: number;
  deletions: number;
  status: string;
}

export interface BranchDiff {
  base: string;
  branch: string;
  files: DiffFileSummary[];
  diff: string;
}

const DEFAULT_AUTHOR: GitAuthor = { name: 'Strata', email: 'strata@localhost' };

export function gitEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(extra ?? {}) };
  // Never let an outer repo's git hook env hijack worktree operations while keeping GIT_CONFIG_* intact.
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  return env;
}

const git = (args: string[], cwd?: string, env?: Record<string, string>) =>
  run('git', args, { cwd, env: gitEnv(env), timeoutMs: 120_000 });

export const branchFor = (taskId: string) => `agent/${taskId.toLowerCase().replace(/[^a-z0-9-]+/g, '-')}`;

export const projectRepoDir = (dataDir: string, projectId: string) => path.join(dataDir, 'repos', projectId);
export const projectEnvDir = (dataDir: string, projectId: string) => path.join(dataDir, 'project-env', projectId);

export async function isRepo(dir?: string): Promise<boolean> {
  if (!dir || !fs.existsSync(dir)) return false;
  const res = await git(['rev-parse', '--is-inside-work-tree'], dir);
  return res.code === 0 && res.stdout.trim() === 'true';
}

export async function hasRemote(repoPath: string, name = 'origin'): Promise<boolean> {
  const res = await git(['remote', 'get-url', name], repoPath);
  return res.code === 0 && !!res.stdout.trim();
}

export async function remoteUrl(repoPath: string, name = 'origin'): Promise<string | undefined> {
  const res = await git(['remote', 'get-url', name], repoPath);
  return res.code === 0 ? res.stdout.trim() || undefined : undefined;
}

/** Inject a GitHub token into an HTTPS URL for a single command without saving it into .git/config. */
export function authUrl(url: string, token?: string): string {
  if (!token) return url;
  if (!/^https:\/\/github\.com\//i.test(url)) return url;
  return url.replace(/^https:\/\//i, `https://x-access-token:${encodeURIComponent(token)}@`);
}

function scrubToken(text: string, token?: string): string {
  if (!token) return text;
  return text.split(token).join('***').split(encodeURIComponent(token)).join('***');
}

export function authorArgs(author?: Partial<GitAuthor>): string[] {
  const name = author?.name?.trim() || DEFAULT_AUTHOR.name;
  const email = author?.email?.trim() || DEFAULT_AUTHOR.email;
  return ['-c', `user.name=${name}`, '-c', `user.email=${email}`];
}

/** Ensure a project has a real git repository on disk (creates `<dataDir>/repos/<projectId>` when absent). */
export async function ensureProjectRepo(opts: {
  dataDir: string;
  projectId: string;
  name?: string;
  repoPath?: string;
  author?: Partial<GitAuthor>;
}): Promise<{ repoPath: string; created: boolean }> {
  if (opts.repoPath && (await isRepo(opts.repoPath))) {
    await git(['config', 'core.longpaths', 'true'], opts.repoPath).catch(() => undefined);
    return { repoPath: opts.repoPath, created: false };
  }

  const dir = projectRepoDir(opts.dataDir, opts.projectId);
  if (await isRepo(dir)) {
    await git(['config', 'core.longpaths', 'true'], dir).catch(() => undefined);
    return { repoPath: dir, created: false };
  }

  fs.mkdirSync(dir, { recursive: true });
  await git(['init', '-q', '-b', 'main'], dir);
  await git(['config', 'core.longpaths', 'true'], dir);
  const title = (opts.name || 'Strata project').trim();
  const readmePath = path.join(dir, 'README.md');
  if (!fs.existsSync(readmePath)) {
    fs.writeFileSync(readmePath, `# ${title}\n\nManaged by Strata.\n`, 'utf8');
  }
  await git(['add', '-A'], dir);
  const status = await git(['status', '--porcelain'], dir);
  if (status.stdout.trim()) {
    await git([...authorArgs(opts.author), 'commit', '-q', '-m', 'Initial commit'], dir);
  }
  return { repoPath: dir, created: true };
}

/** Determine the real base branch of a repo (never hardcoding `main`). */
export async function baseBranch(repoPath: string, githubDefaultBranch?: string): Promise<string> {
  if (githubDefaultBranch?.trim()) return githubDefaultBranch.trim();

  const originHead = await git(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], repoPath);
  if (originHead.code === 0 && originHead.stdout.trim()) {
    const ref = originHead.stdout.trim().replace(/^refs\/remotes\/origin\//, '');
    if (ref) return ref;
  }

  const head = await git(['symbolic-ref', '--quiet', '--short', 'HEAD'], repoPath);
  if (head.code === 0 && head.stdout.trim()) return head.stdout.trim();

  // Fallback to first local branch if HEAD is detached
  const branches = await git(['for-each-ref', '--format=%(refname:short)', 'refs/heads'], repoPath);
  const first = branches.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
  return first || 'main';
}

export async function fetchOrigin(repoPath: string, token?: string): Promise<{ ok: boolean; error?: string }> {
  const url = await remoteUrl(repoPath);
  if (!url) return { ok: true };
  const target = authUrl(url, token);
  const res = await git(['fetch', '--prune', target, '+refs/heads/*:refs/remotes/origin/*'], repoPath);
  if (res.code !== 0) {
    return { ok: false, error: scrubToken(res.stderr.trim() || res.stdout.trim() || 'git fetch failed', token) };
  }
  return { ok: true };
}

/** Fast-forward a Strata-managed local base branch from `origin/<base>` after a GitHub PR merge. */
export async function syncBaseFromOrigin(repoPath: string, base?: string): Promise<boolean> {
  const targetBase = base || (await baseBranch(repoPath));
  const co = await git(['checkout', targetBase], repoPath);
  if (co.code !== 0) return false;
  const ff = await git(['merge', '--ff-only', `refs/remotes/origin/${targetBase}`], repoPath);
  return ff.code === 0;
}

/** Validate a relative env file path (e.g. `.env`, `.env.local`, `apps/web/.env`) so it never escapes the project. */
function safeEnvName(name: string): string {
  const clean = name.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.includes('..') || clean.startsWith('.git/')) {
    throw new Error('Invalid env file name');
  }
  return clean;
}

export function listProjectEnvFiles(dataDir: string, projectId: string): { name: string; content: string }[] {
  const root = projectEnvDir(dataDir, projectId);
  if (!fs.existsSync(root)) return [];
  const out: { name: string; content: string }[] = [];
  const walk = (dir: string, prefix = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.isFile()) out.push({ name: rel, content: fs.readFileSync(full, 'utf8') });
    }
  };
  walk(root);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function saveProjectEnvFile(dataDir: string, projectId: string, name: string, content: string): void {
  const safe = safeEnvName(name);
  const full = path.join(projectEnvDir(dataDir, projectId), ...safe.split('/'));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

export function deleteProjectEnvFile(dataDir: string, projectId: string, name: string): void {
  const safe = safeEnvName(name);
  const full = path.join(projectEnvDir(dataDir, projectId), ...safe.split('/'));
  if (fs.existsSync(full)) fs.rmSync(full, { force: true });
}

/** Copy saved project env files into a worktree and add them to `.git/info/exclude` so they are never committed. */
export async function applyEnvFiles(dataDir: string, projectId: string, worktreePath: string): Promise<void> {
  const files = listProjectEnvFiles(dataDir, projectId);
  if (!files.length) return;

  const excludeLines: string[] = [];
  for (const f of files) {
    const dest = path.join(worktreePath, ...f.name.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, f.content, 'utf8');
    excludeLines.push(f.name);
  }

  const excludePathRes = await git(['rev-parse', '--git-path', 'info/exclude'], worktreePath);
  if (excludePathRes.code === 0 && excludePathRes.stdout.trim()) {
    const raw = excludePathRes.stdout.trim();
    const excludeFile = path.isAbsolute(raw) ? raw : path.resolve(worktreePath, raw);
    fs.mkdirSync(path.dirname(excludeFile), { recursive: true });
    const existing = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, 'utf8') : '';
    const existingSet = new Set(existing.split(/\r?\n/).map((l) => l.trim()));
    const toAdd = excludeLines.filter((l) => !existingSet.has(l));
    if (toAdd.length) {
      const sep = existing && !existing.endsWith('\n') ? '\n' : '';
      fs.writeFileSync(excludeFile, `${existing}${sep}${toAdd.join('\n')}\n`, 'utf8');
    }
  }
}

/** True when a worktree directory is a legacy pre-migration standalone git repo (`.git` is a directory, not a worktree pointer file). */
export function isStandaloneGitRepo(dir: string): boolean {
  const dotGit = path.join(dir, '.git');
  try {
    return fs.existsSync(dotGit) && fs.statSync(dotGit).isDirectory();
  } catch {
    return false;
  }
}

function copyWorkingFiles(src: string, dest: string) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === '.git') continue;
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyWorkingFiles(from, to);
    } else if (entry.isFile()) {
      fs.copyFileSync(from, to);
    }
  }
}

const repoLocks = new Map<string, Promise<unknown>>();

function withRepoLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = repoLocks.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const done = () => {
    if (repoLocks.get(key) === cleanup) repoLocks.delete(key);
  };
  const cleanup = next.then(done, done);
  repoLocks.set(key, cleanup);
  return next;
}

/**
 * Create (or reuse) an isolated git worktree for a dispatched task branched from the project's
 * real repository and current base branch. Never creates a throwaway scratch repo.
 */
export async function ensureWorktree(opts: {
  dataDir: string;
  projectId: string;
  projectName?: string;
  taskId: string;
  repoPath?: string;
  branch?: string;
  author?: Partial<GitAuthor>;
  githubDefaultBranch?: string;
  token?: string;
}): Promise<Worktree> {
  const lockKey = path.resolve(opts.repoPath || projectRepoDir(opts.dataDir, opts.projectId));
  return withRepoLock(lockKey, async () => {
    const { repoPath, created } = await ensureProjectRepo({
      dataDir: opts.dataDir,
      projectId: opts.projectId,
      name: opts.projectName,
      repoPath: opts.repoPath,
      author: opts.author,
    });

    const remote = await hasRemote(repoPath);
    if (remote) {
      await fetchOrigin(repoPath, opts.token).catch(() => undefined);
    }

    const base = await baseBranch(repoPath, opts.githubDefaultBranch);
    const branch = opts.branch || branchFor(opts.taskId);
    const dir = path.join(opts.dataDir, 'worktrees', opts.projectId, opts.taskId.toLowerCase());

    let migratedFrom: string | null = null;
    if (fs.existsSync(path.join(dir, '.git'))) {
      if (!isStandaloneGitRepo(dir)) {
        await applyEnvFiles(opts.dataDir, opts.projectId, dir);
        return { path: dir, branch, base, repoPath, repoCreated: created, source: 'git' };
      }
      // Upgrade legacy pre-migration standalone scratch repo into a real linked worktree on the project repo without losing files.
      migratedFrom = `${dir}.migrate-${Date.now()}`;
      copyWorkingFiles(dir, migratedFrom);
      fs.rmSync(dir, { recursive: true, force: true });
    }

    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const branchExists = (await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], repoPath)).code === 0;
    let startPoint = base;
    if (remote) {
      const hasOriginBase = (await git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${base}`], repoPath)).code === 0;
      if (hasOriginBase) startPoint = `origin/${base}`;
    }

    const args = branchExists ? ['worktree', 'add', dir, branch] : ['worktree', 'add', '-b', branch, dir, startPoint];
    const res = await git(args, repoPath);
    if (res.code !== 0) {
      if (migratedFrom && fs.existsSync(migratedFrom)) {
        copyWorkingFiles(migratedFrom, dir);
        fs.rmSync(migratedFrom, { recursive: true, force: true });
      }
      throw new Error(`git worktree add failed: ${res.stderr.trim().slice(0, 300)}`);
    }
    if (migratedFrom && fs.existsSync(migratedFrom)) {
      copyWorkingFiles(migratedFrom, dir);
      fs.rmSync(migratedFrom, { recursive: true, force: true });
      await commitWorktree({ dir, message: `Migrate task workspace (${opts.taskId})`, author: opts.author }).catch(() => undefined);
    }
    await applyEnvFiles(opts.dataDir, opts.projectId, dir);
    return { path: dir, branch, base, repoPath, repoCreated: created, source: 'git' };
  });
}

/** Files the agent changed in the worktree (staged, unstaged and untracked) or committed on its branch. */
export async function changedFiles(dir: string, base?: string): Promise<string[]> {
  const status = await git(['status', '--porcelain'], dir);
  const dirty =
    status.code === 0
      ? status.stdout
          .split(/\r?\n/)
          .filter(Boolean)
          .map((l) => l.slice(3).trim().replace(/^"|"$/g, ''))
      : [];
  if (dirty.length || !base) return dirty;
  const committed = await git(['diff', '--name-only', `${base}...HEAD`], dir);
  if (committed.code !== 0) return [];
  return committed.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

/** Commit any uncommitted changes in a task worktree. Skips cleanly if the agent already committed; throws if Git fails. */
export async function commitWorktree(opts: {
  dir: string;
  message: string;
  author?: Partial<GitAuthor>;
}): Promise<{ committed: boolean; sha: string }> {
  const status = await git(['status', '--porcelain'], opts.dir);
  if (status.code !== 0) {
    throw new Error(`git status failed: ${status.stderr.trim().slice(0, 300) || `exit ${status.code}`}`);
  }
  if (status.stdout.trim()) {
    const addRes = await git(['add', '-A'], opts.dir);
    if (addRes.code !== 0) {
      throw new Error(`git add failed: ${addRes.stderr.trim().slice(0, 300) || `exit ${addRes.code}`}`);
    }
    const commitRes = await git([...authorArgs(opts.author), 'commit', '-q', '-m', opts.message], opts.dir);
    if (commitRes.code !== 0) {
      throw new Error(`git commit failed: ${commitRes.stderr.trim().slice(0, 300) || `exit ${commitRes.code}`}`);
    }
    const rev = await git(['rev-parse', 'HEAD'], opts.dir);
    if (rev.code !== 0) {
      throw new Error(`git rev-parse failed: ${rev.stderr.trim().slice(0, 300) || `exit ${rev.code}`}`);
    }
    return { committed: true, sha: rev.stdout.trim() };
  }
  const rev = await git(['rev-parse', 'HEAD'], opts.dir);
  if (rev.code !== 0) {
    throw new Error(`git rev-parse failed: ${rev.stderr.trim().slice(0, 300) || `exit ${rev.code}`}`);
  }
  return { committed: false, sha: rev.stdout.trim() };
}

/** True when the branch has commits ahead of base (or uncommitted edits). */
export async function hasChangesAgainstBase(dir: string, base: string): Promise<boolean> {
  const status = await git(['status', '--porcelain'], dir);
  if (status.code === 0 && status.stdout.trim()) return true;
  const ahead = await git(['rev-list', '--count', `${base}..HEAD`], dir);
  return ahead.code === 0 && Number(ahead.stdout.trim()) > 0;
}

/** Push a branch to `origin` (injecting token only for the command invocation). */
export async function pushBranch(opts: {
  dir: string;
  branch: string;
  token?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const url = await remoteUrl(opts.dir);
  if (!url) return { ok: false, error: 'Repository has no origin remote' };
  const target = authUrl(url, opts.token);
  const res = await git(['push', '-u', target, `HEAD:refs/heads/${opts.branch}`], opts.dir);
  if (res.code !== 0) {
    return { ok: false, error: scrubToken(res.stderr.trim() || res.stdout.trim() || 'git push failed', opts.token) };
  }
  return { ok: true };
}

/** Return changed files summary + unified diff between base and branch. Throws if Git cannot read the diff. */
export async function diffBranch(opts: {
  repoPath: string;
  base: string;
  branch: string;
  worktreePath?: string;
}): Promise<BranchDiff> {
  const cwd = opts.worktreePath && fs.existsSync(opts.worktreePath) ? opts.worktreePath : opts.repoPath;
  const hasOriginBase = (await git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${opts.base}`], cwd)).code === 0;
  const baseRef = hasOriginBase ? `origin/${opts.base}` : opts.base;
  const branchRef = (await git(['rev-parse', '--verify', '--quiet', `refs/heads/${opts.branch}`], cwd)).code === 0 ? opts.branch : 'HEAD';

  const [numstat, nameStatus, unified] = await Promise.all([
    git(['diff', '--numstat', `${baseRef}...${branchRef}`], cwd),
    git(['diff', '--name-status', `${baseRef}...${branchRef}`], cwd),
    git(['diff', `${baseRef}...${branchRef}`], cwd),
  ]);

  const failed = [numstat, nameStatus, unified].find((r) => r.code !== 0);
  if (failed) {
    const detail = failed.stderr.trim().slice(0, 300) || `git exited with code ${failed.code}`;
    throw new Error(`Git could not read changes for ${baseRef}...${branchRef}: ${detail}`);
  }

  const statusMap = new Map<string, string>();
  for (const line of nameStatus.stdout.split(/\r?\n/).filter(Boolean)) {
    const parts = line.split('\t');
    if (parts.length >= 2) statusMap.set(parts[parts.length - 1], parts[0]);
  }

  const files: DiffFileSummary[] = [];
  for (const line of numstat.stdout.split(/\r?\n/).filter(Boolean)) {
    const [add, del, file] = line.split('\t');
    if (!file) continue;
    files.push({
      path: file,
      additions: add === '-' ? 0 : Number(add) || 0,
      deletions: del === '-' ? 0 : Number(del) || 0,
      status: statusMap.get(file) ?? 'M',
    });
  }

  let diffText = unified.stdout;
  // If there are also uncommitted changes inside the worktree, include them
  if (opts.worktreePath && fs.existsSync(opts.worktreePath)) {
    const uncommitted = await git(['diff', 'HEAD'], opts.worktreePath);
    if (uncommitted.code !== 0) {
      const detail = uncommitted.stderr.trim().slice(0, 300) || `git exited with code ${uncommitted.code}`;
      throw new Error(`Git could not read uncommitted worktree changes: ${detail}`);
    }
    if (uncommitted.stdout.trim()) {
      diffText = diffText ? `${diffText}\n${uncommitted.stdout}` : uncommitted.stdout;
    }
  }

  return { base: opts.base, branch: opts.branch, files, diff: diffText.slice(0, 200_000) };
}

export async function isWorktreeClean(repoPath: string): Promise<boolean> {
  const res = await git(['status', '--porcelain'], repoPath);
  return res.code === 0 && !res.stdout.trim();
}

/** Merge `branch` into `base` inside `repoPath` with `--no-ff`. On conflict, aborts cleanly. */
export async function localMergeBranch(opts: {
  repoPath: string;
  base: string;
  branch: string;
  author?: Partial<GitAuthor>;
}): Promise<{ ok: true } | { ok: false; conflict: boolean; error: string }> {
  const checkout = await git(['checkout', opts.base], opts.repoPath);
  if (checkout.code !== 0) {
    return { ok: false, conflict: false, error: checkout.stderr.trim() || `Could not check out ${opts.base}` };
  }
  const merge = await git(
    [...authorArgs(opts.author), 'merge', '--no-ff', opts.branch, '-m', `Merge ${opts.branch} into ${opts.base}`],
    opts.repoPath
  );
  if (merge.code !== 0) {
    const out = `${merge.stdout}\n${merge.stderr}`;
    const conflict = /CONFLICT|Automatic merge failed|fix conflicts/i.test(out);
    await git(['merge', '--abort'], opts.repoPath).catch(() => undefined);
    return {
      ok: false,
      conflict,
      error: conflict ? 'Merge conflict with the base branch.' : out.trim().slice(0, 300) || 'Merge failed',
    };
  }
  return { ok: true };
}

/** Read `.github/pull_request_template.md` from a repo/worktree if present. */
export function readPrTemplate(repoPath: string): string | undefined {
  for (const rel of [
    '.github/pull_request_template.md',
    '.github/PULL_REQUEST_TEMPLATE.md',
    'pull_request_template.md',
    'PULL_REQUEST_TEMPLATE.md',
  ]) {
    const p = path.join(repoPath, ...rel.split('/'));
    if (fs.existsSync(p) && fs.statSync(p).isFile()) {
      return fs.readFileSync(p, 'utf8').trim();
    }
  }
  return undefined;
}

export async function commitCount(repoPath: string): Promise<number> {
  const res = await git(['rev-list', '--count', 'HEAD'], repoPath);
  return res.code === 0 ? Number(res.stdout.trim()) || 0 : 0;
}

/** Add `origin` to a Strata-managed local repo and push the base branch. */
export async function addOriginAndPush(opts: {
  repoPath: string;
  cloneUrl: string;
  base?: string;
  token?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const base = opts.base || (await baseBranch(opts.repoPath));
  const hasOrigin = await hasRemote(opts.repoPath);
  if (hasOrigin) {
    await git(['remote', 'set-url', 'origin', opts.cloneUrl], opts.repoPath);
  } else {
    await git(['remote', 'add', 'origin', opts.cloneUrl], opts.repoPath);
  }
  const pushTarget = authUrl(opts.cloneUrl, opts.token);
  const res = await git(['push', '-u', pushTarget, `${base}:refs/heads/${base}`], opts.repoPath);
  if (res.code !== 0) {
    return { ok: false, error: scrubToken(res.stderr.trim() || res.stdout.trim() || 'Push failed', opts.token) };
  }
  await git(['fetch', pushTarget, `+refs/heads/${base}:refs/remotes/origin/${base}`], opts.repoPath).catch(() => undefined);
  await git(['symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${base}`], opts.repoPath).catch(() => undefined);
  return { ok: true };
}

/** True when a remote git repository has zero branches/commits (safe to push local history to). */
export async function isRemoteEmpty(cloneUrl: string, token?: string): Promise<boolean> {
  const target = authUrl(cloneUrl, token);
  const res = await git(['ls-remote', '--heads', target]);
  return res.code === 0 && res.stdout.trim() === '';
}

/** Check whether a local project repo has any work (commits > 1, extra branches, active worktrees, or uncommitted edits). */
export async function localRepoHasWork(repoPath: string): Promise<{ hasWork: boolean; reason?: string }> {
  const count = await commitCount(repoPath);
  if (count > 1) {
    return { hasWork: true, reason: 'This local project already has commits. Create a new GitHub repo to push your existing work instead.' };
  }
  const branchesRes = await git(['branch', '--format=%(refname:short)'], repoPath);
  if (branchesRes.code === 0) {
    const branches = branchesRes.stdout
      .split(/\r?\n/)
      .map((b) => b.trim())
      .filter(Boolean);
    if (branches.length > 1) {
      return { hasWork: true, reason: 'This local project already has task branches. Create a new GitHub repo to push your existing work instead.' };
    }
  }
  const wtRes = await git(['worktree', 'list', '--porcelain'], repoPath);
  if (wtRes.code === 0) {
    const wtCount = wtRes.stdout
      .split(/\r?\n/)
      .filter((l) => l.startsWith('worktree ')).length;
    if (wtCount > 1) {
      return { hasWork: true, reason: 'This local project has active task worktrees. Create a new GitHub repo to push your existing work instead.' };
    }
  }
  const clean = await isWorktreeClean(repoPath);
  if (!clean) {
    return { hasWork: true, reason: 'This local project has uncommitted changes. Create a new GitHub repo to push your existing work instead.' };
  }
  return { hasWork: false };
}

/**
 * Link an untouched local repo to an existing GitHub repository by adding `origin` and fetching.
 * Never deletes `repoPath`, and refuses if any commits (>1), task branches, or worktrees exist.
 */
export async function linkExistingRemote(opts: {
  repoPath: string;
  cloneUrl: string;
  defaultBranch?: string;
  token?: string;
}): Promise<{ ok: boolean; error?: string; conflict?: boolean }> {
  const work = await localRepoHasWork(opts.repoPath);
  if (work.hasWork) {
    return { ok: false, conflict: true, error: work.reason };
  }

  const prevOrigin = (await git(['remote', 'get-url', 'origin'], opts.repoPath)).stdout.trim();
  const hadOrigin = !!prevOrigin;
  if (hadOrigin) {
    await git(['remote', 'set-url', 'origin', opts.cloneUrl], opts.repoPath);
  } else {
    await git(['remote', 'add', 'origin', opts.cloneUrl], opts.repoPath);
  }

  const target = authUrl(opts.cloneUrl, opts.token);
  const fetched = await git(['fetch', '--prune', target, '+refs/heads/*:refs/remotes/origin/*'], opts.repoPath);
  if (fetched.code !== 0) {
    // Roll back remote configuration on fetch failure so the local repo stays untouched
    if (hadOrigin) {
      await git(['remote', 'set-url', 'origin', prevOrigin], opts.repoPath).catch(() => undefined);
    } else {
      await git(['remote', 'remove', 'origin'], opts.repoPath).catch(() => undefined);
    }
    return { ok: false, error: scrubToken(fetched.stderr.trim() || fetched.stdout.trim() || 'Fetch failed', opts.token) };
  }

  let remoteDefault = opts.defaultBranch;
  if (!remoteDefault) {
    const sym = await git(['ls-remote', '--symref', target, 'HEAD'], opts.repoPath);
    const m = sym.stdout.match(/ref:\s+refs\/heads\/([^\s]+)\s+HEAD/);
    if (m?.[1]) remoteDefault = m[1];
  }
  if (!remoteDefault) {
    for (const candidate of ['main', 'master', 'develop']) {
      if ((await git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${candidate}`], opts.repoPath)).code === 0) {
        remoteDefault = candidate;
        break;
      }
    }
  }

  if (remoteDefault) {
    const hasRef = (await git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${remoteDefault}`], opts.repoPath)).code === 0;
    if (hasRef) {
      const prevBranch = (await git(['symbolic-ref', '--short', 'HEAD'], opts.repoPath)).stdout.trim();
      const co = await git(['checkout', '-B', remoteDefault, `refs/remotes/origin/${remoteDefault}`], opts.repoPath);
      if (co.code !== 0) {
        return { ok: false, error: scrubToken(co.stderr.trim() || 'Could not check out remote default branch', opts.token) };
      }
      await git(['branch', '--set-upstream-to', `origin/${remoteDefault}`, remoteDefault], opts.repoPath).catch(() => undefined);
      await git(['symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${remoteDefault}`], opts.repoPath).catch(() => undefined);
      if (prevBranch && prevBranch !== remoteDefault) {
        await git(['branch', '-D', prevBranch], opts.repoPath).catch(() => undefined);
      }
    }
  }

  // Ensure credentials are never stored in .git/config
  await git(['remote', 'set-url', 'origin', opts.cloneUrl], opts.repoPath).catch(() => undefined);
  await git(['config', 'core.longpaths', 'true'], opts.repoPath).catch(() => undefined);
  return { ok: true };
}

export async function removeWorktree(repoPath: string | undefined, dir: string): Promise<void> {
  if (!dir || !fs.existsSync(dir)) return;
  if (repoPath && (await isRepo(repoPath))) {
    await git(['worktree', 'remove', '--force', dir], repoPath).catch(() => undefined);
  }
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

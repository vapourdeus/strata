/* Shared Git + GitHub lifecycle: real project repos, worktrees, auto-commit/PR, merge & two-way PR sync. */
import fs from 'node:fs';
import type { AgentThread, Change, ChatMessage, Project, TaskComment, TaskItem } from '../../src/types/strata';
import { background, commit, type AppContext } from '../context';
import { upsert } from '../db/store';
import { compileRepo } from '../floorplan/compiler';
import { allMembers, closeItems, inboxItem, memberName, notify, ownerMemberId, projectLeadId, recipientFor } from '../inbox';
import {
  baseBranch,
  branchFor,
  changedFiles,
  commitWorktree,
  diffBranch,
  ensureProjectRepo,
  ensureWorktree,
  fetchOrigin,
  hasChangesAgainstBase,
  isStandaloneGitRepo,
  isWorktreeClean,
  localMergeBranch,
  pushBranch,
  readPrTemplate,
  removeWorktree,
  syncBaseFromOrigin,
  type BranchDiff,
  type GitAuthor,
} from '../runners/worktrees';
import { uid } from '../util';
import { runAiReview } from '../agents/review';
import { recordRunEvent } from '../agents/timeline';
import { pumpTaskQueue } from '../agents/queue';
import { GitHubClient, parseRepo } from './github';

type ThreadRow = AgentThread & { worktreePath?: string };

const floorplanRunning = new Set<string>();

/** Re-scan the project's real repository with Floorplan in the background after any merge into base. */
export function refreshProjectFloorplan(ctx: AppContext, project?: Project): void {
  if (!project?.repoPath) return;
  if (floorplanRunning.has(project.id)) return;
  const slug = project.floorplanSlug || project.id;
  floorplanRunning.add(project.id);
  background(ctx, 'Floorplan rescan after merge', async () => {
    try {
      const latest = ((await ctx.store.get('projects', project.id)) as Project | undefined) ?? project;
      if (!latest.repoPath || !fs.existsSync(latest.repoPath)) return;
      const res = await compileRepo({
        root: ctx.config.root,
        dataDir: ctx.config.dataDir,
        slug: latest.floorplanSlug || slug,
        repoPath: latest.repoPath,
        name: latest.name,
        summary: latest.summary || `${latest.name} repository`,
      });
      if (!res.ok || !res.url) return;
      const versionedUrl = `${res.url}?v=${Date.now()}`;
      const out: Change[] = [
        upsert('projects', { ...latest, floorplanSlug: res.slug, floorplanUrl: versionedUrl, floorplanNote: res.note }),
      ];
      const bps = (await ctx.store.all('blueprints')).filter((b) => b.projectId === latest.id);
      if (bps[0]) {
        out.push(
          upsert('blueprints', {
            ...bps[0],
            updatedAt: new Date().toISOString(),
            ...(res.files.length ? { files: res.files.slice(0, 12) } : {}),
          })
        );
      }
      await commit(ctx, out);
    } catch {
      /* non-fatal background rescan */
    } finally {
      floorplanRunning.delete(project.id);
    }
  });
}

export const CONFLICT_RESUME_PROMPT =
  'The base branch moved. Merge it into your branch, fix the conflicts and run the tests.';

export const TASK_WORKTREE_INSTRUCTION = (branch: string) =>
  `You work in a git worktree on branch ${branch}. Install dependencies and run the tests yourself. Never ask the user to run commands: they test your work with the Preview button in Strata. Do not push or open pull requests: Strata does that. As you complete items in the task checklist, mark them done by emitting a strata-action block: \`\`\`strata-action\n{"action":"update_task","taskId":"<taskId>","checkItems":["<item-id-or-text>"]}\n\`\`\`. If the app needs a start command that is not in package.json, write it on its own line as \`Start command: <command>\`.`;

export function extractStartCommand(text: string): string | undefined {
  const m = text.match(/^Start command:\s*(.+)$/im);
  const cmd = m?.[1]?.trim().replace(/^`|`$/g, '').trim();
  return cmd && cmd.length <= 200 ? cmd : undefined;
}

/** Resolve the acting member's git commit author name and email, falling back to Strata <strata@localhost>. */
export async function memberGitAuthor(ctx: AppContext, memberId?: string): Promise<GitAuthor> {
  if (memberId) {
    const users = await ctx.access.listUsers().catch(() => []);
    const u = users.find((x) => x.memberId === memberId || x.id === memberId);
    if (u?.name && u?.email) return { name: u.name, email: u.email };
    const roster = await allMembers(ctx).catch(() => []);
    const m = roster.find((x) => x.id === memberId);
    if (m?.name) return { name: m.name, email: `${m.handle.replace(/^@/, '') || m.id}@strata.local` };
  }
  return { name: 'Strata', email: 'strata@localhost' };
}

export async function githubForProject(
  ctx: AppContext,
  project: Project
): Promise<{ repo: { owner: string; repo: string } | null; client?: GitHubClient; token?: string }> {
  const repo = parseRepo(project.repoUrl);
  const token = await ctx.auth.accessToken('github');
  const client = token ? (ctx.githubClient ? ctx.githubClient(token) : new GitHubClient(token, ctx.fetch)) : undefined;
  return { repo, client, token };
}

/** Ensure a project has a real git repository on disk and persist repoPath + repoManaged onto the Project record. */
export async function ensureProjectRepoSaved(
  ctx: AppContext,
  project: Project,
  actorId?: string,
  origin?: string
): Promise<{ project: Project; created: boolean; changes: Change[] }> {
  const author = await memberGitAuthor(ctx, actorId);
  const { repoPath, created } = await ensureProjectRepo({
    dataDir: ctx.config.dataDir,
    projectId: project.id,
    name: project.name,
    repoPath: project.repoPath,
    author,
  });
  if (project.repoPath !== repoPath) {
    const updated: Project = { ...project, repoPath, repoManaged: project.repoManaged ?? true };
    const changes = await commit(ctx, [upsert('projects', updated)], origin);
    return { project: updated, created, changes };
  }
  return { project, created, changes: [] };
}

/** Create or reuse a task's worktree from the project's real repository & current base branch. */
export async function prepareTaskWorktree(
  ctx: AppContext,
  project: Project,
  task: TaskItem,
  actorId?: string,
  origin?: string
): Promise<{ path: string; branch: string; base: string; repoPath: string; project: Project; changes: Change[] }> {
  const author = await memberGitAuthor(ctx, actorId);
  const { repo, client, token } = await githubForProject(ctx, project);
  let githubDefaultBranch: string | undefined;
  if (repo && client) {
    const info = await client.getRepo(repo.owner, repo.repo).catch(() => null);
    if (info?.defaultBranch) githubDefaultBranch = info.defaultBranch;
  }

  const wt = await ensureWorktree({
    dataDir: ctx.config.dataDir,
    projectId: project.id,
    projectName: project.name,
    taskId: task.id,
    repoPath: project.repoPath,
    branch: task.branch || branchFor(task.id),
    author,
    githubDefaultBranch,
    token,
  });

  let updatedProject = project;
  let changes: Change[] = [];
  if (project.repoPath !== wt.repoPath) {
    updatedProject = { ...project, repoPath: wt.repoPath, repoManaged: project.repoManaged ?? true };
    changes = await commit(ctx, [upsert('projects', updatedProject)], origin);
  }
  return { path: wt.path, branch: wt.branch, base: wt.base, repoPath: wt.repoPath, project: updatedProject, changes };
}

/** Human-readable reason when GitHub blocks a merge. */
export function friendlyMergeBlock(raw: string, checksStatus?: 'passing' | 'running' | 'failing', mergeableState?: string): string {
  const lower = raw.toLowerCase();
  if (/review|approval|approved/i.test(lower)) return 'Waiting for required review on GitHub';
  if (/check|status|ci/i.test(lower) || checksStatus === 'running') return 'Checks running on GitHub';
  if (checksStatus === 'failing') return 'Checks failing on GitHub';
  if (/conflict|mergeable|dirty/i.test(lower) || mergeableState === 'dirty') return 'Branch has conflicts with base';
  if (/behind|out of date/i.test(lower) || mergeableState === 'behind') return 'Branch is behind the base branch';
  if (/protected|branch protection/i.test(lower)) return raw;
  return raw || 'Merge blocked by GitHub branch rules';
}

/**
 * Called when an agent task run completes cleanly:
 * - Commits any uncommitted worktree edits with `<task title> (<task id>)`
 * - If GitHub is connected: pushes the branch and opens (or updates) one PR per task
 * - Moves the task to In review and notifies the reviewer
 * - Never fails silently: posts push/PR errors to the task thread + assignee Inbox
 */
export async function finalizeTaskRun(
  ctx: AppContext,
  opts: {
    task: TaskItem;
    thread: ThreadRow;
    summary: string;
    actorId?: string;
    origin?: string;
  }
): Promise<TaskItem> {
  const { thread, summary, actorId, origin } = opts;
  let task = (await ctx.store.get('tasks', opts.task.id)) as TaskItem | undefined;
  if (!task) return opts.task;
  const project = (await ctx.store.get('projects', task.projectId)) as Project | undefined;
  if (!project) return task;

  const worktreePath = thread.worktreePath;
  const branch = task.branch || thread.branch || branchFor(task.id);
  const author = await memberGitAuthor(ctx, actorId ?? task.assigneeId);

  let committedAny = false;
  if (worktreePath) {
    try {
      const cRes = await commitWorktree({
        dir: worktreePath,
        message: `${task.title} (${task.id})`,
        author,
      });
      committedAny = cRes.committed;
    } catch (e) {
      await reportGitError(ctx, task, thread, `Could not commit changes: ${(e as Error).message}`);
      return task;
    }
  }

  const { repo, client, token } = await githubForProject(ctx, project);
  let nextPr = task.pr;

  if (repo && client && worktreePath) {
    const repoInfo = await client.getRepo(repo.owner, repo.repo).catch(() => null);
    const base = await baseBranch(project.repoPath || worktreePath, repoInfo?.defaultBranch);
    const hasDiff = committedAny || (await hasChangesAgainstBase(worktreePath, base));

    if (hasDiff || task.pr) {
      const pushed = await pushBranch({ dir: worktreePath, branch, token });
      if (!pushed.ok) {
        await reportGitError(ctx, task, thread, `Could not push branch ${branch} to GitHub: ${pushed.error}`);
        return task;
      }

      if (!task.pr) {
        try {
          const template = readPrTemplate(worktreePath) ?? (project.repoPath ? readPrTemplate(project.repoPath) : undefined);
          const bodyParts = [
            task.description?.trim(),
            summary.trim() ? `## Summary\n\n${summary.trim()}` : '',
            template ? `---\n\n${template}` : '',
          ].filter(Boolean);
          const created = await client.createPull(repo.owner, repo.repo, branch, base, task.title, bodyParts.join('\n\n'));
          nextPr = {
            number: created.number,
            title: created.title,
            url: created.url,
            state: 'open',
            checksPassing: true,
            checksStatus: 'passing',
            approvedBy: [],
            merged: false,
            mergeableState: created.mergeableState,
            syncedCommentIds: [],
          };
        } catch (e) {
          await reportGitError(ctx, task, thread, `Branch ${branch} pushed, but opening a pull request failed: ${(e as Error).message}`);
          return task;
        }
      } else {
        // Updating an existing PR clears any stale blockedReason until the next sync
        nextPr = { ...task.pr, state: 'open', blockedReason: undefined };
      }
    }
  }

  const toReview = task.status === 'In progress';
  const nextTask: TaskItem = {
    ...task,
    branch,
    ...(nextPr ? { pr: nextPr } : {}),
    ...(toReview ? { status: 'In review' as const } : {}),
  };
  await commit(ctx, [upsert('tasks', nextTask)], origin);

  if (worktreePath) {
    const baseForFiles = project.repoPath ? await baseBranch(project.repoPath).catch(() => undefined) : undefined;
    const files = await changedFiles(worktreePath, baseForFiles).catch(() => []);
    if (files.length) {
      await recordRunEvent(ctx.store, nextTask.id, {
        kind: 'files',
        summary: `Changed ${files.length} file${files.length === 1 ? '' : 's'}`,
        files,
      }).catch(() => undefined);
    }
  }
  await recordRunEvent(ctx.store, nextTask.id, {
    kind: 'finished',
    summary: toReview ? 'Task moved to In review' : 'Task run finalized',
  }).catch(() => undefined);

  if (toReview) {
    await notify(ctx, [
      inboxItem({
        projectId: task.projectId,
        recipientId: await recipientFor(ctx, nextTask),
        kind: 'review',
        title: `Ready for review: ${task.title}`,
        body: nextPr ? `${task.id} · PR #${nextPr.number}` : task.id,
        taskId: task.id,
        threadId: thread.id,
      }),
    ]);
    const autoReview = project.aiReviewEnabled === true || (project.aiReviewEnabled !== false && ctx.config.runnerMode !== 'local');
    if (autoReview) {
      background(ctx, 'AI review', () => runAiReview(ctx, nextTask.id));
    }
  }
  return nextTask;
}

async function reportGitError(ctx: AppContext, task: TaskItem, thread: ThreadRow, message: string) {
  const latest = (await ctx.store.get('threads', thread.id)) as ThreadRow | undefined;
  if (latest) {
    const errMsg: ChatMessage = {
      id: uid('m'),
      role: 'agent',
      senderName: 'Strata',
      timestamp: new Date().toISOString(),
      text: message,
      linkedTaskId: task.id,
    };
    await commit(ctx, [upsert('threads', { ...latest, updatedAt: new Date().toISOString(), messages: [...latest.messages, errMsg] })]);
  }
  await notify(ctx, [
    inboxItem({
      projectId: task.projectId,
      recipientId: task.assigneeId,
      kind: 'note',
      title: `Git sync issue on ${task.id}`,
      body: message,
      taskId: task.id,
      threadId: thread.id,
    }),
  ]);
}

/** Return the file list and unified diff (`git diff <base>...<branch>`) for a task. */
export async function getTaskDiff(ctx: AppContext, taskId: string): Promise<BranchDiff | { error: string; status: number }> {
  const task = (await ctx.store.get('tasks', taskId)) as TaskItem | undefined;
  if (!task) return { error: 'Task not found', status: 404 };
  const project = (await ctx.store.get('projects', task.projectId)) as Project | undefined;
  if (!project?.repoPath) return { error: 'This project does not have a repository yet', status: 404 };
  let thread = (await ctx.store.allInternal('threads')).find((t) => t.linkedTaskId === task.id) as ThreadRow | undefined;
  const branch = task.branch || thread?.branch;
  if (!branch) return { error: 'This task does not have a branch yet', status: 404 };
  if (thread?.worktreePath && isStandaloneGitRepo(thread.worktreePath)) {
    const wt = await prepareTaskWorktree(ctx, project, task, task.assigneeId).catch(() => null);
    if (wt) thread = { ...thread, worktreePath: wt.path, branch: wt.branch };
  }

  const { repo, client } = await githubForProject(ctx, project);
  let githubDefaultBranch: string | undefined;
  if (repo && client) {
    const info = await client.getRepo(repo.owner, repo.repo).catch(() => null);
    githubDefaultBranch = info?.defaultBranch;
  }
  const base = await baseBranch(project.repoPath, githubDefaultBranch);
  try {
    return await diffBranch({ repoPath: project.repoPath, base, branch, worktreePath: thread?.worktreePath });
  } catch (e) {
    return { error: (e as Error).message, status: 500 };
  }
}

export type ApproveResult =
  | { ok: true; changes: Change[]; note: string; remote: boolean }
  | { ok: false; status: 400 | 403 | 404 | 409; error: string; conflict?: boolean; blocked?: boolean; changes?: Change[] };

/**
 * Approve a task:
 * - Local: merges task branch into base with `git merge --no-ff` (refusing if imported folder is dirty;
 *   on conflict aborts, moves back to In progress, and resumes the agent via `onConflictResume`).
 * - GitHub: merges through the GitHub API (never pushes to base), shows GitHub's refusal reason if blocked.
 * - After merge: fetches origin (if GitHub), stops preview, removes worktree, marks task Done.
 */
export async function approveTaskMerge(
  ctx: AppContext,
  opts: {
    taskId: string;
    actorId: string;
    note?: string;
    origin?: string;
    onConflictResume?: (task: TaskItem, actorId: string) => Promise<void>;
  }
): Promise<ApproveResult> {
  const task = (await ctx.store.get('tasks', opts.taskId)) as TaskItem | undefined;
  if (!task) return { ok: false, status: 404, error: 'Task not found' };
  if (task.pr?.merged) return { ok: false, status: 409, error: 'Already merged' };

  const reviewer = await recipientFor(ctx, task);
  const owner = await ownerMemberId(ctx);
  const lead = await projectLeadId(ctx, task.projectId);
  const mode = await ctx.access.mode();
  const isSolo = mode === 'local';
  if (!isSolo && opts.actorId !== reviewer && opts.actorId !== task.reviewerId && opts.actorId !== owner && opts.actorId !== lead) {
    return { ok: false, status: 403, error: 'Only the reviewer or the owner can approve this' };
  }

  const project = (await ctx.store.get('projects', task.projectId)) as Project | undefined;
  let thread = (await ctx.store.allInternal('threads')).find((t) => t.linkedTaskId === task.id) as ThreadRow | undefined;
  const name = await memberName(ctx, opts.actorId);
  const author = await memberGitAuthor(ctx, opts.actorId);

  // Stop any running preview for this task before removing worktree / merging
  await ctx.previews?.stopByTarget(task.id).catch(() => undefined);

  // Upgrade legacy pre-migration standalone scratch repo into a real project worktree before merging.
  if (project && thread?.worktreePath && isStandaloneGitRepo(thread.worktreePath)) {
    const wt = await prepareTaskWorktree(ctx, project, task, opts.actorId, opts.origin).catch(() => null);
    if (wt) thread = { ...thread, worktreePath: wt.path, branch: wt.branch };
  }

  // Ensure any trailing edits in the worktree are committed before merging; abort and preserve the worktree if commit fails.
  let committedTrailing = false;
  if (thread?.worktreePath && fs.existsSync(thread.worktreePath)) {
    try {
      const cRes = await commitWorktree({ dir: thread.worktreePath, message: `${task.title} (${task.id})`, author });
      committedTrailing = cRes.committed;
    } catch (e) {
      return {
        ok: false,
        status: 409,
        error: `Could not commit pending worktree changes before approval (worktree preserved): ${(e as Error).message}`,
      };
    }
  }

  const { repo, client, token } = project ? await githubForProject(ctx, project) : { repo: null, client: undefined, token: undefined };

  // --- GitHub-backed merge (through GitHub API only, never pushing to base) ---
  if (repo && client && task.pr) {
    if (task.pr.merged) {
      return { ok: false, status: 409, error: 'Already merged' };
    }
    if (committedTrailing && thread?.worktreePath && task.branch) {
      const pushed = await pushBranch({ dir: thread.worktreePath, branch: task.branch, token });
      if (!pushed.ok) {
        return {
          ok: false,
          status: 409,
          error: `Committed trailing edits locally, but could not push ${task.branch} before merge (worktree preserved): ${pushed.error}`,
        };
      }
    }
    const res = await client.merge(repo.owner, repo.repo, task.pr.number);
    if (!res.merged) {
      const reason = friendlyMergeBlock(res.message, task.pr.checksStatus, task.pr.mergeableState);
      const isConflictOrBehind =
        /conflict|mergeable|dirty|behind|out of date/i.test(res.message) ||
        task.pr.mergeableState === 'dirty' ||
        task.pr.mergeableState === 'behind';
      const updatedTask: TaskItem = {
        ...task,
        status: isConflictOrBehind ? 'In progress' : 'In review',
        pr: { ...task.pr, blockedReason: reason },
      };
      const changes = await commit(ctx, [upsert('tasks', updatedTask)], opts.origin);
      if (isConflictOrBehind && opts.onConflictResume) {
        await opts.onConflictResume(updatedTask, opts.actorId);
      }
      return { ok: false, status: 409, error: reason, blocked: true, conflict: isConflictOrBehind, changes };
    }

    if (project?.repoPath) {
      await fetchOrigin(project.repoPath, token).catch(() => undefined);
      if (project.repoManaged) {
        await syncBaseFromOrigin(project.repoPath).catch(() => undefined);
      }
    }
    if (thread?.worktreePath) {
      await removeWorktree(project?.repoPath, thread.worktreePath).catch(() => undefined);
    }
    const comment: TaskComment = {
      id: uid('cm'),
      authorId: opts.actorId,
      timestamp: new Date().toISOString(),
      body: opts.note?.trim() ? `Approved and merged PR #${task.pr.number}: ${opts.note.trim()}` : `Approved and merged PR #${task.pr.number}.`,
    };
    const out: Change[] = [
      upsert('tasks', {
        ...task,
        status: 'Done',
        pr: { ...task.pr, merged: true, state: 'merged', blockedReason: undefined },
        comments: [...task.comments, comment],
      }),
    ];
    if (thread?.worktreePath) {
      out.push(upsert('threads', { ...thread, worktreePath: undefined }));
    }
    const changes = await commit(ctx, out, opts.origin);
    changes.push(...(await closeItems(ctx, (i) => i.kind === 'review' && i.taskId === task.id, opts.actorId, opts.origin)));
    if (task.assigneeId !== opts.actorId) {
      changes.push(
        ...(await notify(ctx, [
          inboxItem({
            projectId: task.projectId,
            recipientId: task.assigneeId,
            kind: 'note',
            title: `${name} approved ${task.id}`,
            body: task.title,
            taskId: task.id,
          }),
        ]))
      );
    }
    refreshProjectFloorplan(ctx, project);
    background(ctx, 'Pump task queue', async () => {
      await pumpTaskQueue(ctx, task.projectId).catch(() => undefined);
    });
    return { ok: true, changes, note: `Merged ${repo.owner}/${repo.repo}#${task.pr.number} on GitHub.`, remote: true };
  }

  // --- Local merge (no GitHub PR) ---
  const branch = task.branch || thread?.branch;
  if (project?.repoPath && branch) {
    // Refuse if repoPath is the user's own imported folder and has uncommitted changes
    if (!project.repoManaged && !(await isWorktreeClean(project.repoPath))) {
      return {
        ok: false,
        status: 409,
        error: 'Your project folder has unsaved changes. Commit or stash them, then approve.',
      };
    }

    const base = await baseBranch(project.repoPath);
    const merged = await localMergeBranch({ repoPath: project.repoPath, base, branch, author });
    if (!merged.ok) {
      if (merged.conflict) {
        const conflictComment: TaskComment = {
          id: uid('cm'),
          authorId: opts.actorId,
          timestamp: new Date().toISOString(),
          body: 'Merge conflict with the base branch. Resumed the agent to resolve conflicts and re-run tests.',
        };
        const updatedTask: TaskItem = { ...task, status: 'In progress', comments: [...task.comments, conflictComment] };
        const changes = await commit(ctx, [upsert('tasks', updatedTask)], opts.origin);
        changes.push(...(await closeItems(ctx, (i) => i.kind === 'review' && i.taskId === task.id, opts.actorId, opts.origin)));
        if (opts.onConflictResume) {
          await opts.onConflictResume(updatedTask, opts.actorId);
        }
        return {
          ok: false,
          status: 409,
          conflict: true,
          error: 'Merge conflict with the base branch. The agent has been resumed to fix it.',
          changes,
        };
      }
      return { ok: false, status: 409, error: merged.error };
    }

    if (thread?.worktreePath) {
      await removeWorktree(project.repoPath, thread.worktreePath).catch(() => undefined);
    }
  }

  const comment: TaskComment = {
    id: uid('cm'),
    authorId: opts.actorId,
    timestamp: new Date().toISOString(),
    body: opts.note?.trim() ? `Approved: ${opts.note.trim()}` : 'Approved and merged.',
  };
  const out: Change[] = [
    upsert('tasks', {
      ...task,
      status: 'Done',
      ...(task.pr ? { pr: { ...task.pr, merged: true, state: 'merged', blockedReason: undefined } } : {}),
      comments: [...task.comments, comment],
    }),
  ];
  if (thread?.worktreePath) {
    out.push(upsert('threads', { ...thread, worktreePath: undefined }));
  }
  const changes = await commit(ctx, out, opts.origin);
  changes.push(...(await closeItems(ctx, (i) => i.kind === 'review' && i.taskId === task.id, opts.actorId, opts.origin)));
  if (task.assigneeId !== opts.actorId) {
    changes.push(
      ...(await notify(ctx, [
        inboxItem({
          projectId: task.projectId,
          recipientId: task.assigneeId,
          kind: 'note',
          title: `${name} approved ${task.id}`,
          body: task.title,
          taskId: task.id,
        }),
      ]))
    );
  }
  refreshProjectFloorplan(ctx, project);
  background(ctx, 'Pump task queue', async () => {
    await pumpTaskQueue(ctx, task.projectId).catch(() => undefined);
  });
  return { ok: true, changes, note: branch ? `Merged ${branch} into the project repository.` : 'Approved and marked done.', remote: false };
}

/**
 * Two-way GitHub PR sync for a project (Spec §5):
 * - Updates PR state (merged outside Strata -> Done; closed without merging -> thread note)
 * - Updates checks, approvals, mergeable_state (`behind` / `dirty`)
 * - Syncs GitHub review comments and "changes requested" reviews into the task thread + assignee Inbox (deduped by id)
 * - Leaves PRs opened by hand for non-task branches untouched
 */
export async function syncProjectPullRequests(
  ctx: AppContext,
  projectId: string,
  origin?: string
): Promise<{ matched: number; changes: Change[]; error?: string; status?: number }> {
  const project = (await ctx.store.get('projects', projectId)) as Project | undefined;
  if (!project) return { matched: 0, changes: [], error: 'Project not found', status: 404 };
  const { repo, client, token } = await githubForProject(ctx, project);
  if (!repo) return { matched: 0, changes: [], error: 'Link a GitHub repository to this project first', status: 400 };
  if (!client) return { matched: 0, changes: [], error: 'Connect GitHub in Connectors first', status: 409 };

  const pulls = await client.pulls(repo.owner, repo.repo, 'all');
  const tasks = (await ctx.store.all('tasks')).filter((t) => t.projectId === project.id && t.branch);
  const threads = (await ctx.store.allInternal('threads')).filter((th) => th.projectId === project.id) as ThreadRow[];
  const out: Change[] = [];
  const inboxNotes: ReturnType<typeof inboxItem>[] = [];
  let matched = 0;
  let anyMerged = false;

  for (const t of tasks) {
    const summary = pulls.find((p) => p.head === t.branch || (t.pr && p.number === t.pr.number));
    if (!summary) continue;
    matched++;

    const detail = await client.pullDetail(repo.owner, repo.repo, summary.number).catch(() => summary);
    const checksStat = await client.checksStatus(repo.owner, repo.repo, detail.sha).catch(() => 'passing' as const);
    const [reviews, comments] = await Promise.all([
      client.reviews(repo.owner, repo.repo, detail.number).catch(() => []),
      client.reviewComments(repo.owner, repo.repo, detail.number).catch(() => []),
    ]);

    const approvedBy = [...new Set([...(t.pr?.approvedBy ?? []), ...reviews.filter((r) => r.state === 'APPROVED').map((r) => r.user)])];
    const seen = new Set(t.pr?.syncedCommentIds ?? []);
    const thread = threads.find((th) => th.linkedTaskId === t.id);
    const newThreadMsgs: ChatMessage[] = [];

    // Sync "changes requested" reviews (deduped by id)
    for (const rev of reviews) {
      if (rev.state !== 'CHANGES_REQUESTED' || seen.has(rev.id)) continue;
      seen.add(rev.id);
      const body = rev.body || 'Requested changes on GitHub.';
      newThreadMsgs.push({
        id: uid('m'),
        role: 'human',
        senderName: rev.user,
        timestamp: new Date().toISOString(),
        text: `GitHub review (changes requested): ${body}`,
        linkedTaskId: t.id,
      });
      inboxNotes.push(
        inboxItem({
          projectId: t.projectId,
          recipientId: t.assigneeId,
          kind: 'note',
          title: `${rev.user} requested changes on PR #${detail.number}`,
          body,
          taskId: t.id,
          threadId: thread?.id,
        })
      );
    }

    // Sync line-level PR review comments (deduped by id)
    for (const rc of comments) {
      if (!rc.body || seen.has(rc.id)) continue;
      seen.add(rc.id);
      const loc = rc.path ? `${rc.path}${rc.line ? `:${rc.line}` : ''}` : `PR #${detail.number}`;
      newThreadMsgs.push({
        id: uid('m'),
        role: 'human',
        senderName: rc.user,
        timestamp: new Date().toISOString(),
        text: `GitHub comment on ${loc}: ${rc.body}`,
        linkedTaskId: t.id,
      });
      inboxNotes.push(
        inboxItem({
          projectId: t.projectId,
          recipientId: t.assigneeId,
          kind: 'note',
          title: `${rc.user} commented on PR #${detail.number}`,
          body: `${loc}: ${rc.body}`,
          taskId: t.id,
          threadId: thread?.id,
        })
      );
    }

    // Closed without merging
    const wasOpen = t.pr?.state !== 'closed' && !t.pr?.merged;
    const closedUnmerged = !detail.merged && detail.state === 'closed';
    if (closedUnmerged && wasOpen && !seen.has(`closed-${detail.number}`)) {
      seen.add(`closed-${detail.number}`);
      newThreadMsgs.push({
        id: uid('m'),
        role: 'agent',
        senderName: 'Strata',
        timestamp: new Date().toISOString(),
        text: `PR #${detail.number} was closed on GitHub without merging.`,
        linkedTaskId: t.id,
      });
    }

    // Merged outside Strata
    if (detail.merged && !t.pr?.merged) {
      await ctx.previews?.stopByTarget(t.id).catch(() => undefined);
      if (project.repoPath) {
        await fetchOrigin(project.repoPath, token).catch(() => undefined);
        if (project.repoManaged) {
          await syncBaseFromOrigin(project.repoPath).catch(() => undefined);
        }
        refreshProjectFloorplan(ctx, project);
      }
      if (thread?.worktreePath) {
        await removeWorktree(project.repoPath, thread.worktreePath).catch(() => undefined);
      }
    }

    let blockedReason = t.pr?.blockedReason;
    if (detail.merged) blockedReason = undefined;
    else if (checksStat === 'running') blockedReason = 'Checks running';
    else if (checksStat === 'failing') blockedReason = 'Checks failing';
    else if (detail.mergeableState === 'dirty') blockedReason = 'Branch has merge conflicts';
    else if (detail.mergeableState === 'behind') blockedReason = 'Branch is behind base';
    else if (detail.mergeableState === 'clean') blockedReason = undefined;

    const nextPr: NonNullable<TaskItem['pr']> = {
      number: detail.number,
      title: detail.title,
      url: detail.url,
      state: detail.merged ? 'merged' : detail.state === 'closed' ? 'closed' : 'open',
      checksPassing: checksStat === 'passing',
      checksStatus: checksStat,
      approvedBy,
      merged: detail.merged,
      mergeableState: detail.mergeableState,
      blockedReason,
      syncedCommentIds: [...seen],
    };

    const nextStatus = detail.merged ? 'Done' : t.status === 'Done' ? t.status : 'In review';
    if (detail.merged && t.status !== 'Done') anyMerged = true;
    out.push(upsert('tasks', { ...t, status: nextStatus, pr: nextPr }));

    if (thread && (newThreadMsgs.length > 0 || (detail.merged && thread.worktreePath))) {
      out.push(
        upsert('threads', {
          ...thread,
          ...(detail.merged ? { worktreePath: undefined } : {}),
          ...(newThreadMsgs.length ? { updatedAt: new Date().toISOString(), messages: [...thread.messages, ...newThreadMsgs] } : {}),
        })
      );
    }
  }

  const changes = out.length ? await commit(ctx, out, origin) : [];
  if (inboxNotes.length) changes.push(...(await notify(ctx, inboxNotes)));
  if (anyMerged) {
    background(ctx, 'Pump task queue', async () => {
      await pumpTaskQueue(ctx, project.id).catch(() => undefined);
    });
  }
  return { matched, changes };
}

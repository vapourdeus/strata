/* Two-way GitHub issues sync: import open issues as tasks, close issues when tasks reach Done, mark tasks Done when issues close, and push new tasks back when enabled. */
import type { Change, Project, TaskItem } from '../../src/types/strata';
import { commit, type AppContext } from '../context';
import { upsert } from '../db/store';
import { ownerMemberId } from '../inbox';
import { reserveTaskIds } from '../taskIds';
import { GitHubClient, parseRepo } from './github';

export type IssueSyncResult =
  | {
      ok: true;
      imported: number;
      closedIssues: number;
      completedTasks: number;
      pushed: number;
      changes: Change[];
    }
  | {
      ok: false;
      error: string;
      status: 400 | 404 | 502;
    };

export async function syncProjectIssues(ctx: AppContext, projectId: string, origin?: string): Promise<IssueSyncResult> {
  const project = (await ctx.store.get('projects', projectId)) as Project | undefined;
  if (!project) return { ok: false, error: 'Project not found', status: 404 };

  const repo = parseRepo(project.repoUrl);
  if (!repo) return { ok: false, error: 'Project has no GitHub repository configured', status: 400 };

  const token = (await ctx.auth.accessToken('github')) ?? '';
  if (!token && !ctx.githubClient) {
    return { ok: false, error: 'Connect GitHub in Settings before syncing issues', status: 400 };
  }
  const gh = ctx.githubClient ? ctx.githubClient(token) : new GitHubClient(token, ctx.fetch);

  const label = project.issueSync?.label?.trim() || undefined;
  let issues;
  try {
    issues = await gh.listIssues(repo.owner, repo.repo, { state: 'all', labels: label });
  } catch (e) {
    return { ok: false, error: (e as Error).message, status: 502 };
  }

  const allTasks = (await ctx.store.all('tasks')).filter((t) => t.projectId === projectId);
  const byNumber = new Map<number, TaskItem>();
  for (const t of allTasks) {
    if (t.githubIssue?.number) byNumber.set(t.githubIssue.number, t);
  }

  const changes: Change[] = [];
  let imported = 0;
  let closedIssues = 0;
  let completedTasks = 0;
  let pushed = 0;

  // 1) Identify new open issues to import so we can reserve task IDs once.
  const toImport = issues.filter((i) => i.state === 'open' && !byNumber.has(i.number));
  if (toImport.length > 0) {
    const assigneeId = await ownerMemberId(ctx);
    const { ids, release } = await reserveTaskIds(ctx, toImport.length);
    try {
      toImport.forEach((issue, idx) => {
        const task: TaskItem = {
          id: ids[idx],
          projectId,
          title: issue.title.slice(0, 200),
          milestone: project.milestones[0] ?? '',
          status: 'Ready',
          assigneeId,
          description: issue.body || `Imported from GitHub issue #${issue.number}.`,
          checklist: [],
          comments: [],
          githubIssue: { number: issue.number, url: issue.url, state: 'open' },
          startWeek: 1,
          durationWeeks: 1,
        };
        changes.push(upsert('tasks', task));
        byNumber.set(issue.number, task);
        imported += 1;
      });
    } finally {
      release();
    }
  }

  // 2) Reconcile state between existing linked tasks and GitHub issues.
  for (const issue of issues) {
    const existing = byNumber.get(issue.number);
    if (!existing) continue;
    if (issue.state === 'closed' && existing.status !== 'Done') {
      const updated: TaskItem = {
        ...existing,
        status: 'Done',
        githubIssue: { number: issue.number, url: issue.url, state: 'closed' },
      };
      changes.push(upsert('tasks', updated));
      completedTasks += 1;
    } else if (existing.status === 'Done' && issue.state === 'open') {
      await gh.updateIssue(repo.owner, repo.repo, issue.number, { state: 'closed' });
      const updated: TaskItem = {
        ...existing,
        githubIssue: { number: issue.number, url: issue.url, state: 'closed' },
      };
      changes.push(upsert('tasks', updated));
      closedIssues += 1;
    } else if (existing.githubIssue?.state !== issue.state) {
      const updated: TaskItem = {
        ...existing,
        githubIssue: { number: issue.number, url: issue.url, state: issue.state },
      };
      changes.push(upsert('tasks', updated));
    }
  }

  // 3) Push new local tasks back to GitHub when two-way sync is enabled.
  if (project.issueSync?.enabled) {
    const unlinked = allTasks.filter((t) => !t.githubIssue && t.status !== 'Done');
    for (const task of unlinked) {
      const created = await gh.createIssue(
        repo.owner,
        repo.repo,
        task.title,
        task.description,
        label ? [label] : undefined
      );
      const updated: TaskItem = {
        ...task,
        githubIssue: { number: created.number, url: created.url, state: created.state },
      };
      changes.push(upsert('tasks', updated));
      pushed += 1;
    }
  }

  const nextProject: Project = {
    ...project,
    issueSync: {
      enabled: project.issueSync?.enabled ?? true,
      ...(label ? { label } : {}),
      lastSyncedAt: new Date().toISOString(),
    },
  };
  changes.push(upsert('projects', nextProject));

  const committed = await commit(ctx, changes, origin);
  return { ok: true, imported, closedIssues, completedTasks, pushed, changes: committed };
}

/*
 * Second-model AI pull request review.
 * Picks a different provider from the task's authoring runner, inspects the task diff,
 * description, and checklist, records a structured review on the task, and posts a task comment.
 */
import type { AgentModelId, Change, TaskAiReview, TaskAiReviewFinding, TaskComment, TaskItem } from '../../src/types/strata';
import { commit, type AppContext } from '../context';
import { upsert } from '../db/store';
import { getTaskDiff } from '../integrations/repoFlow';
import { extractJson } from '../projectContext';
import { providerOf } from '../runners/accounts';
import { tidyCopy, uid } from '../util';

/** Pick a reviewer runner from a different provider than the authoring runner. */
export function pickReviewRunner(authorRunnerId?: AgentModelId): AgentModelId {
  const provider = authorRunnerId ? providerOf(authorRunnerId) : undefined;
  if (provider === 'claude') return 'codex';
  if (provider === 'codex') return 'claude-opus';
  if (provider === 'gemini') return 'claude-opus';
  return 'codex';
}

interface RawReviewPayload {
  verdict?: unknown;
  summary?: unknown;
  findings?: unknown;
}

function normalizeFindings(raw: unknown): TaskAiReviewFinding[] {
  if (!Array.isArray(raw)) return [];
  const out: TaskAiReviewFinding[] = [];
  for (const item of raw.slice(0, 20)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const note = tidyCopy(String(obj.note ?? obj.message ?? '')).slice(0, 500);
    if (!note) continue;
    const sevRaw = String(obj.severity ?? 'low').toLowerCase();
    const severity: TaskAiReviewFinding['severity'] =
      sevRaw === 'high' ? 'high' : sevRaw === 'medium' ? 'medium' : 'low';
    const file = typeof obj.file === 'string' && obj.file.trim() ? obj.file.trim().slice(0, 200) : undefined;
    const lineNum = typeof obj.line === 'number' && Number.isFinite(obj.line) && obj.line > 0 ? Math.round(obj.line) : undefined;
    out.push({ ...(file ? { file } : {}), ...(lineNum ? { line: lineNum } : {}), severity, note });
  }
  return out;
}

function deterministicOfflineReview(task: TaskItem, diffFiles: string[]): { verdict: 'approve' | 'changes'; summary: string; findings: TaskAiReviewFinding[] } {
  const unchecked = task.checklist.filter((c) => !c.done);
  const findings: TaskAiReviewFinding[] = [];

  if (unchecked.length > 0) {
    findings.push({
      severity: 'medium',
      note: `${unchecked.length} checklist item${unchecked.length === 1 ? '' : 's'} still open: ${unchecked
        .slice(0, 3)
        .map((c) => c.text)
        .join('; ')}.`,
    });
  }

  if (diffFiles.length > 0) {
    findings.push({
      file: diffFiles[0],
      severity: 'low',
      note: `Reviewed ${diffFiles.length} changed file${diffFiles.length === 1 ? '' : 's'} in local offline review mode.`,
    });
  }

  const verdict: 'approve' | 'changes' = unchecked.length > 0 ? 'changes' : 'approve';
  const summary =
    verdict === 'approve'
      ? diffFiles.length > 0
        ? `Offline review passed for ${task.id} across ${diffFiles.length} changed file${diffFiles.length === 1 ? '' : 's'} with all checklist items complete.`
        : `Offline review passed for ${task.id} with all checklist items complete.`
      : `Offline review flagged ${unchecked.length} incomplete checklist item${unchecked.length === 1 ? '' : 's'} on ${task.id}.`;

  return { verdict, summary, findings };
}

function formatReviewComment(review: TaskAiReview): string {
  const status = review.verdict === 'approve' ? 'Approve' : 'Changes requested';
  const lines = [`AI review (${review.reviewerName}): ${status}. ${review.summary}`];
  for (const f of review.findings.slice(0, 5)) {
    const loc = f.file ? `${f.file}${f.line ? `:${f.line}` : ''} ` : '';
    lines.push(`- [${f.severity}] ${loc}${f.note}`);
  }
  return lines.join('\n');
}

export async function runAiReview(
  ctx: AppContext,
  taskId: string,
  opts: { origin?: string; reviewerRunnerId?: AgentModelId; memberId?: string } = {}
): Promise<{ review: TaskAiReview; task: TaskItem; changes: Change[] } | { error: string; status: number }> {
  const task = (await ctx.store.get('tasks', taskId)) as TaskItem | undefined;
  if (!task) return { error: 'Task not found', status: 404 };

  const linkedThread = (await ctx.store.all('threads')).find((t) => t.linkedTaskId === task.id);
  const authorRunner = task.runnerId ?? linkedThread?.runnerId;
  const reviewerRunner = opts.reviewerRunnerId ?? pickReviewRunner(authorRunner);
  const reviewerInfo = await ctx.runners.runner(reviewerRunner);

  const diffRes = await getTaskDiff(ctx, task.id);
  const hasDiff = !('error' in diffRes);
  const diffFiles = hasDiff ? diffRes.files.map((f) => f.path) : [];
  const diffText = hasDiff ? diffRes.diff.slice(0, 24_000) : '';

  const checklistText = task.checklist.length
    ? task.checklist.map((c) => `- [${c.done ? 'x' : ' '}] ${c.text}`).join('\n')
    : '(none)';

  const system = [
    'You are an independent code reviewer evaluating a task implementation by another model.',
    'Write in sentence case. Do not use em dashes or exclamation marks.',
    'Respond with JSON only matching this exact shape:',
    '{"verdict":"approve"|"changes","summary":"Concise 1-2 sentence assessment","findings":[{"file":"optional/path.ts","line":12,"severity":"high"|"medium"|"low","note":"Specific actionable finding"}]}',
  ].join('\n');

  const prompt = [
    `Task: ${task.id} ${task.title}`,
    `Milestone: ${task.milestone}`,
    `Description:\n${task.description || '(empty)'}`,
    `Checklist:\n${checklistText}`,
    hasDiff
      ? `Changed files (${diffFiles.length}): ${diffFiles.join(', ') || '(none)'}\n\nDiff:\n${diffText || '(empty diff)'}`
      : `Diff unavailable (${diffRes.error}). Review based on task description and checklist.`,
  ].join('\n\n');

  const offline = deterministicOfflineReview(task, diffFiles);
  const res = await ctx.runners.run({
    runnerId: reviewerRunner,
    mode: 'chat',
    system,
    prompt,
    projectId: task.projectId,
    taskId: task.id,
    memberId: opts.memberId,
    fallback: () => JSON.stringify(offline),
  });

  const parsed = extractJson<RawReviewPayload>(res.text);
  const verdict: 'approve' | 'changes' =
    parsed?.verdict === 'changes'
      ? 'changes'
      : parsed?.verdict === 'approve'
        ? 'approve'
        : offline.verdict;
  const summary =
    typeof parsed?.summary === 'string' && parsed.summary.trim()
      ? tidyCopy(parsed.summary).slice(0, 600)
      : offline.summary;
  const findings = parsed ? normalizeFindings(parsed.findings) : offline.findings;

  const review: TaskAiReview = {
    verdict,
    summary,
    findings,
    reviewerRunnerId: reviewerRunner,
    reviewerName: reviewerInfo.name,
    reviewedAt: new Date().toISOString(),
    ...(res.simulated ? { simulated: true } : {}),
  };

  // Re-read latest task right before committing to preserve concurrent edits.
  const latest = ((await ctx.store.get('tasks', task.id)) as TaskItem | undefined) ?? task;
  const comment: TaskComment = {
    id: uid('cm'),
    authorId: `${reviewerInfo.name} (AI review)`,
    timestamp: review.reviewedAt,
    body: formatReviewComment(review),
  };
  const updatedTask: TaskItem = {
    ...latest,
    aiReview: review,
    comments: [...latest.comments, comment],
  };

  const changes = await commit(ctx, [upsert('tasks', updatedTask)], opts.origin);
  return { review, task: updatedTask, changes };
}

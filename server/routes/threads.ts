import { trackProjectRun } from '../agents/projectRuns';
import fs from 'node:fs';
import { Hono } from 'hono';
import { z } from 'zod';
import { RUNNERS } from '../../src/data/mockData';
import { modelLabel } from '../../src/lib/models';
import type { AgentModelId, AgentThread, ChatMessage, ContextDoc, InboxItem, InboxPrefs, Project, ReasoningEffort, TaskItem } from '../../src/types/strata';
import { background, commit, type AppContext } from '../context';
import { reserveTaskIds } from '../taskIds';
import { upsert } from '../db/store';
import { extractJson, projectContext } from '../projectContext';
import { executeStrataActions, extractStrataActions, stripPendingActions } from '../actions';
import { requireOwner } from '../access/routes';
import { pumpTaskQueue, unresolvedBlockers } from '../agents/queue';
import { resolveAttachments, type ResolvedAttachment } from '../files/attachments';

const activeThreadRuns = new Map<string, AbortController>();
import { baseBranch, changedFiles, branchFor, isStandaloneGitRepo } from '../runners/worktrees';
import { extractStartCommand, finalizeTaskRun, prepareTaskWorktree, TASK_WORKTREE_INSTRUCTION } from '../integrations/repoFlow';
import { isoDate, tidyCopy, uid } from '../util';
import type { Change } from '../../src/types/strata';
import {
  actorId,
  buildBoundaryPrompt,
  closeItems,
  hasAutoAnswerPolicy,
  inboxItem,
  isRunning,
  markRunning,
  MAX_AUTO_RESUMES,
  mayAnswer,
  memberName,
  notify,
  prefsFor,
  recipientFor,
  shouldHold,
} from '../inbox';

const runnerId = z.enum(['claude-opus', 'codex', 'gemini', 'fable']);
const reasoningOpt = z.enum(['low', 'medium', 'high', 'max']).optional();
const author = z
  .object({ name: z.string().max(60).default('Teammate'), handle: z.string().max(60).optional(), memberId: z.string().max(40).optional() })
  .default({ name: 'Teammate' });

type ThreadRow = AgentThread & { worktreePath?: string };

const QUESTION_RULE =
  'If you need a decision from the team or another person/agent before you can continue, finish your reply with a fenced block tagged strata-question containing JSON: {"prompt":"question","options":[{"label":"short","summary":"one sentence ruling"}],"to":"lead","free":true}. "to" is optional: a member id, @handle from Team members, "lead", or "owner"; leave it out to ask the task reviewer or project lead. If that person has an AI delegate enabled, Strata will automatically consult their AI delegate first so nobody has to relay messages by hand. Set "free" to true when the person may answer in their own words; then options may be empty. Otherwise do not include that block.';

/** Pull an inline blocking question out of an agent reply. */
export function extractQuestion(text: string): { text: string; question?: ChatMessage['question'] } {
  const m = text.match(/```strata-question\s*([\s\S]*?)```/);
  if (!m) return { text };
  const rest = text.replace(m[0], '').trim();
  try {
    const q = JSON.parse(m[1]) as { prompt?: string; options?: { label?: string; summary?: string }[]; to?: unknown; free?: unknown };
    const options = (q.options ?? [])
      .filter((o) => o?.label)
      .slice(0, 4)
      .map((o, i) => ({ id: `opt-${i + 1}`, label: tidyCopy(String(o.label)).slice(0, 80), summary: tidyCopy(String(o.summary ?? o.label)).slice(0, 300) }));
    const free = q.free === true;
    if (!q.prompt || (!free && options.length < 2)) return { text: rest };
    const to = typeof q.to === 'string' && q.to.trim() ? q.to.trim().slice(0, 40) : undefined;
    return { text: rest, question: { id: uid('q'), prompt: tidyCopy(q.prompt).slice(0, 300), options, ...(to ? { to } : {}), ...(free ? { free } : {}) } };
  } catch {
    return { text: rest };
  }
}

const QUOTA_RE = /usage limit|rate limit|quota|insufficient_quota|credit balance/i;

/** Update one message row in place so concurrent streams never clobber sibling messages. */
async function patchMessage(ctx: AppContext, threadId: string, messageId: string, patch: Partial<ChatMessage>, threadPatch: Partial<AgentThread> = {}) {
  const t = (await ctx.store.get('threads', threadId)) as ThreadRow | undefined;
  if (!t) return;
  const existing = t.messages.find((m) => m.id === messageId);
  if (!existing) return;
  const updatedAt = new Date().toISOString();
  await ctx.store.updateChild('threads', threadId, 'messages', messageId, { ...existing, ...patch }, { ...threadPatch, updatedAt });
  const latest = await ctx.store.get('threads', threadId);
  if (latest) ctx.hub.broadcast([upsert('threads', ctx.store.stripServerOnly('threads', latest))]);
}

async function appendMessages(ctx: AppContext, threadId: string, msgs: ChatMessage[], threadPatch: Partial<ThreadRow> = {}, origin?: string) {
  const t = (await ctx.store.get('threads', threadId)) as ThreadRow;
  return commit(ctx, [upsert('threads', { ...t, ...threadPatch, updatedAt: new Date().toISOString(), messages: [...t.messages, ...msgs] })], origin);
}

function transcript(thread: AgentThread, max = 12): string {
  return thread.messages
    .slice(-max)
    .map((m) => `${m.role === 'human' ? m.senderName : `${m.senderName} (agent)`}: ${m.text}`)
    .join('\n');
}

/**
 * Stream an agent reply into `messageId`. In task mode the agent runs inside the task's isolated
 * worktree and may edit files; the reply lists what it touched.
 */
export function streamReply(ctx: AppContext, opts: ReplyOpts) {
  const runKey = opts.mode === 'task' ? opts.taskId : undefined;
  if (runKey) markRunning(runKey, true);
  return background(ctx, 'Agent run', async () => {
    let asked = false;
    try {
      asked = await runReply(ctx, opts);
    } finally {
      if (runKey) {
        markRunning(runKey, false);
        await pumpTaskQueue(ctx).catch(() => undefined);
      }
    }
    if (asked) await maybeAutoAnswer(ctx, opts.threadId, opts.messageId);
  });
}

type ReplyOpts = {
  threadId: string;
  messageId: string;
  runner: AgentModelId;
  model?: string;
  accountId?: string;
  reasoning?: ReasoningEffort;
  prompt: string;
  mode: 'chat' | 'task';
  taskId?: string;
  memberId?: string;
  attachments?: ResolvedAttachment[];
};

async function runReply(ctx: AppContext, opts: ReplyOpts): Promise<boolean> {
  {
    const thread = (await ctx.store.get('threads', opts.threadId)) as ThreadRow;
    const system = `${await projectContext(ctx.store, thread.projectId)}\n\n${QUESTION_RULE}${
      thread.branch
        ? opts.mode === 'task'
          ? `\n${TASK_WORKTREE_INSTRUCTION(thread.branch)}`
          : `\nYou are discussing work on branch ${thread.branch}.`
        : ''
    }`;
    let text = '';
    let last = 0;
    let pending: Promise<unknown> = Promise.resolve();
    const controller = new AbortController();
    activeThreadRuns.set(opts.messageId, controller);
    const untrack = trackProjectRun(thread.projectId, controller);
    try {
    const res = await ctx.runners.run({
      runnerId: opts.runner,
      model: opts.model,
      accountId: opts.accountId,
      reasoning: opts.reasoning ?? thread.reasoning,
      projectId: thread.projectId,
      taskId: opts.taskId,
      signal: controller.signal,
      system,
      prompt: opts.prompt,
      mode: opts.mode,
      cwd: opts.mode === 'task' ? thread.worktreePath : undefined,
      memberId: opts.memberId,
      attachments: opts.attachments,
      onDelta: (d) => {
        if (controller.signal.aborted) return;
        text += d;
        if (Date.now() - last > 250) {
          last = Date.now();
          const snapshot = stripPendingActions(text);
          pending = pending.then(() => {
            if (controller.signal.aborted) return;
            return patchMessage(ctx, opts.threadId, opts.messageId, { text: snapshot, streaming: true });
          });
        }
      },
      fallback: () => localReply(thread, opts),
    });
    await pending;
    if (controller.signal.aborted) return false;
    const { cleanText: afterActions, actions } = extractStrataActions(res.text || text);
    let actionNotes: string[] = [];
    let actionAttachments: ChatMessage['attachments'] = undefined;
    if (actions.length) {
      const runnerInfo = await ctx.runners.runner(opts.runner);
      const execRes = await executeStrataActions(ctx, actions, {
        projectId: thread.projectId,
        modelId: opts.runner,
        actorName: runnerInfo.name,
        actorId: opts.memberId,
      });
      actionNotes = execRes.summaries;
      if (execRes.attachments.length) actionAttachments = execRes.attachments;
    }
    const { text: bodyRaw, question: raw } = extractQuestion(afterActions);
    const summaryLines = actionNotes.map((s) => `✓ ${s}`).join('\n');
    const bodyBase = bodyRaw && summaryLines ? `${bodyRaw}\n\n${summaryLines}` : summaryLines || bodyRaw;
    const body = res.permissionNotice ? `${res.permissionNotice}\n\n${bodyBase || 'Done.'}` : bodyBase;
    const projectForRun = (await ctx.store.get('projects', thread.projectId)) as Project | undefined;
    // Parse an agent-supplied `Start command: <cmd>` line into project.previewCommand if empty.
    const detectedStartCmd = opts.mode === 'task' ? extractStartCommand(bodyRaw || res.text || '') : undefined;
    if (detectedStartCmd && projectForRun && !projectForRun.previewCommand) {
      await commit(ctx, [upsert('projects', { ...projectForRun, previewCommand: detectedStartCmd })]);
    }
    const base = projectForRun?.repoPath ? await baseBranch(projectForRun.repoPath).catch(() => undefined) : undefined;
    const files = opts.mode === 'task' && thread.worktreePath ? await changedFiles(thread.worktreePath, base) : [];
    const quotaHit = !!res.error && QUOTA_RE.test(res.error);
    const simulated = !!res.simulated && files.length === 0;
    const taskId = opts.taskId ?? thread.linkedTaskId;
    const task = taskId ? ((await ctx.store.get('tasks', taskId)) as TaskItem | undefined) : undefined;
    const question = raw
      ? { ...raw, to: await recipientFor(ctx, task, raw.to), targetContextId: await defaultContextId(ctx, thread), unblocksTaskId: taskId }
      : undefined;
    const patch: Partial<ChatMessage> = {
      text: body || 'Done.',
      streaming: false,
      ...(actionAttachments ? { attachments: actionAttachments } : {}),
      ...(simulated ? { simulated: true } : {}),
      ...(files.length ? { filesTouched: files.slice(0, 20) } : {}),
      ...(question ? { question } : {}),
      ...(quotaHit ? { quotaWarning: { remainingPercent: 0, branch: thread.branch ?? 'main', testsStatus: 'Paused at quota limit' } } : {}),
    };
    await patchMessage(ctx, opts.threadId, opts.messageId, patch, { status: question ? 'waiting-input' : 'active' });

    if (question) {
      await notify(ctx, [
        inboxItem({
          projectId: thread.projectId,
          recipientId: question.to!,
          kind: 'question',
          title: question.prompt,
          body: task ? `${task.id}: ${task.title}` : thread.title,
          taskId,
          threadId: thread.id,
          messageId: opts.messageId,
        }),
      ]);
    }
    if (task) {
      if (question) {
        await commit(ctx, [upsert('tasks', { ...task, blockedQuestion: question.prompt })]);
      } else if (!simulated && opts.mode === 'task' && !res.error) {
        const latestThread = ((await ctx.store.get('threads', thread.id)) as ThreadRow | undefined) ?? thread;
        await finalizeTaskRun(ctx, {
          task,
          thread: latestThread,
          summary: bodyRaw || body || '',
          actorId: opts.memberId ?? task.assigneeId,
        });
      } else if (simulated && !quotaHit && opts.mode === 'task') {
        // The agent never ran, so the task must not sit "In progress" with nobody working on it.
        const latest = ((await ctx.store.get('tasks', task.id)) as TaskItem | undefined) ?? task;
        if (latest.status === 'In progress') await commit(ctx, [upsert('tasks', { ...latest, status: 'Ready' })]);
      }
    }
    return !!question;
    } finally {
      activeThreadRuns.delete(opts.messageId);
      untrack();
    }
  }
}

type Question = NonNullable<ChatMessage['question']>;

/**
 * Answer an agent question: record the ruling, tell the thread who answered, send it to Context,
 * unblock the task, notify the assignee and resume the agent under the guardrails.
 */
export async function answerQuestion(
  ctx: AppContext,
  opts: {
    threadId: string;
    messageId: string;
    actorId: string;
    optionId?: string;
    text?: string;
    byAi?: boolean;
    aiMeta?: InboxItem['aiMeta'];
    origin?: string;
  }
): Promise<{ ok: true; changes: Change[]; resume: ResumeResult } | { ok: false; status: 400 | 403 | 404 | 409; error: string }> {
  const thread = (await ctx.store.get('threads', opts.threadId)) as ThreadRow | undefined;
  const msg = thread?.messages.find((m) => m.id === opts.messageId);
  const q = msg?.question;
  if (!thread || !q) return { ok: false, status: 404, error: 'Question not found' };
  if (q.resolvedOptionId || q.answerText) return { ok: false, status: 409, error: 'Already answered' };
  const option = opts.optionId ? q.options.find((o) => o.id === opts.optionId) : undefined;
  const freeText = opts.text?.trim();
  if (!option && !freeText) return { ok: false, status: 400, error: 'Pick an option or write an answer' };
  if (!option && !q.free && opts.optionId) return { ok: false, status: 404, error: 'Option not found' };
  const taskId = q.unblocksTaskId;
  const task = taskId ? ((await ctx.store.get('tasks', taskId)) as TaskItem | undefined) : undefined;
  if (!(await mayAnswer(ctx, opts.actorId, task, q.to))) return { ok: false, status: 403, error: 'Only the reviewer, the assignee or the owner can answer this' };

  const name = await memberName(ctx, opts.actorId);
  const ruling = option ? `${option.label}. ${option.summary}` : freeText!;
  const out: Change[] = [];
  if (q.targetContextId) {
    const doc = (await ctx.store.get('contextDocs', q.targetContextId)) as ContextDoc | undefined;
    if (doc) {
      out.push(
        upsert('contextDocs', {
          ...doc,
          suggestions: [
            { id: uid('sug'), author: opts.byAi ? `${name}'s AI` : name, createdAt: new Date().toISOString(), beforeText: '', afterText: option ? option.summary : freeText!, reason: `Answered in Agents thread: ${q.prompt}`, status: 'pending' },
            ...doc.suggestions,
          ],
        })
      );
    }
  }
  if (task) out.push(upsert('tasks', { ...task, status: task.status === 'Done' ? task.status : 'In progress', blockedQuestion: undefined }));
  const resolved: Question = {
    ...q,
    ...(option ? { resolvedOptionId: option.id } : {}),
    ...(freeText && !option ? { answerText: freeText } : {}),
    resolvedBy: opts.byAi ? `${name}'s AI` : name,
    answeredById: opts.actorId,
    ...(opts.byAi ? { answeredByAi: true } : {}),
  };
  const said: ChatMessage = {
    id: uid('m'),
    role: 'human',
    senderName: opts.byAi ? `${name}'s AI` : name,
    timestamp: new Date().toISOString(),
    text: opts.byAi ? `AI answer for ${name}: ${ruling}` : `${name} answered: ${ruling}`,
  };
  out.push(upsert('threads', { ...thread, status: 'active', updatedAt: new Date().toISOString(), messages: [...thread.messages.map((m) => (m.id === msg!.id ? { ...m, question: resolved } : m)), said] }));
  const changes = await commit(ctx, out, opts.origin);
  changes.push(...(await closeItems(ctx, (i) => i.kind === 'question' && i.messageId === opts.messageId, opts.actorId)));

  const notes: InboxItem[] = [];
  if (task && task.assigneeId !== opts.actorId) {
    notes.push(inboxItem({ projectId: task.projectId, recipientId: task.assigneeId, kind: 'note', title: `${said.senderName} answered the agent on ${task.id}`, body: `${q.prompt} ${ruling}`, taskId: task.id, threadId: thread.id }));
  }
  if (opts.byAi) {
    notes.push(
      inboxItem({
        projectId: thread.projectId,
        recipientId: opts.actorId,
        kind: 'note',
        title: `Your AI answered: ${q.prompt}`,
        body: ruling,
        taskId,
        threadId: thread.id,
        messageId: msg!.id,
        aiAnswer: true,
        aiMeta: {
          ...opts.aiMeta,
          questionPrompt: q.prompt,
        },
      })
    );
  }
  changes.push(...(await notify(ctx, notes)));

  const resume = await resumeAgent(ctx, {
    threadId: thread.id,
    taskId,
    actorId: opts.actorId,
    prompt: `Earlier you asked: ${q.prompt}\n${opts.byAi ? `${name}'s AI answered` : `${name} answered`}: ${ruling}\nThis is now recorded as a tracked Context suggestion. Continue the work.`,
  });
  return { ok: true, changes, resume };
}

export type ResumeResult = 'started' | 'held' | 'no-agent';

/**
 * Resume the agent on its task's worktree. A resume someone other than the assignee causes counts
 * toward the limit and respects "Ask me before resuming"; one run per task at a time.
 */
export async function resumeAgent(ctx: AppContext, opts: { threadId?: string; taskId?: string; actorId: string; prompt: string; manual?: boolean; origin?: string }): Promise<ResumeResult> {
  const thread = opts.threadId
    ? ((await ctx.store.get('threads', opts.threadId)) as ThreadRow | undefined)
    : opts.taskId
      ? ((await ctx.store.all('threads')).find((t) => t.linkedTaskId === opts.taskId) as ThreadRow | undefined)
      : undefined;
  if (!thread) return 'no-agent';
  const full = (await ctx.store.get('threads', thread.id)) as ThreadRow;
  const taskId = opts.taskId ?? full.linkedTaskId;
  let task = taskId ? ((await ctx.store.get('tasks', taskId)) as TaskItem | undefined) : undefined;
  const manual = opts.manual ?? (task ? opts.actorId === task.assigneeId : true);

  if (task) {
    let reason: string | undefined;
    if (isRunning(task.id)) reason = 'The agent was still working when this came in';
    else if (!manual && (task.autoResumes ?? 0) >= MAX_AUTO_RESUMES) reason = `Paused after ${MAX_AUTO_RESUMES} automatic resumes in a row`;
    else if (!manual && (await shouldHold(ctx, task))) reason = 'Waiting for your approval before the agent resumes';
    if (reason) {
      await commit(ctx, [upsert('tasks', { ...task, heldRun: { prompt: opts.prompt, reason, createdAt: Date.now() } })], opts.origin);
      await closeItems(ctx, (i) => i.kind === 'held' && i.taskId === task!.id, 'system');
      await notify(ctx, [inboxItem({ projectId: task.projectId, recipientId: task.assigneeId, kind: 'held', title: `Agent run waiting: ${task.title}`, body: reason, taskId: task.id, threadId: full.id })]);
      return 'held';
    }
    task = { ...task, autoResumes: manual ? 0 : (task.autoResumes ?? 0) + 1, heldRun: undefined };
    await commit(ctx, [upsert('tasks', task)], opts.origin);
  }

  const agent: ChatMessage = {
    id: uid('m'),
    role: 'agent',
    senderName: (await ctx.runners.runner(full.runnerId)).name,
    runnerId: full.runnerId,
    timestamp: new Date().toISOString(),
    text: '',
    streaming: true,
    linkedTaskId: taskId,
  };
  await appendMessages(ctx, full.id, [agent], { status: 'active' }, opts.origin);
  // Resumes run on the assignee's own AI accounts first, then shared ones.
  streamReply(ctx, { threadId: full.id, messageId: agent.id, runner: full.runnerId, mode: taskId && full.worktreePath ? 'task' : 'chat', taskId, prompt: opts.prompt, memberId: task?.assigneeId });
  return 'started';
}

/** Ask the person's AI delegate to answer. With boundaries/rules, it answers only what is permitted and escalates major decisions. */
export async function aiAnswer(
  ctx: AppContext,
  q: Question,
  opts: {
    runnerId: AgentModelId;
    reasoning?: ReasoningEffort;
    memberId?: string;
    projectId: string;
    rules?: string;
    prefs?: InboxPrefs['autoAnswer'];
  }
): Promise<{ optionId?: string; text?: string; matchedRule?: string; rationale?: string; delegateModel?: string } | null> {
  const options = q.options.map((o) => `${o.id}: ${o.label}. ${o.summary}`).join('\n');
  const policy = opts.prefs ? buildBoundaryPrompt(opts.prefs) : opts.rules?.trim() || '';
  const runnerInfo = await ctx.runners.runner(opts.runnerId);
  const res = await ctx.runners.run({
    runnerId: opts.runnerId,
    reasoning: opts.reasoning ?? opts.prefs?.delegateReasoning,
    memberId: opts.memberId,
    system: await projectContext(ctx.store, opts.projectId),
    prompt: `You are acting as a teammate's AI delegate inside Strata.\nAn agent asked a question while working.\nQuestion: ${q.prompt}\n${options ? `Options:\n${options}\n` : ''}${q.free ? 'A free answer is allowed.\n' : ''}${
      policy
        ? `Follow these delegation boundaries strictly:\n${policy}\nIf this touches an escalation boundary, is a major engineering decision, or is not covered by the permitted rules, reply {"answer":false}.\n`
        : ''
    }Reply with JSON only: {"optionId":"opt-1","matchedRule":"short rule name","rationale":"one sentence why"}${q.free ? ' or {"text":"your answer","matchedRule":"short rule name","rationale":"one sentence why"}' : ''}.`,
    fallback: () => localAnswer(q, opts.prefs?.rules ?? opts.rules),
  });
  const parsed = extractJson<{ optionId?: string; text?: string; answer?: boolean; matchedRule?: string; rationale?: string }>(res.text);
  if (!parsed || parsed.answer === false) return null;
  const meta = {
    delegateModel: runnerInfo.name,
    ...(parsed.matchedRule ? { matchedRule: tidyCopy(String(parsed.matchedRule)).slice(0, 120) } : {}),
    ...(parsed.rationale ? { rationale: tidyCopy(String(parsed.rationale)).slice(0, 300) } : {}),
  };
  if (parsed.optionId && q.options.some((o) => o.id === parsed.optionId)) return { optionId: parsed.optionId, ...meta };
  if (q.free && typeof parsed.text === 'string' && parsed.text.trim()) return { text: tidyCopy(parsed.text).slice(0, 1000), ...meta };
  return null;
}

/** Let a teammate's AI delegate answer a routine human-to-human clarification if their boundaries allow it. */
export async function tryDelegateReply(
  ctx: AppContext,
  opts: { recipientId: string; projectId: string; senderName: string; questionText: string; sourceLabel: string }
): Promise<{ text: string; delegateModel: string; matchedRule?: string; rationale?: string } | null> {
  const prefs = await prefsFor(ctx, opts.recipientId);
  if (!hasAutoAnswerPolicy(prefs.autoAnswer) || prefs.autoAnswer.handleTeammateQuestions === false) return null;
  const policy = buildBoundaryPrompt(prefs.autoAnswer);
  const runner = prefs.autoAnswer.delegateRunnerId ?? 'claude-opus';
  const runnerInfo = await ctx.runners.runner(runner);
  const res = await ctx.runners.run({
    runnerId: runner,
    reasoning: prefs.autoAnswer.delegateReasoning,
    memberId: opts.recipientId,
    system: await projectContext(ctx.store, opts.projectId),
    prompt: `You are acting as ${await memberName(ctx, opts.recipientId)}'s AI delegate in ${opts.sourceLabel}.\n${opts.senderName} asked:\n"${opts.questionText}"\n\nFollow these delegation boundaries strictly:\n${policy}\nIf this is a routine clarification covered by the rules and does NOT cross an escalation boundary, give a concise helpful answer.\nOtherwise reply {"answer":false} so the human answers personally.\nReply with JSON only: {"text":"concise ruling","matchedRule":"short rule","rationale":"one sentence why"} or {"answer":false}.`,
    fallback: () => {
      const textLower = opts.questionText.toLowerCase();
      const lines = (prefs.autoAnswer.rules || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const hit = lines.find((line) => {
        const words = line.toLowerCase().split(/\W+/).filter((w) => w.length > 3);
        return words.some((w) => textLower.includes(w));
      });
      if (!hit) return JSON.stringify({ answer: false });
      return JSON.stringify({ text: hit, matchedRule: 'Custom rule match', rationale: 'Matched your saved delegation rule.' });
    },
  });
  const parsed = extractJson<{ answer?: boolean; text?: string; matchedRule?: string; rationale?: string }>(res.text);
  if (!parsed || parsed.answer === false || !parsed.text?.trim()) return null;
  return {
    text: tidyCopy(parsed.text).slice(0, 1200),
    delegateModel: runnerInfo.name,
    ...(parsed.matchedRule ? { matchedRule: tidyCopy(String(parsed.matchedRule)).slice(0, 120) } : {}),
    ...(parsed.rationale ? { rationale: tidyCopy(String(parsed.rationale)).slice(0, 300) } : {}),
  };
}

/** Offline: follow a rule that names an option, else take the first option when no rules apply. */
function localAnswer(q: Question, rules?: string): string {
  if (rules) {
    const hit = q.options.find((o) => rules.toLowerCase().includes(o.label.toLowerCase()));
    return JSON.stringify(hit ? { optionId: hit.id, matchedRule: 'Custom rule', rationale: `Matched rule mentioning ${hit.label}.` } : { answer: false });
  }
  return JSON.stringify(q.options[0] ? { optionId: q.options[0].id } : { answer: false });
}

/** A question for someone with auto-answer rules/boundaries on gets an AI delegate answer when permitted. */
async function maybeAutoAnswer(ctx: AppContext, threadId: string, messageId: string) {
  const thread = (await ctx.store.get('threads', threadId)) as ThreadRow | undefined;
  const q = thread?.messages.find((m) => m.id === messageId)?.question;
  if (!thread || !q?.to) return;
  const prefs = await prefsFor(ctx, q.to);
  if (!hasAutoAnswerPolicy(prefs.autoAnswer)) return;
  const delegateRunner = prefs.autoAnswer.delegateRunnerId ?? thread.runnerId;
  const answer = await aiAnswer(ctx, q, {
    runnerId: delegateRunner,
    reasoning: prefs.autoAnswer.delegateReasoning,
    memberId: q.to,
    projectId: thread.projectId,
    prefs: prefs.autoAnswer,
  });
  if (!answer) return;
  const { optionId, text, matchedRule, rationale, delegateModel } = answer;
  await answerQuestion(ctx, {
    threadId,
    messageId,
    actorId: q.to,
    optionId,
    text,
    byAi: true,
    aiMeta: { delegateModel, matchedRule, rationale },
  });
}

function localReply(thread: AgentThread, opts: { prompt: string; mode: 'chat' | 'task'; taskId?: string }): string {
  if (opts.mode === 'task') {
    return `Did not start ${opts.taskId ?? 'this task'}: no AI could run it, so no files were changed and the task is back in Ready. Connect Claude or Codex in Setup guide, then spawn the agent again.`;
  }
  return `Checked live Context, Files and Floorplan Blueprints for this project. Ready to explain, edit, or dispatch a task. (Local mode: connect a CLI session or API key for full answers.)`;
}

async function defaultContextId(ctx: AppContext, thread: AgentThread): Promise<string | undefined> {
  if (thread.linkedTaskId) {
    const task = (await ctx.store.get('tasks', thread.linkedTaskId)) as TaskItem | undefined;
    if (task?.linkedContextId) return task.linkedContextId;
  }
  return (await ctx.store.all('contextDocs')).find((d) => d.projectId === thread.projectId)?.id;
}

/** Create the isolated worktree for a task from the project's real repository and record it on the thread. */
async function prepareWorktree(ctx: AppContext, thread: ThreadRow, task: TaskItem, actor?: string, origin?: string): Promise<ThreadRow> {
  const project = (await ctx.store.get('projects', task.projectId)) as Project;
  const wt = await prepareTaskWorktree(ctx, project, task, actor, origin);
  return { ...thread, branch: wt.branch, worktreePath: wt.path };
}

export interface DispatchTaskOpts {
  taskId: string;
  runnerId?: AgentModelId;
  model?: string;
  accountId?: string;
  reasoning?: ReasoningEffort;
  actorId?: string;
  origin?: string;
  force?: boolean;
}

export type DispatchTaskResult =
  | { ok: true; threadId: string; changes: Change[]; alreadyDispatched?: boolean }
  | { ok: false; status: 404 | 409 | 500; error: string; blockers?: string[] };

/** Dispatch a board task to an agent: isolated worktree, linked thread, streaming run. */
export async function dispatchTask(ctx: AppContext, opts: DispatchTaskOpts): Promise<DispatchTaskResult> {
  const task = (await ctx.store.get('tasks', opts.taskId)) as TaskItem | undefined;
  if (!task) return { ok: false, status: 404, error: 'Task not found' };
  const existing = (await ctx.store.all('threads')).find((t) => t.linkedTaskId === task.id);
  if (existing) return { ok: true, threadId: existing.id, changes: [], alreadyDispatched: true };

  if (!opts.force && task.blockedBy?.length) {
    const projectTasks = (await ctx.store.all('tasks')).filter((t) => t.projectId === task.projectId);
    const blockers = unresolvedBlockers(task, projectTasks);
    if (blockers.length > 0) {
      const ids = blockers.map((b) => b.id);
      return {
        ok: false,
        status: 409,
        error: `Task is blocked by ${ids.join(', ')}`,
        blockers: ids,
      };
    }
  }

  const runner = opts.runnerId ?? task.runnerId ?? 'codex';
  const reasoning = opts.reasoning ?? task.reasoning;
  const origin = opts.origin;
  const branch = task.branch || branchFor(task.id);
  let thread: ThreadRow = {
    id: uid('th'),
    projectId: task.projectId,
    title: `${task.title} (${task.id})`,
    runnerId: runner,
    ...(reasoning ? { reasoning } : {}),
    linkedTaskId: task.id,
    branch,
    status: 'active',
    updatedAt: new Date().toISOString(),
    messages: [],
  };
  const me = opts.actorId ?? task.assigneeId;
  try {
    thread = await prepareWorktree(ctx, thread, { ...task, branch }, me, origin);
  } catch (e) {
    return { ok: false, status: 500, error: `Could not prepare task worktree: ${(e as Error).message}` };
  }
  const agent: ChatMessage = {
    id: uid('m'),
    role: 'agent',
    senderName: opts.model ? modelLabel(opts.model) : (await ctx.runners.runner(runner)).name,
    runnerId: runner,
    timestamp: new Date().toISOString(),
    text: `Started working on ${task.id}: "${task.title}". Reading linked Context and Blueprints now.`,
    streaming: true,
    linkedTaskId: task.id,
  };
  thread.messages = [agent];
  const changes = await commit(
    ctx,
    [upsert('tasks', { ...task, runnerId: runner, ...(reasoning ? { reasoning } : {}), status: 'In progress', branch }), upsert('threads', thread)],
    origin
  );
  const checklist = task.checklist.map((i) => `- [${i.done ? 'x' : ' '}] (${i.id}) ${i.text}`).join('\n');
  streamReply(ctx, {
    threadId: thread.id,
    messageId: agent.id,
    runner,
    model: opts.model,
    accountId: opts.accountId,
    reasoning,
    memberId: me,
    mode: 'task',
    taskId: task.id,
    prompt: `Task ${task.id}: ${task.title}\n\n${task.description}\n\nChecklist:\n${checklist || '- none'}\n\nLinked Context: ${task.linkedContextId ?? 'none'}. Linked Blueprint: ${task.linkedBlueprintId ?? 'none'}.`,
  });
  return { ok: true, threadId: thread.id, changes };
}

export function threadRoutes(ctx: AppContext) {
  const app = new Hono();

  app.post('/threads', async (c) => {
    const body = z.object({ projectId: z.string(), runnerId: runnerId.default('codex'), reasoning: reasoningOpt, title: z.string().max(120).optional() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid request' }, 400);
    const project = (await ctx.store.get('projects', body.data.projectId)) as Project | undefined;
    if (!project) return c.json({ error: 'Project not found' }, 404);
    const runner = await ctx.runners.runner(body.data.runnerId);
    const thread: AgentThread = {
      id: uid('th'),
      projectId: project.id,
      title: body.data.title ?? 'New conversation',
      runnerId: body.data.runnerId,
      ...(body.data.reasoning ? { reasoning: body.data.reasoning } : {}),
      status: 'active',
      updatedAt: new Date().toISOString(),
      messages: [
        { id: uid('m'), role: 'agent', senderName: runner.name, runnerId: runner.id, timestamp: new Date().toISOString(), text: `Connected to ${project.name} Context, Blueprints, Files and Tasks. What should we build next?` },
      ],
    };
    const changes = await commit(ctx, [upsert('threads', thread)], c.req.header('x-strata-client'));
    return c.json({ thread, changes });
  });

  /** Switch the selected runner/reasoning on a thread silently (without firing an agent run). */
  app.patch('/threads/:threadId', async (c) => {
    const body = z
      .object({ runnerId: runnerId.optional(), reasoning: reasoningOpt })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid thread update' }, 400);
    const thread = (await ctx.store.get('threads', c.req.param('threadId'))) as ThreadRow | undefined;
    if (!thread) return c.json({ error: 'Thread not found' }, 404);
    const next: ThreadRow = {
      ...thread,
      ...(body.data.runnerId ? { runnerId: body.data.runnerId } : {}),
      ...(body.data.reasoning ? { reasoning: body.data.reasoning } : {}),
    };
    const changes = await commit(ctx, [upsert('threads', next)], c.req.header('x-strata-client'));
    return c.json({ thread: next, changes });
  });

  /** Send a message; optionally dispatch it as a new task in an isolated worktree. */
  app.post('/threads/:threadId/messages', async (c) => {
    const attachmentSchema = z.object({
      id: z.string(),
      name: z.string(),
      mimeType: z.string(),
      sizeLabel: z.string(),
      url: z.string(),
      ephemeral: z.boolean().optional(),
    });
    const body = z
      .object({
        text: z.string().max(20_000).default(''),
        attachments: z.array(attachmentSchema).max(10).optional(),
        runnerId: runnerId.optional(),
        model: z.string().trim().max(120).optional(),
        accountId: z.string().trim().max(80).optional(),
        reasoning: reasoningOpt,
        dispatch: z.boolean().default(false),
        author,
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success || (!body.data.text.trim() && !body.data.attachments?.length)) return c.json({ error: 'Invalid message' }, 400);
    let thread = (await ctx.store.get('threads', c.req.param('threadId'))) as ThreadRow | undefined;
    if (!thread) return c.json({ error: 'Thread not found' }, 404);
    const origin = c.req.header('x-strata-client');
    const runner = body.data.runnerId ?? thread.runnerId;
    const reasoning = body.data.reasoning ?? thread.reasoning;
    const me = await actorId(ctx, c, body.data.author.memberId);
    const changes = [];
    let taskId: string | undefined;
    let dispatchedTask: TaskItem | undefined;
    if (body.data.dispatch) {
      const project = (await ctx.store.get('projects', thread.projectId)) as Project;
      const { ids, release } = await reserveTaskIds(ctx, 1);
      try {
        taskId = ids[0];
        const rawTitle = body.data.text.trim() || body.data.attachments?.[0]?.name || 'New task';
        dispatchedTask = {
          id: taskId,
          projectId: thread.projectId,
          title: rawTitle.length > 56 ? `${rawTitle.slice(0, 56)}...` : rawTitle,
          milestone: project.milestones[0] || 'Backlog',
          status: 'In progress',
          assigneeId: me,
          dueDate: isoDate(7),
          runnerId: runner,
          ...(reasoning ? { reasoning } : {}),
          description: body.data.text.trim() || rawTitle,
          checklist: [{ id: uid('ck'), text: 'Implement and verify changes', done: false }],
          comments: [],
          branch: branchFor(taskId),
          startWeek: 2,
          durationWeeks: 2,
        };
        // Prepare the git worktree BEFORE committing the task as In progress so a failed dispatch never leaves a stuck task.
        try {
          thread = await prepareWorktree(ctx, { ...thread, linkedTaskId: taskId }, dispatchedTask, me, origin);
        } catch (e) {
          return c.json({ error: `Could not prepare task worktree: ${(e as Error).message}` }, 500);
        }
        changes.push(...(await commit(ctx, [upsert('tasks', dispatchedTask)], origin)));
      } finally {
        release();
      }
    }
    const effectiveTaskId = taskId ?? thread.linkedTaskId;
    // Follow-up messages inside an existing task thread must stay in task mode inside that task's worktree!
    if (effectiveTaskId && (!thread.worktreePath || !fs.existsSync(thread.worktreePath) || isStandaloneGitRepo(thread.worktreePath))) {
      const existingTask = (await ctx.store.get('tasks', effectiveTaskId)) as TaskItem | undefined;
      if (existingTask) {
        try {
          thread = await prepareWorktree(ctx, thread, existingTask, me, origin);
        } catch (e) {
          return c.json({ error: `Could not open task worktree: ${(e as Error).message}` }, 500);
        }
      }
    }
    const attachments = body.data.attachments?.length ? body.data.attachments : undefined;
    const human: ChatMessage = {
      id: uid('m'),
      role: 'human',
      senderName: body.data.author.name,
      senderHandle: body.data.author.handle,
      timestamp: new Date().toISOString(),
      text: body.data.text.trim(),
      ...(attachments ? { attachments } : {}),
    };
    const agent: ChatMessage = {
      id: uid('m'),
      role: 'agent',
      senderName: body.data.model ? modelLabel(body.data.model) : (await ctx.runners.runner(runner)).name,
      runnerId: runner,
      timestamp: new Date().toISOString(),
      text: '',
      streaming: true,
      linkedTaskId: effectiveTaskId,
    };
    changes.push(...(await appendMessages(ctx, thread.id, [human, agent], { runnerId: runner, linkedTaskId: thread.linkedTaskId, branch: thread.branch, worktreePath: thread.worktreePath, status: 'active' }, origin)));
    const history = transcript(thread);
    const resolvedAttachments = await resolveAttachments(ctx, thread.projectId, attachments);
    const resolvedIds = new Set(resolvedAttachments.map((a) => a.id));
    const unresolved = (attachments ?? []).filter((a) => !resolvedIds.has(a.id));
    const attachmentNote = unresolved.length
      ? `\nAttached files: ${unresolved.map((a) => `${a.name} (${a.mimeType}, ${a.sizeLabel})`).join(', ')}`
      : '';
    streamReply(ctx, {
      threadId: thread.id,
      messageId: agent.id,
      runner,
      model: body.data.model,
      accountId: body.data.accountId,
      reasoning,
      memberId: me,
      mode: effectiveTaskId && thread.worktreePath ? 'task' : 'chat',
      taskId: effectiveTaskId,
      attachments: resolvedAttachments,
      prompt: `${history ? `Conversation so far:\n${history}\n\n` : ''}${body.data.author.name}: ${body.data.text.trim()}${attachmentNote}`,
    });
    return c.json({ changes, taskId, agentMessageId: agent.id });
  });

  /** Answer an agent question with an option or in your own words. */
  app.post('/threads/:threadId/answer', async (c) => {
    const body = z
      .object({ messageId: z.string(), optionId: z.string().optional(), text: z.string().max(4000).optional(), author })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid answer' }, 400);
    const res = await answerQuestion(ctx, {
      threadId: c.req.param('threadId'),
      messageId: body.data.messageId,
      optionId: body.data.optionId,
      text: body.data.text,
      actorId: await actorId(ctx, c, body.data.author.memberId),
      origin: c.req.header('x-strata-client'),
    });
    if (!res.ok) return c.json({ error: res.error }, res.status);
    return c.json({ changes: res.changes, resume: res.resume });
  });

  /** One-click quota handoff: switch runner and continue the same branch with full context. */
  app.post('/threads/:threadId/handoff', async (c) => {
    const body = z.object({ runnerId }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Choose a runner' }, 400);
    const thread = (await ctx.store.get('threads', c.req.param('threadId'))) as ThreadRow | undefined;
    if (!thread) return c.json({ error: 'Thread not found' }, 404);
    const next = body.data.runnerId;
    const prev = thread.runnerId;
    const origin = c.req.header('x-strata-client');
    const out = [];
    const agent: ChatMessage = {
      id: uid('m'),
      role: 'agent',
      senderName: (await ctx.runners.runner(next)).name,
      runnerId: next,
      timestamp: new Date().toISOString(),
      text: '',
      streaming: true,
      linkedTaskId: thread.linkedTaskId,
    };
    const messages = [...thread.messages.map((m) => (m.quotaWarning ? { ...m, quotaWarning: { ...m.quotaWarning, handedOffTo: next } } : m)), agent];
    out.push(upsert('threads', { ...thread, runnerId: next, updatedAt: new Date().toISOString(), messages }));
    if (thread.linkedTaskId) {
      const task = (await ctx.store.get('tasks', thread.linkedTaskId)) as TaskItem | undefined;
      if (task) {
        out.push(
          upsert('tasks', {
            ...task,
            runnerId: next,
            handoffNote: task.handoffNote
              ? { ...task.handoffNote, switchedTo: next }
              : { fromRunner: prev, quotaRemaining: RUNNERS[prev].quotaRemaining, summary: `Handed off from ${(await ctx.runners.runner(prev)).name} to ${(await ctx.runners.runner(next)).name}.`, switchedTo: next },
          })
        );
      }
    }
    const changes = await commit(ctx, out, origin);
    streamReply(ctx, {
      threadId: thread.id,
      messageId: agent.id,
      runner: next,
      mode: thread.worktreePath ? 'task' : 'chat',
      taskId: thread.linkedTaskId,
      prompt: `You are taking over this thread from ${(await ctx.runners.runner(prev)).name}${thread.branch ? ` on branch ${thread.branch}` : ''}. Here is the conversation so far:\n${transcript(thread, 20)}\n\nPick up exactly where it stopped. Start with one sentence confirming what you are continuing.`,
    });
    return c.json({ changes });
  });

  /** Dispatch a board task to an agent: isolated worktree, linked thread, streaming run. */
  app.post('/tasks/:taskId/dispatch', async (c) => {
    const body = z
      .object({
        runnerId: runnerId.default('codex'),
        model: z.string().trim().max(120).optional(),
        accountId: z.string().trim().max(80).optional(),
        reasoning: reasoningOpt,
        force: z.boolean().optional(),
        author,
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: 'Invalid request' }, 400);
    if (body.data.force && !requireOwner(c)) {
      return c.json({ error: 'Only the workspace owner can force-dispatch a blocked task' }, 403);
    }
    const res = await dispatchTask(ctx, {
      taskId: c.req.param('taskId'),
      runnerId: body.data.runnerId,
      model: body.data.model,
      accountId: body.data.accountId,
      reasoning: body.data.reasoning,
      actorId: await actorId(ctx, c, body.data.author.memberId),
      origin: c.req.header('x-strata-client'),
      force: body.data.force,
    });
    if (!res.ok) return c.json({ error: res.error, ...(res.blockers ? { blockers: res.blockers } : {}) }, res.status);
    return c.json({ threadId: res.threadId, changes: res.changes });
  });

  /** Blueprints Ask bar and Floorplan #ask=host selections land in the project's agent thread. */
  app.post('/projects/:projectId/ask', async (c) => {
    const body = z.object({ question: z.string().min(1).max(4000), focus: z.string().max(300).optional(), threadId: z.string().optional(), author }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid question' }, 400);
    const projectId = c.req.param('projectId');
    const threads = (await ctx.store.all('threads')).filter((t) => t.projectId === projectId);
    let thread = threads.find((t) => t.id === body.data.threadId) ?? threads[0];
    const origin = c.req.header('x-strata-client');
    const changes = [];
    if (!thread) {
      const project = (await ctx.store.get('projects', projectId)) as Project | undefined;
      if (!project) return c.json({ error: 'Project not found' }, 404);
      thread = { id: uid('th'), projectId, title: 'Blueprint questions', runnerId: 'claude-opus', status: 'active', updatedAt: new Date().toISOString(), messages: [] };
      changes.push(...(await commit(ctx, [upsert('threads', thread)], origin)));
    }
    const text = body.data.focus ? `About ${body.data.focus}: ${body.data.question}` : body.data.question;
    const human: ChatMessage = { id: uid('m'), role: 'human', senderName: body.data.author.name, senderHandle: body.data.author.handle, timestamp: new Date().toISOString(), text };
    const agent: ChatMessage = { id: uid('m'), role: 'agent', senderName: (await ctx.runners.runner(thread.runnerId)).name, runnerId: thread.runnerId, timestamp: new Date().toISOString(), text: '', streaming: true };
    changes.push(...(await appendMessages(ctx, thread.id, [human, agent], {}, origin)));
    streamReply(ctx, {
      threadId: thread.id,
      messageId: agent.id,
      runner: thread.runnerId,
      mode: 'chat',
      prompt: `A teammate is looking at the Floorplan architecture map in Blueprints.${body.data.focus ? ` They selected: ${body.data.focus}.` : ''}\nQuestion: ${body.data.question}`,
    });
    return c.json({ threadId: thread.id, changes });
  });

  /** Stop an in-flight AI reply in an Agent thread. */
  app.post('/threads/:threadId/cancel', async (c) => {
    const thread = (await ctx.store.get('threads', c.req.param('threadId'))) as ThreadRow | undefined;
    if (!thread) return c.json({ error: 'Thread not found' }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { messageId?: string };
    const targetIds = body.messageId
      ? [body.messageId]
      : thread.messages.filter((m) => m.streaming).map((m) => m.id);
    for (const id of targetIds) {
      activeThreadRuns.get(id)?.abort();
      activeThreadRuns.delete(id);
    }
    if (!targetIds.length) return c.json({ ok: true, changes: [] });
    const next: ThreadRow = {
      ...thread,
      messages: thread.messages.map((m) =>
        targetIds.includes(m.id) ? { ...m, text: m.text ? `${m.text}\n\n[Stopped]` : 'Stopped.', streaming: false } : m
      ),
    };
    const changes = await commit(ctx, [upsert('threads', next)], c.req.header('x-strata-client'));
    return c.json({ ok: true, changes });
  });

  return app;
}

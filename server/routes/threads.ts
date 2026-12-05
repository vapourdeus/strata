import { Hono } from 'hono';
import { z } from 'zod';
import { RUNNERS } from '../../src/lib/runners';
import type { AgentModelId, AgentThread, ChatMessage, ContextDoc, Project, TaskItem } from '../../src/types/strata';
import { background, commit, type AppContext } from '../context';
import { upsert } from '../db/store';
import { projectContext } from '../projectContext';
import { changedFiles, ensureWorktree, branchFor } from '../runners/worktrees';
import { isoDate, tidyCopy, uid } from '../util';

const runnerId = z.enum(['claude-opus', 'codex', 'gemini', 'fable']);
const author = z
  .object({ name: z.string().max(60), handle: z.string().max(60).optional(), memberId: z.string().max(40).optional() })
  .default({ name: 'Teammate' });

type ThreadRow = AgentThread & { worktreePath?: string };

const QUESTION_RULE =
  'If you need a decision from the team before you can continue, finish your reply with a fenced block tagged strata-question containing JSON: {"prompt":"question","options":[{"label":"short","summary":"one sentence ruling"}]}. Otherwise do not include that block.';

/** Pull an inline blocking question out of an agent reply. */
export function extractQuestion(text: string): { text: string; question?: ChatMessage['question'] } {
  const m = text.match(/```strata-question\s*([\s\S]*?)```/);
  if (!m) return { text };
  try {
    const q = JSON.parse(m[1]) as { prompt?: string; options?: { label?: string; summary?: string }[] };
    const options = (q.options ?? [])
      .filter((o) => o?.label)
      .slice(0, 4)
      .map((o, i) => ({ id: `opt-${i + 1}`, label: tidyCopy(String(o.label)).slice(0, 80), summary: tidyCopy(String(o.summary ?? o.label)).slice(0, 300) }));
    if (!q.prompt || options.length < 2) return { text: text.replace(m[0], '').trim() };
    return { text: text.replace(m[0], '').trim(), question: { id: uid('q'), prompt: tidyCopy(q.prompt).slice(0, 300), options } };
  } catch {
    return { text: text.replace(m[0], '').trim() };
  }
}

const QUOTA_RE = /usage limit|rate limit|quota|insufficient_quota|credit balance/i;

/** Re-read the thread and patch one message, so concurrent streams never clobber each other. */
async function patchMessage(ctx: AppContext, threadId: string, messageId: string, patch: Partial<ChatMessage>, threadPatch: Partial<AgentThread> = {}) {
  const t = (await ctx.store.get('threads', threadId)) as ThreadRow | undefined;
  if (!t) return;
  const messages = t.messages.map((m) => (m.id === messageId ? { ...m, ...patch } : m));
  await commit(ctx, [upsert('threads', { ...t, ...threadPatch, messages, updatedAt: 'Just now' })]);
}

async function appendMessages(ctx: AppContext, threadId: string, msgs: ChatMessage[], threadPatch: Partial<ThreadRow> = {}, origin?: string) {
  const t = (await ctx.store.get('threads', threadId)) as ThreadRow;
  return commit(ctx, [upsert('threads', { ...t, ...threadPatch, updatedAt: 'Just now', messages: [...t.messages, ...msgs] })], origin);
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
export function streamReply(ctx: AppContext, opts: { threadId: string; messageId: string; runner: AgentModelId; prompt: string; mode: 'chat' | 'task'; taskId?: string }) {
  return background(ctx, 'Agent run', async () => {
    const thread = (await ctx.store.get('threads', opts.threadId)) as ThreadRow;
    const system = `${await projectContext(ctx.store, thread.projectId)}\n\n${QUESTION_RULE}${
      thread.branch ? `\nYou are working on branch ${thread.branch}${opts.mode === 'task' ? ' inside an isolated git worktree. Make the change, run the relevant tests and summarize what you did.' : '.'}` : ''
    }`;
    let text = '';
    let last = 0;
    let pending: Promise<unknown> = Promise.resolve();
    const res = await ctx.runners.run({
      runnerId: opts.runner,
      system,
      prompt: opts.prompt,
      mode: opts.mode,
      cwd: opts.mode === 'task' ? thread.worktreePath : undefined,
      onDelta: (d) => {
        text += d;
        if (Date.now() - last > 250) {
          last = Date.now();
          const snapshot = text;
          pending = pending.then(() => patchMessage(ctx, opts.threadId, opts.messageId, { text: snapshot, streaming: true }));
        }
      },
      fallback: () => localReply(thread, opts),
    });
    await pending;
    const { text: body, question } = extractQuestion(res.text || text);
    const files = opts.mode === 'task' && thread.worktreePath ? await changedFiles(thread.worktreePath) : [];
    const quotaHit = !!res.error && QUOTA_RE.test(res.error);
    const patch: Partial<ChatMessage> = {
      text: body || 'Done.',
      streaming: false,
      ...(files.length ? { filesTouched: files.slice(0, 20) } : {}),
      ...(question ? { question: { ...question, targetContextId: await defaultContextId(ctx, thread), unblocksTaskId: opts.taskId ?? thread.linkedTaskId } } : {}),
      ...(quotaHit ? { quotaWarning: { remainingPercent: 0, branch: thread.branch ?? 'main', testsStatus: 'Paused at quota limit' } } : {}),
    };
    await patchMessage(ctx, opts.threadId, opts.messageId, patch, { status: question ? 'waiting-input' : 'active' });

    const taskId = opts.taskId ?? thread.linkedTaskId;
    if (taskId) {
      const task = (await ctx.store.get('tasks', taskId)) as TaskItem | undefined;
      if (task) {
        const next: TaskItem = question
          ? { ...task, blockedQuestion: question.prompt }
          : opts.mode === 'task' && !res.error && task.status === 'In progress'
            ? { ...task, status: 'In review' }
            : task;
        if (next !== task) await commit(ctx, [upsert('tasks', next)]);
      }
    }
  });
}

function localReply(thread: AgentThread, opts: { prompt: string; mode: 'chat' | 'task'; taskId?: string }): string {
  if (opts.mode === 'task') {
    return `Started ${opts.taskId ?? 'this task'} on branch ${thread.branch ?? 'main'} against your current Context and Blueprints. Local mode is active, so no files were changed. Connect Claude or Codex in Setup guide to run the agent for real.`;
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

async function nextTaskId(ctx: AppContext): Promise<string> {
  const n = (await ctx.store.all('tasks')).reduce((max, t) => {
    const m = t.id.match(/^T-(\d+)$/);
    return m ? Math.max(max, Number(m[1])) : max;
  }, 100);
  return `T-${n + 1}`;
}

/** Create the isolated worktree for a task and record it on the thread. */
async function prepareWorktree(ctx: AppContext, thread: ThreadRow, task: TaskItem): Promise<ThreadRow> {
  const project = (await ctx.store.get('projects', task.projectId)) as Project;
  const wt = await ensureWorktree({ dataDir: ctx.config.dataDir, projectId: task.projectId, taskId: task.id, repoPath: project.repoPath, branch: task.branch });
  return { ...thread, branch: wt.branch, worktreePath: wt.path };
}

export function threadRoutes(ctx: AppContext) {
  const app = new Hono();

  app.post('/threads', async (c) => {
    const body = z.object({ projectId: z.string(), runnerId: runnerId.default('codex'), title: z.string().max(120).optional() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid request' }, 400);
    const project = (await ctx.store.get('projects', body.data.projectId)) as Project | undefined;
    if (!project) return c.json({ error: 'Project not found' }, 404);
    const runner = await ctx.runners.runner(body.data.runnerId);
    const thread: AgentThread = {
      id: uid('th'),
      projectId: project.id,
      title: body.data.title ?? 'New conversation',
      runnerId: body.data.runnerId,
      status: 'active',
      updatedAt: 'Just now',
      messages: [
        { id: uid('m'), role: 'agent', senderName: runner.name, runnerId: runner.id, timestamp: 'Just now', text: `Connected to ${project.name} Context, Blueprints, Files and Tasks. What should we build next?` },
      ],
    };
    const changes = await commit(ctx, [upsert('threads', thread)], c.req.header('x-strata-client'));
    return c.json({ thread, changes });
  });

  /** Send a message; optionally dispatch it as a new task in an isolated worktree. */
  app.post('/threads/:threadId/messages', async (c) => {
    const body = z
      .object({ text: z.string().min(1).max(20_000), runnerId: runnerId.optional(), dispatch: z.boolean().default(false), author })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid message' }, 400);
    let thread = (await ctx.store.get('threads', c.req.param('threadId'))) as ThreadRow | undefined;
    if (!thread) return c.json({ error: 'Thread not found' }, 404);
    const origin = c.req.header('x-strata-client');
    const runner = body.data.runnerId ?? thread.runnerId;
    const changes = [];
    let taskId: string | undefined;
    if (body.data.dispatch) {
      const project = (await ctx.store.get('projects', thread.projectId)) as Project;
      taskId = await nextTaskId(ctx);
      const task: TaskItem = {
        id: taskId,
        projectId: thread.projectId,
        title: body.data.text.length > 56 ? `${body.data.text.slice(0, 56)}...` : body.data.text,
        milestone: project.milestones[0],
        status: 'In progress',
        assigneeId: (body.data.author.memberId ?? 'jaime') as TaskItem['assigneeId'],
        dueDate: isoDate(7),
        runnerId: runner,
        description: body.data.text,
        checklist: [{ id: uid('ck'), text: 'Implement and verify changes', done: false }],
        comments: [],
        branch: branchFor(taskId),
        startWeek: 2,
        durationWeeks: 2,
      };
      changes.push(...(await commit(ctx, [upsert('tasks', task)], origin)));
      thread = await prepareWorktree(ctx, { ...thread, linkedTaskId: taskId }, task);
    }
    const human: ChatMessage = {
      id: uid('m'),
      role: 'human',
      senderName: body.data.author.name,
      senderHandle: body.data.author.handle,
      timestamp: 'Just now',
      text: body.data.text,
    };
    const agent: ChatMessage = {
      id: uid('m'),
      role: 'agent',
      senderName: (await ctx.runners.runner(runner)).name,
      runnerId: runner,
      timestamp: 'Just now',
      text: '',
      streaming: true,
      linkedTaskId: taskId ?? thread.linkedTaskId,
    };
    changes.push(...(await appendMessages(ctx, thread.id, [human, agent], { runnerId: runner, linkedTaskId: thread.linkedTaskId, branch: thread.branch, worktreePath: thread.worktreePath, status: 'active' }, origin)));
    const history = transcript(thread);
    streamReply(ctx, {
      threadId: thread.id,
      messageId: agent.id,
      runner,
      mode: taskId ? 'task' : 'chat',
      taskId,
      prompt: `${history ? `Conversation so far:\n${history}\n\n` : ''}${body.data.author.name}: ${body.data.text}`,
    });
    return c.json({ changes, taskId, agentMessageId: agent.id });
  });

  /** Inline question buttons: record the ruling as a Context suggestion and unblock the task. */
  app.post('/threads/:threadId/answer', async (c) => {
    const body = z.object({ messageId: z.string(), optionId: z.string(), author }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid answer' }, 400);
    const thread = (await ctx.store.get('threads', c.req.param('threadId'))) as ThreadRow | undefined;
    const msg = thread?.messages.find((m) => m.id === body.data.messageId);
    const option = msg?.question?.options.find((o) => o.id === body.data.optionId);
    if (!thread || !msg?.question || !option) return c.json({ error: 'Question not found' }, 404);
    if (msg.question.resolvedOptionId) return c.json({ error: 'Already answered' }, 409);
    const origin = c.req.header('x-strata-client');
    const out = [];
    const docId = msg.question.targetContextId;
    if (docId) {
      const doc = (await ctx.store.get('contextDocs', docId)) as ContextDoc | undefined;
      if (doc) {
        out.push(
          upsert('contextDocs', {
            ...doc,
            suggestions: [
              { id: uid('sug'), author: body.data.author.name, createdAt: 'Just now', beforeText: '', afterText: option.summary, reason: `Confirmed in Agents thread: ${msg.question.prompt}`, status: 'pending' },
              ...doc.suggestions,
            ],
          })
        );
      }
    }
    const taskId = msg.question.unblocksTaskId;
    if (taskId) {
      const task = (await ctx.store.get('tasks', taskId)) as TaskItem | undefined;
      if (task) out.push(upsert('tasks', { ...task, status: 'In progress', blockedQuestion: undefined }));
    }
    const ack: ChatMessage = {
      id: uid('m'),
      role: 'agent',
      senderName: (await ctx.runners.runner(thread.runnerId)).name,
      runnerId: thread.runnerId,
      timestamp: 'Just now',
      text: '',
      streaming: true,
      linkedTaskId: taskId,
    };
    const messages = [
      ...thread.messages.map((m) => (m.id === msg.id ? { ...m, question: { ...m.question!, resolvedOptionId: option.id, resolvedBy: body.data.author.name } } : m)),
      ack,
    ];
    out.push(upsert('threads', { ...thread, status: 'active', updatedAt: 'Just now', messages }));
    const changes = await commit(ctx, out, origin);
    streamReply(ctx, {
      threadId: thread.id,
      messageId: ack.id,
      runner: thread.runnerId,
      mode: taskId && thread.worktreePath ? 'task' : 'chat',
      taskId,
      prompt: `Earlier you asked: ${msg.question.prompt}\nThe team chose: ${option.label}. ${option.summary}\nThis is now recorded as a tracked Context suggestion. Continue the work.`,
    });
    return c.json({ changes });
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
      timestamp: 'Just now',
      text: '',
      streaming: true,
      linkedTaskId: thread.linkedTaskId,
    };
    const messages = [...thread.messages.map((m) => (m.quotaWarning ? { ...m, quotaWarning: { ...m.quotaWarning, handedOffTo: next } } : m)), agent];
    out.push(upsert('threads', { ...thread, runnerId: next, updatedAt: 'Just now', messages }));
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
    const body = z.object({ runnerId: runnerId.default('codex'), author }).safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: 'Invalid request' }, 400);
    const task = (await ctx.store.get('tasks', c.req.param('taskId'))) as TaskItem | undefined;
    if (!task) return c.json({ error: 'Task not found' }, 404);
    const existing = (await ctx.store.all('threads')).find((t) => t.linkedTaskId === task.id);
    if (existing) return c.json({ threadId: existing.id, changes: [] });
    const runner = body.data.runnerId;
    const origin = c.req.header('x-strata-client');
    const branch = task.branch || branchFor(task.id);
    let thread: ThreadRow = {
      id: uid('th'),
      projectId: task.projectId,
      title: `${task.title} (${task.id})`,
      runnerId: runner,
      linkedTaskId: task.id,
      branch,
      status: 'active',
      updatedAt: 'Just now',
      messages: [],
    };
    thread = await prepareWorktree(ctx, thread, { ...task, branch });
    const agent: ChatMessage = {
      id: uid('m'),
      role: 'agent',
      senderName: (await ctx.runners.runner(runner)).name,
      runnerId: runner,
      timestamp: 'Just now',
      text: `Started working on ${task.id}: "${task.title}". Reading linked Context and Blueprints now.`,
      streaming: true,
      linkedTaskId: task.id,
    };
    thread.messages = [agent];
    const changes = await commit(ctx, [upsert('tasks', { ...task, runnerId: runner, status: 'In progress', branch }), upsert('threads', thread)], origin);
    const checklist = task.checklist.map((i) => `- [${i.done ? 'x' : ' '}] ${i.text}`).join('\n');
    streamReply(ctx, {
      threadId: thread.id,
      messageId: agent.id,
      runner,
      mode: 'task',
      taskId: task.id,
      prompt: `Task ${task.id}: ${task.title}\n\n${task.description}\n\nChecklist:\n${checklist || '- none'}\n\nLinked Context: ${task.linkedContextId ?? 'none'}. Linked Blueprint: ${task.linkedBlueprintId ?? 'none'}.`,
    });
    return c.json({ threadId: thread.id, changes });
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
      thread = { id: uid('th'), projectId, title: 'Blueprint questions', runnerId: 'claude-opus', status: 'active', updatedAt: 'Just now', messages: [] };
      changes.push(...(await commit(ctx, [upsert('threads', thread)], origin)));
    }
    const text = body.data.focus ? `About ${body.data.focus}: ${body.data.question}` : body.data.question;
    const human: ChatMessage = { id: uid('m'), role: 'human', senderName: body.data.author.name, senderHandle: body.data.author.handle, timestamp: 'Just now', text };
    const agent: ChatMessage = { id: uid('m'), role: 'agent', senderName: (await ctx.runners.runner(thread.runnerId)).name, runnerId: thread.runnerId, timestamp: 'Just now', text: '', streaming: true };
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

  return app;
}

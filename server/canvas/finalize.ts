/* 3-step Frontier Model Finalize: clarifying questions -> project brief -> milestones for Tasks. */
import type {
  AgentModelId,
  BlueprintDoc,
  CanvasBoard,
  CanvasNode,
  CanvasRoomMessage,
  Change,
  ClarifyQuestion,
  ContextDoc,
  FinalizeBrief,
  FinalizePlan,
  PlanImpact,
  PlanIssue,
  PlanMode,
  PlanTask,
  Project,
  TaskItem,
} from '../../src/types/strata';
import { upsert, del } from '../db/store';
import type { AppContext } from '../context';
import { reserveTaskIds } from '../taskIds';
import type { Architecture, PlanFile } from '../floorplan/compiler';
import { extractJson, projectContext } from '../projectContext';
import { isoDate, slugify, tidyCopy } from '../util';
import { boardFingerprint, lockReason, planImpact, planMode, taskFingerprint } from '../../src/lib/plan';

export interface BoardSnapshot {
  project: Project;
  board: CanvasBoard;
  nodes: CanvasNode[];
  messages: CanvasRoomMessage[];
  /** Anything but the project's first plan. */
  isFeature: boolean;
  mode: PlanMode;
  /** The canvases this finalize covers: every draft canvas for the first plan, otherwise just this one. */
  boardIds: string[];
  tasks: TaskItem[];
}

export async function loadBoard(ctx: AppContext, projectId: string, boardId: string): Promise<BoardSnapshot> {
  const project = (await ctx.store.get('projects', projectId)) as Project | undefined;
  const board = (await ctx.store.get('boards', boardId)) as CanvasBoard | undefined;
  if (!project || !board || board.projectId !== projectId) throw Object.assign(new Error('Board not found'), { status: 404 });
  const mode = planMode(project, board);
  // Before the first finalize, every canvas in the project belongs to its first plan.
  const boardIds =
    mode === 'setup'
      ? (await ctx.store.all('boards')).filter((x) => x.projectId === projectId && (x.id === boardId || !x.finalizedAt)).map((x) => x.id)
      : [boardId];
  const nodes = (await ctx.store.all('nodes')).filter((n) => boardIds.includes(n.boardId));
  const messages = (await ctx.store.all('roomMessages')).filter((m) => boardIds.includes(m.boardId));
  const tasks = (await ctx.store.all('tasks')).filter((t) => t.projectId === projectId);
  return { project, board, nodes, messages, isFeature: mode !== 'setup', mode, boardIds, tasks };
}

function boardDigest(b: BoardSnapshot): string {
  const lines = [`Canvas board "${b.board.name}" (${b.isFeature ? 'feature expansion of a shipped project' : 'new project'}).`, '', 'Cards:'];
  for (const n of b.nodes) {
    lines.push(`- [${n.kind}] ${n.title}: ${n.note}${n.fileMeta ? ` (file ${n.fileMeta.filename}: ${n.fileMeta.excerpt})` : ''} votes ${n.votes}, milestone ${n.milestone}`);
    for (const c of n.comments) lines.push(`  - ${c.authorName}: ${c.text}`);
  }
  if (b.messages.length) {
    lines.push('', 'Room chat:');
    for (const m of b.messages.slice(-30)) lines.push(`- ${m.senderName}: ${m.text}`);
  }
  return lines.join('\n');
}

const DEFAULT_QUESTIONS: ClarifyQuestion[] = [
  {
    id: 'q-users',
    question: 'Who is the primary user for the first release?',
    options: ['A single operator or small internal team', 'External end users signing in on their own'],
  },
  {
    id: 'q-scope',
    question: 'What matters most for the first milestone?',
    options: ['Ship the core end-to-end flow quickly with simple local storage', 'Start with polished auth, permissions, and export/reporting'],
  },
];

function featureQuestions(b: BoardSnapshot): ClarifyQuestion[] {
  const first = b.nodes[0]?.title ?? b.board.name;
  return [
    {
      id: 'q-integrate',
      question: `Should "${b.board.name}" reuse the existing data model or add its own tables?`,
      options: ['Extend the existing data model and Blueprints', 'Add a separate module with its own storage'],
    },
    {
      id: 'q-first',
      question: `Which part should agents build first?`,
      options: [`Start with ${first}`, 'Start with the riskiest technical spike'],
    },
  ];
}

const sanitizeQuestions = (qs: unknown): ClarifyQuestion[] | undefined => {
  if (!Array.isArray(qs)) return undefined;
  const out = qs
    .filter((q): q is { question: string; options: unknown[] } => !!q && typeof q.question === 'string' && Array.isArray(q.options))
    .slice(0, 4)
    .map((q, i) => ({
      id: `q-${i + 1}`,
      question: tidyCopy(q.question).slice(0, 200),
      options: q.options.filter((o): o is string => typeof o === 'string').slice(0, 3).map((o) => tidyCopy(o).slice(0, 160)),
    }))
    .filter((q) => q.options.length >= 2);
  return out.length ? out : undefined;
};

export async function clarify(
  ctx: AppContext,
  b: BoardSnapshot,
  modelId: AgentModelId
): Promise<{ questions: ClarifyQuestion[]; warnings: string[]; mode: PlanMode }> {
  const fallback = b.isFeature ? featureQuestions(b) : DEFAULT_QUESTIONS;
  const warnings: string[] = [];
  if (b.mode === 'update') {
    const existingForBoard = b.tasks.filter((t) => t.sourceBoardId && b.boardIds.includes(t.sourceBoardId));
    const lockedCount = existingForBoard.filter((t) => !!lockReason(t)).length;
    warnings.push(
      `This canvas was already finalized (${existingForBoard.length} existing task${existingForBoard.length === 1 ? '' : 's'}). Re-finalizing only accounts for net-new or changed cards${
        lockedCount > 0 ? `, and ${lockedCount} started or edited task${lockedCount === 1 ? '' : 's'} will stay untouched` : ''
      }.`
    );
  }
  if (!b.nodes.length) return { questions: fallback, warnings, mode: b.mode };

  const existingTasksSummary =
    b.mode !== 'setup' && b.tasks.length
      ? `\n\nALREADY FINALIZED TASKS (DO NOT re-ask questions about these or overwrite them; focus ONLY on net-new additions, changes, and any logic conflicts with the existing build):\n${b.tasks
          .slice(0, 60)
          .map((t) => `- ${t.id} [${t.milestone}] ${t.title} (${t.status}): ${t.description.slice(0, 120)}`)
          .join('\n')}`
      : '';

  const instruction =
    b.mode === 'update'
      ? `This canvas was ALREADY finalized earlier. Compare the canvas cards and chat against the ALREADY FINALIZED TASKS above. Ask ONLY 1 to 3 clarifying questions about NET-NEW additions, changed details, or potential logic conflicts with the existing build. Do NOT re-ask questions that are already decided in the existing build. Also include a "warnings" array listing any logic conflicts or risks to existing tasks (or [] if none). Reply with JSON only: {"questions":[{"question":"...","options":["...","..."]}],"warnings":["..."]}`
      : b.mode === 'add'
        ? `This canvas adds a new feature on top of an existing build. Review the existing tasks above and ask 2 or 3 clarifying questions focused ONLY on how this new feature integrates with (or might conflict with) the current build. Also include a "warnings" array for any logic conflicts with existing tasks (or [] if none). Reply with JSON only: {"questions":[{"question":"...","options":["...","..."]}],"warnings":["..."]}`
        : `Read every card, file and chat message above. Ask the two or three most important clarifying questions the team must answer before a project brief can be written. Each question needs two or three short answer options. Reply with JSON only: {"questions":[{"question":"...","options":["...","..."]}],"warnings":[]}`;

  const res = await ctx.runners.run({
    runnerId: modelId,
    system: await projectContext(ctx.store, b.project.id, { maxChars: 24_000 }),
    prompt: `${boardDigest(b)}${existingTasksSummary}\n\n${instruction}`,
    fallback: () => JSON.stringify({ questions: fallback, warnings: [] }),
  });
  const parsed = extractJson<{ questions?: unknown; warnings?: unknown }>(res.text);
  if (Array.isArray(parsed?.warnings)) {
    for (const w of parsed.warnings.slice(0, 4)) {
      if (typeof w === 'string' && w.trim()) warnings.push(tidyCopy(w).slice(0, 260));
    }
  }
  return { questions: sanitizeQuestions(parsed?.questions) ?? fallback, warnings, mode: b.mode };
}

/** Interactive chat refinement on Step 2 (Review project brief) before generating tasks. */
export async function reviseBrief(
  ctx: AppContext,
  b: BoardSnapshot,
  modelId: AgentModelId,
  current: FinalizeBrief,
  instruction: string
): Promise<{ brief: FinalizeBrief; reply: string }> {
  const res = await ctx.runners.run({
    runnerId: modelId,
    system: await projectContext(ctx.store, b.project.id, { maxChars: 20_000 }),
    prompt: `${boardDigest(b)}\n\nCurrent brief:\n${JSON.stringify(current)}\n\nThe team asks to change the brief:\n"${instruction}"\n\nUpdate the brief title, summary, and scope items to match what the team asked. Reply with JSON only: {"reply":"one sentence confirming what changed","title":"...","summary":"...","scope":[{"title":"...","note":"..."}]}`,
    fallback: () =>
      JSON.stringify({
        reply: 'Updated the brief with your note.',
        title: current.title,
        summary: `${current.summary} ${instruction}`.slice(0, 1200),
        scope: current.scope,
      }),
  });
  const parsed = extractJson<{ reply?: string; title?: string; summary?: string; scope?: { title?: string; note?: string }[] }>(res.text);
  if (!parsed?.summary) {
    return {
      brief: { ...current, summary: `${current.summary}\n${instruction}`.slice(0, 1200) },
      reply: 'Added your note to the brief.',
    };
  }
  const scope = Array.isArray(parsed.scope)
    ? parsed.scope.filter((s) => s?.title).map((s) => ({ title: tidyCopy(String(s.title)).slice(0, 80), note: tidyCopy(String(s.note ?? '')).slice(0, 240) }))
    : current.scope;
  return {
    brief: {
      title: tidyCopy(String(parsed.title || current.title)).slice(0, 100),
      summary: tidyCopy(String(parsed.summary)).slice(0, 1400),
      scope: scope.length ? scope : current.scope,
    },
    reply: tidyCopy(String(parsed.reply || 'Updated the brief.')).slice(0, 260),
  };
}

function fallbackBrief(b: BoardSnapshot, name: string, answers: { question: string; answer: string }[]): FinalizeBrief {
  const cleanTitle = (s: string) => s.replace(/\.+$/, '').trim();
  const titles = b.nodes.map((n) => cleanTitle(n.title).toLowerCase());
  const summary = b.isFeature
    ? `New section "${b.board.name}" extends ${b.project.name} with ${titles.join(', ') || 'the ideas on this canvas'}. It integrates with existing Context and Blueprints while appending new milestone tasks.`
    : `${name} brings ${titles.slice(0, 4).join(', ') || 'the ideas on this canvas'} into one focused workspace.${answers
        .map((a) => ` ${a.question.replace(/\?$/, '')}: ${cleanTitle(a.answer).toLowerCase()}.`)
        .join('')}`;
  return {
    title: b.isFeature ? `${b.project.name}: ${b.board.name}` : name,
    summary: tidyCopy(summary).replace(/\.{2,}/g, '.'),
    scope: b.nodes.map((n) => ({ title: cleanTitle(n.title), note: tidyCopy(n.note).replace(/\.{2,}/g, '.') })),
  };
}

export async function brief(
  ctx: AppContext,
  b: BoardSnapshot,
  modelId: AgentModelId,
  name: string,
  answers: { question: string; answer: string }[]
): Promise<FinalizeBrief> {
  const fb = fallbackBrief(b, name, answers);
  const res = await ctx.runners.run({
    runnerId: modelId,
    system: await projectContext(ctx.store, b.project.id, { maxChars: 10_000 }),
    prompt: `${boardDigest(b)}\n\nConfirmed answers:\n${answers.map((a) => `- ${a.question} ${a.answer}`).join('\n')}\n\nWrite a clear plain-English ${b.isFeature ? 'feature delta brief' : 'project brief'} for "${fb.title}". Reply with JSON only: {"summary":"three to five sentences","scope":[{"title":"short","note":"one sentence"}]}`,
    fallback: () => JSON.stringify(fb),
  });
  const parsed = extractJson<{ summary?: string; scope?: { title?: string; note?: string }[] }>(res.text);
  if (!parsed?.summary) return fb;
  const scope = Array.isArray(parsed.scope)
    ? parsed.scope.filter((s) => s?.title).map((s) => ({ title: tidyCopy(String(s.title)).slice(0, 80), note: tidyCopy(String(s.note ?? '')).slice(0, 240) }))
    : [];
  return { title: fb.title, summary: tidyCopy(parsed.summary).slice(0, 1200), scope: scope.length ? scope : fb.scope };
}

async function nextNumber(ctx: AppContext, collection: 'tasks' | 'contextDocs' | 'blueprints', prefix: string): Promise<() => string> {
  const items = await ctx.store.all(collection);
  let n = items.reduce((max, it) => {
    const m = it.id.match(new RegExp(`^${prefix}-(\\d+)$`));
    return m ? Math.max(max, Number(m[1])) : max;
  }, 100);
  return () => `${prefix}-${++n}`;
}

interface DraftTask {
  title: string;
  milestone: string;
  description: string;
}

const SETUP_MILESTONES = ['Foundation', 'Core features', 'Launch'];

let keySeq = 0;
const newKey = () => `k${Date.now().toString(36)}${(keySeq++).toString(36)}`;

/** Existing tasks this canvas made, as plan rows: unstarted ones can change, the rest are kept and flagged. */
function ownRows(b: BoardSnapshot): PlanTask[] {
  return b.tasks
    .filter((t) => t.sourceBoardId && b.boardIds.includes(t.sourceBoardId))
    .map((t) => {
      const why = lockReason(t);
      return {
        key: t.id,
        existingId: t.id,
        title: t.title,
        description: t.description,
        checklist: t.checklist.map((c) => c.text),
        milestone: t.milestone,
        ...(why ? { locked: true, lockReason: why } : {}),
      };
    });
}

function otherTasksDigest(b: BoardSnapshot): string {
  const others = b.tasks.filter((t) => !t.sourceBoardId || !b.boardIds.includes(t.sourceBoardId));
  if (!others.length) return '';
  return `\n\nTasks already in the project (do not duplicate them; reuse their names when you refer to them):\n${others
    .slice(0, 60)
    .map((t) => `- ${t.id} [${t.milestone}] ${t.title} (${t.status})`)
    .join('\n')}`;
}

/** Keep a plan well formed: known milestones, trimmed copy, locked rows exactly as they are. */
export function sanitizePlan(raw: unknown, base: FinalizePlan, locked: PlanTask[]): FinalizePlan {
  const r = (raw ?? {}) as { milestones?: unknown; tasks?: unknown };
  const ms = Array.isArray(r.milestones)
    ? r.milestones.map((m) => tidyCopy(String(m ?? '')).slice(0, 60)).filter(Boolean).slice(0, 12)
    : base.milestones;
  const milestones = [...new Set(ms.length ? ms : base.milestones)];
  const lockedIds = new Set(locked.map((l) => l.existingId));
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
  const lockedTitles = new Set(locked.map((l) => norm(l.title)));
  const editableByTitle = new Map(base.tasks.filter((p) => p.existingId).map((p) => [norm(p.title), p.existingId!]));
  const seen = new Set<string>();
  const seenTitles = new Set<string>();
  const tasks: PlanTask[] = [];
  for (const t of Array.isArray(r.tasks) ? (r.tasks as Record<string, unknown>[]) : []) {
    if (!t || !t.title) continue;
    const title = tidyCopy(String(t.title)).slice(0, 90);
    const titleKey = norm(title);
    const existingId = typeof t.existingId === 'string' ? t.existingId : typeof t.id === 'string' ? t.id : undefined;
    if (existingId && lockedIds.has(existingId)) continue;
    if (!existingId && lockedTitles.has(titleKey)) continue;
    let validExisting = existingId && base.tasks.some((p) => p.existingId === existingId) ? existingId : undefined;
    if (!validExisting && editableByTitle.has(titleKey)) validExisting = editableByTitle.get(titleKey);
    if (validExisting && seen.has(validExisting)) continue;
    if (seenTitles.has(titleKey)) continue;
    if (validExisting) seen.add(validExisting);
    seenTitles.add(titleKey);
    const milestone = tidyCopy(String(t.milestone ?? '')).slice(0, 60);
    if (milestone && !milestones.includes(milestone)) milestones.push(milestone);
    tasks.push({
      key: typeof t.key === 'string' && t.key ? t.key : validExisting ?? newKey(),
      ...(validExisting ? { existingId: validExisting } : {}),
      title,
      description: tidyCopy(String(t.description ?? '')).slice(0, 400),
      checklist: (Array.isArray(t.checklist) ? t.checklist : []).map((c) => tidyCopy(String(c)).slice(0, 120)).filter(Boolean).slice(0, 8),
      milestone: milestone || milestones[milestones.length - 1] || 'Next',
    });
  }
  for (const l of locked) if (!milestones.includes(l.milestone)) milestones.push(l.milestone);
  return { mode: base.mode, milestones, tasks: [...tasks, ...locked] };
}

function fallbackPlan(b: BoardSnapshot, br: FinalizeBrief): FinalizePlan {
  const rows = ownRows(b);
  const scope = br.scope.length ? br.scope : b.nodes.map((n) => ({ title: n.title, note: n.note }));
  const work = (s: { title: string; note: string }, milestone: string): PlanTask => ({
    key: newKey(),
    title: s.title,
    description: s.note,
    checklist: [`Build ${s.title.toLowerCase()}`, 'Check it against the Context brief', 'Add tests'],
    milestone,
  });
  if (b.mode === 'setup') {
    const [foundation, core, launch] = SETUP_MILESTONES;
    return {
      mode: 'setup',
      milestones: SETUP_MILESTONES,
      tasks: [
        { key: newKey(), title: 'Set up the project skeleton', description: 'Create the app, the server and the database so every later task has a home.', checklist: ['Create the app and server', 'Set up the database', 'Add a first passing test'], milestone: foundation },
        ...scope.map((s) => work(s, core)),
        { key: newKey(), title: 'Test end to end and polish', description: 'Walk through the whole flow, fix rough edges and get it ready to share.', checklist: ['Test the main flow end to end', 'Fix layout and copy issues', 'Write a short readme'], milestone: launch },
      ],
    };
  }
  const milestone = b.board.name;
  if (b.mode === 'update') {
    const known = new Set(rows.map((r) => r.title.toLowerCase()));
    return {
      mode: 'update',
      milestones: [...new Set([...b.project.milestones, milestone])],
      tasks: [...rows.filter((r) => !r.locked), ...scope.filter((s) => !known.has(s.title.toLowerCase())).map((s) => work(s, rows[0]?.milestone ?? milestone)), ...rows.filter((r) => r.locked)],
    };
  }
  return { mode: 'add', milestones: [...b.project.milestones, milestone], tasks: scope.map((s) => work(s, milestone)) };
}

const PLAN_SHAPE = '{"milestones":["..."],"tasks":[{"id":"existing task id or omit for new","title":"short","milestone":"one of milestones exactly","description":"one or two sentences an agent can act on","checklist":["concrete step","..."]}]}';

/** Step 3: the model drafts the actual milestones and tasks, which the team can edit before anything is written. */
export async function draftPlan(ctx: AppContext, b: BoardSnapshot, modelId: AgentModelId, br: FinalizeBrief): Promise<FinalizePlan> {
  const fallback = fallbackPlan(b, br);
  const rows = ownRows(b);
  const locked = rows.filter((r) => r.locked);
  const editable = rows.filter((r) => !r.locked);
  const guide =
    b.mode === 'setup'
      ? 'This is the project\'s first plan. Propose three to five milestones in build order, then the tasks for each.'
      : b.mode === 'add'
        ? `This canvas adds a feature to an existing project. Put its tasks under a new milestone named "${b.board.name}". You may place a task in an existing milestone (${b.project.milestones.join(' | ')}) when it clearly belongs there.`
        : `This canvas was finalized before and has changed. Keep every existing task intact by preserving its "id" unless the user explicitly asked to change or drop it, and ADD only net-new tasks for newly added cards or details. These tasks are already started or edited and must never be overwritten or duplicated: ${locked.map((l) => `${l.existingId ? `${l.existingId} ` : ''}${l.title}`).join('; ') || 'none'}.`;
  const res = await ctx.runners.run({
    runnerId: modelId,
    system: await projectContext(ctx.store, b.project.id, { maxChars: 10_000 }),
    prompt: `Brief: ${br.summary}\nScope:\n${br.scope.map((s) => `- ${s.title}: ${s.note}`).join('\n')}${otherTasksDigest(b)}${
      editable.length ? `\n\nThis canvas's current tasks:\n${editable.map((e) => `- id ${e.existingId} [${e.milestone}] ${e.title}: ${e.description}`).join('\n')}` : ''
    }\n\n${guide} Make each task small enough for one agent run, with a clear description and a checklist. Reply with JSON only: ${PLAN_SHAPE}`,
    fallback: () => JSON.stringify(fallback),
  });
  const parsed = extractJson<FinalizePlan>(res.text);
  if (!parsed || !Array.isArray(parsed.tasks) || !parsed.tasks.length) return fallback;
  const base: FinalizePlan = { ...fallback, tasks: editable };
  return sanitizePlan(parsed, { ...base, milestones: b.mode === 'setup' ? [] : fallback.milestones }, locked);
}

/** The chat bar under the plan: the model edits the plan as asked. */
export async function revisePlan(ctx: AppContext, b: BoardSnapshot, modelId: AgentModelId, plan: FinalizePlan, instruction: string): Promise<{ plan: FinalizePlan; reply: string }> {
  const locked = plan.tasks.filter((t) => t.locked);
  const res = await ctx.runners.run({
    runnerId: modelId,
    system: await projectContext(ctx.store, b.project.id, { maxChars: 8_000 }),
    prompt: `Current plan:\n${JSON.stringify({ milestones: plan.milestones, tasks: plan.tasks.filter((t) => !t.locked).map((t) => ({ id: t.existingId, key: t.key, title: t.title, milestone: t.milestone, description: t.description, checklist: t.checklist })) })}\nStarted tasks that must stay as they are: ${locked.map((l) => l.title).join('; ') || 'none'}${otherTasksDigest(b)}\n\nThe team asks: "${instruction}"\n\nChange the plan as asked and nothing else. Keep each task's "key" and "id" when you keep it. Reply with JSON only: {"reply":"one sentence on what you changed","milestones":[...],"tasks":[{"key":"...","id":"...","title":"...","milestone":"...","description":"...","checklist":["..."]}]}`,
    fallback: () => JSON.stringify({ reply: 'Connect an AI account in Setup guide to change the plan by chat. You can still edit it by hand.', unchanged: true }),
  });
  const parsed = extractJson<FinalizePlan & { reply?: string; unchanged?: boolean }>(res.text);
  if (!parsed || parsed.unchanged || !Array.isArray(parsed.tasks)) {
    return { plan, reply: tidyCopy(parsed?.reply ?? 'I could not change the plan that way. Try rewording it, or edit it by hand.') };
  }
  return { plan: sanitizePlan(parsed, plan, locked), reply: tidyCopy(String(parsed.reply ?? 'Updated the plan.')).slice(0, 300) };
}

/** Rule-based checks that need no model, so every plan gets them. */
export function planLint(plan: FinalizePlan, others: TaskItem[]): PlanIssue[] {
  const issues: PlanIssue[] = [];
  const titles = new Map<string, string>();
  const otherTitles = new Map(others.map((t) => [t.title.trim().toLowerCase(), t]));
  for (const t of plan.tasks) {
    if (t.locked) continue;
    const key = t.title.trim().toLowerCase();
    if (!key) issues.push({ text: 'A task has no title.', taskKey: t.key });
    else if (titles.has(key)) issues.push({ text: `"${t.title}" appears twice in this plan.`, taskKey: t.key });
    else if (otherTitles.has(key)) issues.push({ text: `"${t.title}" looks like ${otherTitles.get(key)!.id}, which the project already has.`, taskKey: t.key });
    titles.set(key, t.key);
    if (key && t.description.trim().length < 12) issues.push({ text: `"${t.title}" has almost no description, so an agent will have to guess what you want.`, taskKey: t.key });
    if (key && !t.checklist.length) issues.push({ text: `"${t.title}" has no checklist, so it is hard to tell when it is done.`, taskKey: t.key });
    if (t.checklist.length > 7) issues.push({ text: `"${t.title}" is large for one agent run. Consider splitting it.`, taskKey: t.key });
  }
  if (plan.mode === 'setup') {
    for (const m of plan.milestones) if (!plan.tasks.some((t) => t.milestone === m)) issues.push({ text: `${m} has no tasks yet.` });
  }
  if (!plan.tasks.some((t) => !t.locked)) issues.push({ text: 'This plan has no tasks to create.' });
  return issues;
}

/** Before anything is written the model re-reads the plan, including the team's own edits, against the whole project. */
export async function checkPlan(ctx: AppContext, b: BoardSnapshot, modelId: AgentModelId, plan: FinalizePlan): Promise<PlanIssue[]> {
  const others = b.tasks.filter((t) => !t.sourceBoardId || !b.boardIds.includes(t.sourceBoardId));
  const issues = planLint(plan, others);
  const res = await ctx.runners.run({
    runnerId: modelId,
    system: await projectContext(ctx.store, b.project.id, { maxChars: 10_000 }),
    prompt: `${boardDigest(b)}${otherTasksDigest(b)}\n\nPlan about to be created (the team may have edited it):\n${plan.tasks
      .map((t) => `- key ${t.key} [${t.milestone}] ${t.title}: ${t.description} Checklist: ${t.checklist.join('; ')}`)
      .join('\n')}\n\nReview it before tasks are created. Point out only real problems: missing steps, wrong order, tasks that conflict with or duplicate existing work or Context, or tasks too vague or too big for one agent run. Name the existing task or doc when there is a conflict. At most five. If it is sound, reply with an empty list. Reply with JSON only: {"issues":[{"text":"one or two sentences","key":"task key or omit"}]}`,
    fallback: () => JSON.stringify({ issues: [] }),
  });
  const parsed = extractJson<{ issues?: { text?: string; key?: string }[] }>(res.text)?.issues;
  if (Array.isArray(parsed)) {
    for (const i of parsed.slice(0, 5)) {
      if (!i?.text) continue;
      const taskKey = i.key && plan.tasks.some((t) => t.key === i.key) ? i.key : undefined;
      issues.push({ text: tidyCopy(String(i.text)).slice(0, 300), ...(taskKey ? { taskKey } : {}) });
    }
  }
  return issues;
}

/** Planned Floorplan for a greenfield project: one UI file and one server route per task. */
export function planFromTasks(name: string, summary: string, tasks: DraftTask[]): { plan: Record<string, unknown>; architecture: Architecture; files: string[] } {
  const files: PlanFile[] = [
    { path: 'src/lib/api.ts', name: 'API client', description: 'Typed fetch wrapper the screens use to reach the server.' },
    { path: 'server/db/store.ts', name: 'Data store', description: 'Persists project data in the database.', data: ['db'] },
  ];
  const endpoints: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const t of tasks) {
    let slug = slugify(t.title, 28);
    while (seen.has(slug)) slug = `${slug}-x`;
    seen.add(slug);
    const pascal = slug.replace(/(^|-)([a-z0-9])/g, (_, __, c: string) => c.toUpperCase());
    const route = `/api/${slug}`;
    files.push({
      path: `src/features/${slug}/${pascal}.tsx`,
      name: t.title,
      description: t.description || `Screen for ${t.title}.`,
      uses: ['src/lib/api.ts'],
      calls: [`GET ${route}`],
    });
    files.push({ path: `server/routes/${slug}.ts`, name: `${t.title} API`, description: `Server logic for ${t.title}.`, uses: ['server/db/store.ts'] });
    endpoints.push({ method: 'GET', path: route, file: `server/routes/${slug}.ts`, name: `Read ${t.title}`, description: `Loads data for ${t.title}.`, access: 'signed-in' });
  }
  const plan = {
    $schema: 'floorplan/plan@1',
    source: 'Strata Canvas',
    stack: ['React web app', 'Node API server', 'SQLite database'],
    assumptions: ['Designed together on the Strata Canvas and finalized into milestones.'],
    questions: [],
    files,
    endpoints,
  };
  const architecture: Architecture = {
    $schema: 'floorplan/architecture@1',
    project: { name, summary: summary.slice(0, 400) },
    nodes: [
      { id: 'ui', label: 'Web app', kind: 'ui', summary: 'Screens drafted on the canvas.', paths: ['src/**'] },
      { id: 'api', label: 'API server', kind: 'service', summary: 'Routes and data access.', paths: ['server/**'] },
      { id: 'db', label: 'Database', kind: 'external', summary: 'Stores project data.' },
    ],
    edges: [],
    tour: [
      { node: 'ui', title: 'Web app', note: 'Built from the ideas on your canvas.' },
      { node: 'api', title: 'API server', note: 'Serves and stores the data each screen needs.' },
    ],
  };
  return { plan, architecture, files: files.map((f) => f.path) };
}

export interface ForgeResult {
  changes: Change[];
  floorplan?: { slug: string; plan: Record<string, unknown>; architecture: Architecture };
  createdTaskIds: string[];
  impact: PlanImpact;
  /** Started or hand-edited tasks Finalize kept as they were, for the team to look at. */
  flagged: string[];
  /** Release reserved task IDs after committing changes. */
  releaseTasks?: () => void;
}

/** Writes exactly the confirmed plan. Nothing another canvas made is ever changed or removed. */
export async function forge(
  ctx: AppContext,
  b: BoardSnapshot,
  opts: { name: string; brief: FinalizeBrief; answers: { question: string; answer: string }[]; author: string; assigneeId: string; plan: FinalizePlan }
): Promise<ForgeResult> {
  const plan: FinalizePlan = { ...opts.plan, mode: b.mode };
  const impact = planImpact(plan, b.project, b.tasks, b.board.id, b.boardIds);
  const nextCtx = await nextNumber(ctx, 'contextDocs', 'CTX');
  const nextBp = await nextNumber(ctx, 'blueprints', 'BP');
  const changes: Change[] = [];
  const pid = b.project.id;
  const name = (b.mode === 'setup' ? opts.name.trim() : '') || b.project.name;
  const own = b.tasks.filter((t) => t.sourceBoardId && b.boardIds.includes(t.sourceBoardId));
  const byId = new Map(own.map((t) => [t.id, t]));
  const flagged = own.filter((t) => lockReason(t)).map((t) => t.id);
  const newTaskCount = plan.tasks.filter((p) => {
    if (p.locked) return false;
    const prev = p.existingId ? byId.get(p.existingId) : undefined;
    return !prev;
  }).length;
  const { ids: reservedIds, release: releaseTasks } = await reserveTaskIds(ctx, newTaskCount);
  let taskCursor = 0;
  const nextTask = () => reservedIds[taskCursor++] ?? `T-${Date.now()}`;

  const docs = (await ctx.store.all('contextDocs')).filter((d) => d.projectId === pid);
  const bps = (await ctx.store.all('blueprints')).filter((d) => d.projectId === pid);
  const ownDoc = docs.find((d) => d.sourceBoardId && b.boardIds.includes(d.sourceBoardId));
  const ownBp = bps.find((d) => d.sourceBoardId && b.boardIds.includes(d.sourceBoardId));
  const mainBp = bps.find((d) => d.category === 'Containers');
  const ctxId = ownDoc?.id ?? nextCtx();
  const bpId = ownBp?.id ?? nextBp();
  const drafts: DraftTask[] = plan.tasks.filter((t) => !t.locked);
  const { plan: fpPlan, architecture, files } = planFromTasks(name, opts.brief.summary, drafts);

  const doc: ContextDoc = {
    id: ctxId,
    projectId: pid,
    section: b.isFeature ? 'Feature Context' : 'Product Overview',
    title: b.isFeature ? b.board.name : `${name} project brief`,
    updatedAt: new Date().toISOString(),
    updatedBy: opts.author,
    summary: opts.brief.summary,
    blocks: [
      ...opts.answers.map((a) => ({ heading: a.question, body: a.answer })),
      ...opts.brief.scope.map((s) => ({ heading: s.title, body: s.note })),
    ],
    suggestions: ownDoc?.suggestions ?? [],
    comments: ownDoc?.comments ?? [],
    sourceBoardId: b.board.id,
  };
  const bp: BlueprintDoc = {
    id: bpId,
    projectId: pid,
    category: b.isFeature ? 'Feature Blueprints' : 'Containers',
    title: b.isFeature ? `Feature blueprint: ${b.board.name}` : `${name} system architecture`,
    updatedAt: new Date().toISOString(),
    summary: b.isFeature
      ? `Planned additions for ${b.board.name}${mainBp && mainBp.id !== bpId ? `, built on ${mainBp.title}` : ''}.`
      : 'Generated from your collaborative canvas and mapped in Floorplan.',
    files: files.slice(0, 12),
    body: 'Combines a reactive web workspace, an API server and a database, with agent work dispatched per task.',
    mermaidDiagram: {
      nodes: [
        { id: 'ui', label: 'Web app', sub: 'src/features', x: 36, y: 110 },
        { id: 'srv', label: 'API server', sub: 'server/routes', x: 335, y: 110 },
        { id: 'db', label: 'Database', sub: 'server/db/store.ts', x: 634, y: 110 },
      ],
      edges: [
        { from: 'ui', to: 'srv', label: 'Live updates' },
        { from: 'srv', to: 'db', label: 'Persist state' },
      ],
    },
    suggestions: ownBp?.suggestions ?? [],
    sourceBoardId: b.board.id,
    ...(b.isFeature && mainBp && mainBp.id !== bpId ? { parentId: mainBp.id } : {}),
  };

  const normTitle = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
  const existingByTitle = new Map<string, TaskItem>();
  for (const t of b.tasks) existingByTitle.set(normTitle(t.title), t);
  const created: TaskItem[] = [];
  const keepIds = new Set<string>();
  const createdTitles = new Set<string>();
  plan.tasks.forEach((p, idx) => {
    if (p.locked) return;
    const titleKey = normTitle(p.title);
    const matchedByTitle = existingByTitle.get(titleKey);
    const prev = (p.existingId ? byId.get(p.existingId) : undefined) ?? (matchedByTitle && byId.has(matchedByTitle.id) ? matchedByTitle : undefined);
    if (prev && lockReason(prev)) return;
    // Skip creating a duplicate when a task with the same title already exists elsewhere on the board.
    if (!prev && matchedByTitle) return;
    if (!prev && createdTitles.has(titleKey)) return;
    const checklist = p.checklist.map((text, i) => ({ id: `ck-${Date.now().toString(36)}-${idx}-${i}`, text, done: false }));
    if (prev) {
      keepIds.add(prev.id);
      const same = prev.title === p.title && prev.description === p.description && prev.milestone === p.milestone && prev.checklist.map((c) => c.text).join('\n') === p.checklist.join('\n');
      if (same) return;
      const next: TaskItem = { ...prev, title: p.title, description: p.description, milestone: p.milestone, checklist, linkedContextId: ctxId, linkedBlueprintId: bpId };
      changes.push(upsert('tasks', { ...next, generatedHash: taskFingerprint(next) }));
      return;
    }
    createdTitles.add(titleKey);
    const t: TaskItem = {
      id: nextTask(),
      projectId: pid,
      title: p.title,
      milestone: p.milestone,
      status: 'Ready',
      assigneeId: opts.assigneeId as TaskItem['assigneeId'],
      dueDate: isoDate(7 + idx * 3),
      description: p.description,
      checklist,
      comments: [],
      linkedContextId: ctxId,
      linkedBlueprintId: bpId,
      sourceBoardId: b.board.id,
      startWeek: 1 + Math.floor(idx / 2),
      durationWeeks: 2,
    };
    created.push({ ...t, generatedHash: taskFingerprint(t) });
  });
  // Unstarted tasks this canvas made that the plan no longer has.
  for (const t of own) if (!keepIds.has(t.id) && !lockReason(t)) changes.push(del('tasks', t.id));

  const used = new Set(plan.tasks.map((t) => t.milestone));
  // Tasks made outside this canvas keep their milestone, so it must stay in the list or the board filter loses them.
  const otherMilestones = b.tasks.filter((t) => !own.includes(t) && t.milestone).map((t) => t.milestone);
  const milestones =
    b.mode === 'setup'
      ? [...new Set([...plan.milestones.filter((m) => used.has(m)), ...otherMilestones])]
      : [...b.project.milestones, ...plan.milestones.filter((m) => used.has(m) && !b.project.milestones.includes(m))];
  changes.push(
    upsert('projects', {
      ...b.project,
      ...(b.mode === 'setup' ? { name, summary: opts.brief.summary.slice(0, 280), isOnboarding: false } : {}),
      milestones,
    })
  );
  if (b.mode === 'setup') {
    // The first plan replaces only earlier drafts from this project's own canvases.
    for (const d of docs) if (d.sourceBoardId && b.boardIds.includes(d.sourceBoardId) && d.id !== ctxId) changes.push(del('contextDocs', d.id));
    for (const d of bps) if (d.sourceBoardId && b.boardIds.includes(d.sourceBoardId) && d.id !== bpId) changes.push(del('blueprints', d.id));
  }
  changes.push(upsert('contextDocs', doc), upsert('blueprints', bp));
  // Tasks list newest first, so add them in reverse to keep milestone order on the board.
  for (const t of [...created].reverse()) changes.push(upsert('tasks', t));

  const allNodes = await ctx.store.all('nodes');
  const stamp = new Date().toISOString();
  for (const id of b.boardIds) {
    const board = id === b.board.id ? b.board : ((await ctx.store.get('boards', id)) as CanvasBoard);
    if (!board) continue;
    changes.push(
      upsert('boards', {
        ...board,
        scope: b.mode === 'setup' ? 'initial' : 'feature',
        finalizedAt: stamp,
        finalizedHash: boardFingerprint(allNodes.filter((n) => n.boardId === id)),
      })
    );
  }

  return {
    changes,
    createdTaskIds: created.map((t) => t.id),
    impact,
    flagged,
    releaseTasks,
    floorplan: b.mode === 'setup' ? { slug: `${pid}-${slugify(name, 30)}`, plan: fpPlan, architecture } : undefined,
  };
}

/** What "Reset project plan" would delete: everything Finalize made, nothing people made by hand. */
export async function resetPreview(ctx: AppContext, projectId: string) {
  const pick = <T extends { projectId: string; sourceBoardId?: string }>(items: T[]) => items.filter((x) => x.projectId === projectId && x.sourceBoardId);
  return {
    tasks: pick(await ctx.store.all('tasks')),
    contextDocs: pick(await ctx.store.all('contextDocs')),
    blueprints: pick(await ctx.store.all('blueprints')),
  };
}

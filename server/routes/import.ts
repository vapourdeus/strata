import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AgentThread, BlueprintDoc, CanvasBoard, Change, ContextDoc, HumanChannel, InboxItem, Member, Project, TaskItem } from '../../src/types/strata';
import { background, commit, type AppContext } from '../context';
import { requireOwner } from '../access/routes';
import { reserveTaskIds } from '../taskIds';
import { upsert } from '../db/store';
import { compileRepo } from '../floorplan/compiler';
import { MIGRATION_PROMPT, parseBundle, type MigrationBundle } from '../import/bundle';
import { actorId, allMembers, inboxItem, ownerMemberId } from '../inbox';
import { parseRepo } from '../integrations/github';
import { linkMirror } from '../integrations/mirror';
import { isoDate, run, slugify, tidyCopy, uid } from '../util';

const MILESTONES = ['Milestone 1: Stabilize', 'Milestone 2: Next release', 'Milestone 3: Polish'];

function readmeSummary(repoPath: string): string {
  for (const name of ['README.md', 'readme.md', 'README', 'README.rst']) {
    const f = path.join(repoPath, name);
    if (!fs.existsSync(f)) continue;
    const text = fs.readFileSync(f, 'utf8');
    const para = text
      .split(/\r?\n\s*\r?\n/)
      .map((p) => p.trim())
      .find((p) => p && !p.startsWith('#') && !p.startsWith('[!') && !p.startsWith('<') && !p.startsWith('!['));
    if (para) return tidyCopy(para.replace(/\s+/g, ' ')).slice(0, 400);
  }
  return '';
}

/** Clone a GitHub repository (shallow) or accept an existing local folder. */
async function obtainRepo(ctx: AppContext, source: string, slug: string): Promise<{ repoPath: string; repoUrl?: string }> {
  const gh = /^https?:\/\//i.test(source) || /^git@/i.test(source) ? parseRepo(source) : null;
  if (gh) {
    const dest = path.join(ctx.config.dataDir, 'repos', slug);
    if (fs.existsSync(path.join(dest, '.git'))) return { repoPath: dest, repoUrl: `https://github.com/${gh.owner}/${gh.repo}` };
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const token = await ctx.auth.accessToken('github');
    // The token travels as a one-off header and is never written into the clone's git config.
    const args = token ? ['-c', `http.extraHeader=Authorization: Bearer ${token}`] : [];
    const res = await run('git', [...args, 'clone', '--depth', '50', `https://github.com/${gh.owner}/${gh.repo}.git`, dest], { timeoutMs: 10 * 60_000 });
    if (res.code !== 0) throw Object.assign(new Error(`Could not clone ${gh.owner}/${gh.repo}: ${res.stderr.trim().split('\n').pop()}`), { status: 400 });
    return { repoPath: dest, repoUrl: `https://github.com/${gh.owner}/${gh.repo}` };
  }
  const abs = path.resolve(source);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw Object.assign(new Error('Enter a GitHub URL or a local folder that exists on this machine'), { status: 400 });
  return { repoPath: abs };
}

/** Turn a migration bundle into Context, Tasks, an Agents thread, and actionable Inbox questions. */
export function bundleChanges(
  projectId: string,
  bundle: MigrationBundle,
  author: string,
  nextTask: () => string,
  assigneeId = 'owner',
  membersList: Member[] = [],
  runnerName = 'Migration import'
): Change[] {
  const changes: Change[] = [];
  const blocks = [
    ...bundle.decisions.map((d) => ({ heading: d.title, body: d.rationale ?? 'Confirmed ruling migrated from the previous chat.' })),
    ...(bundle.conventions.length ? [{ heading: 'Conventions', body: bundle.conventions.map((c) => `- ${c}`).join('\n') }] : []),
    ...(bundle.raw ? [{ heading: 'Migrated conversation bundle', body: bundle.raw }] : []),
  ];
  if (blocks.length || bundle.summary) {
    const doc: ContextDoc = {
      id: `CTX-MIG-${projectId}`.slice(0, 60),
      projectId,
      section: 'Product Overview',
      title: 'Migrated chat context',
      updatedAt: new Date().toISOString(),
      updatedBy: author,
      summary: bundle.summary ?? 'Rulings, conventions and open work migrated from an existing Claude or Codex session.',
      blocks,
      suggestions: [],
      comments: [],
    };
    changes.push(upsert('contextDocs', doc));
  }
  const tasks: TaskItem[] = bundle.activeTasks.map((t, i) => ({
    id: nextTask(),
    projectId,
    title: t.title.slice(0, 90),
    milestone: MILESTONES[0],
    status: /review/i.test(t.status ?? '') ? 'In review' : /block/i.test(t.status ?? '') || t.blocker ? 'Ready' : 'In progress',
    assigneeId,
    dueDate: isoDate(7 + i * 2),
    description: t.blocker ? `Blocked: ${t.blocker}` : 'Migrated from the previous chat session.',
    checklist: [],
    comments: [],
    branch: t.branch,
    blockedQuestion: t.blocker,
    startWeek: 1,
    durationWeeks: 2,
  }));
  for (const t of [...tasks].reverse()) changes.push(upsert('tasks', t));
  if (bundle.openQuestions.length || tasks.some((t) => t.branch)) {
    const threadId = uid('th');
    const resolveRecipient = (ownerHint?: string): string => {
      if (ownerHint && membersList.length) {
        const needle = ownerHint.toLowerCase().replace(/^@/, '').trim();
        const hit = membersList.find(
          (m) => m.name.toLowerCase().includes(needle) || m.handle.toLowerCase().replace(/^@/, '') === needle
        );
        if (hit) return hit.id;
      }
      return assigneeId;
    };
    const questionMsgs = bundle.openQuestions.map((q) => {
      const msgId = uid('m');
      const to = resolveRecipient(q.owner);
      return {
        msg: {
          id: msgId,
          role: 'agent' as const,
          senderName: runnerName,
          runnerId: 'claude-opus' as const,
          timestamp: new Date().toISOString(),
          text: `Migrated open question${q.owner ? ` (owner: ${q.owner})` : ''}:`,
          question: {
            id: uid('q'),
            prompt: q.question,
            options: [],
            to,
            free: true,
            targetContextId: `CTX-MIG-${projectId}`.slice(0, 60),
          },
        },
        inbox: inboxItem({
          projectId,
          recipientId: to,
          kind: 'question',
          title: q.question,
          body: 'Migrated open question from previous session',
          threadId,
          messageId: msgId,
        }) as InboxItem,
      };
    });
    const thread: AgentThread = {
      id: threadId,
      projectId,
      title: 'Migrated open questions',
      runnerId: 'claude-opus',
      status: bundle.openQuestions.length ? 'waiting-input' : 'active',
      updatedAt: new Date().toISOString(),
      messages: [
        {
          id: uid('m'),
          role: 'agent',
          senderName: runnerName,
          runnerId: 'claude-opus',
          timestamp: new Date().toISOString(),
          text: [
            'Imported from your previous session.',
            bundle.openQuestions.length ? `\nOpen questions:\n${bundle.openQuestions.map((q) => `- ${q.question}${q.owner ? ` (owner: ${q.owner})` : ''}`).join('\n')}` : '',
            tasks.some((t) => t.branch) ? `\nActive branches:\n${tasks.filter((t) => t.branch).map((t) => `- ${t.branch}: ${t.title} (${t.id})`).join('\n')}` : '',
          ].join('\n'),
        },
        ...questionMsgs.map((x) => x.msg),
      ],
    };
    changes.push(upsert('threads', thread));
    for (const qm of questionMsgs) changes.push(upsert('inbox', qm.inbox));
  }
  return changes;
}

export function importRoutes(ctx: AppContext) {
  const app = new Hono();

  app.get('/import/prompt', (c) => c.json({ prompt: MIGRATION_PROMPT }));

  /** Step 1 (codebase scan + Floorplan) and step 2 (chat context bundle) in one call. */
  app.post('/projects/import', async (c) => {
    const body = z
      .object({ source: z.string().min(1).max(500), name: z.string().max(80).optional(), driveUrl: z.string().max(500).optional(), bundle: z.string().max(200_000).optional(), author: z.string().max(60).default('Teammate') })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Enter a repository URL or folder path' }, 400);
    const bundle = parseBundle(body.data.bundle ?? '');
    const gh = parseRepo(body.data.source);
    if (!gh && !requireOwner(c)) {
      return c.json({ error: 'Only the workspace owner can import a local folder from the server' }, 403);
    }
    const baseName = body.data.name?.trim() || bundle.projectName || (gh ? gh.repo : path.basename(path.resolve(body.data.source))) || 'Imported project';
    const existing = new Set((await ctx.store.all('projects')).map((p) => p.id));
    let id = slugify(baseName, 40);
    for (let i = 2; existing.has(id); i++) id = `${slugify(baseName, 36)}-${i}`;

    let repo: { repoPath: string; repoUrl?: string };
    try {
      repo = await obtainRepo(ctx, body.data.source.trim(), id);
    } catch (e) {
      return c.json({ error: (e as Error).message }, ((e as { status?: number }).status ?? 500) as 400);
    }
    const summary = bundle.summary || readmeSummary(repo.repoPath) || `Imported from ${body.data.source.trim()}.`;
    const me = await actorId(ctx, c).catch(() => ownerMemberId(ctx));
    const membersList = await allMembers(ctx);
    const runner = await ctx.runners.runner('claude-opus');
    const runnerName = ctx.config.runnerMode === 'local' ? 'Migration import' : runner.name;
    const project: Project = {
      id,
      name: baseName.charAt(0).toUpperCase() + baseName.slice(1),
      summary,
      floorplanSlug: '',
      repoUrl: repo.repoUrl,
      repoPath: repo.repoPath,
      milestones: MILESTONES,
      isOnboarding: false,
      leadMemberId: me,
      cloudMirror: { provider: 'none', folderName: '', folderUrl: '', twoWayEnabled: false, lastSynced: 'Not linked' },
    };
    const board: CanvasBoard = { id: uid('brd'), projectId: id, name: 'Imported codebase', scope: 'initial' };
    const channel: HumanChannel = { id: uid('ch'), projectId: id, name: 'general', topic: `Team dev chat for ${project.name}`, updatedAt: new Date().toISOString(), messages: [] };
    const { ids: importedTaskIds, release: releaseImportTasks } = await reserveTaskIds(ctx, bundle.activeTasks.length);
    let taskCursor = 0;
    let out: Change[];
    try {
      const changes: Change[] = [
        upsert('projects', project),
        upsert('boards', board),
        upsert('channels', channel),
        ...bundleChanges(id, bundle, body.data.author, () => importedTaskIds[taskCursor++] ?? `T-${Date.now()}`, me, membersList, runnerName),
      ];
      out = await commit(ctx, changes, c.req.header('x-strata-client'));
    } finally {
      releaseImportTasks();
    }
    if (body.data.driveUrl?.trim()) await linkMirror(ctx, id, body.data.driveUrl.trim()).catch(() => undefined);

    background(ctx, 'Floorplan scan', async () => {
      const res = await compileRepo({ root: ctx.config.root, dataDir: ctx.config.dataDir, slug: id, repoPath: repo.repoPath, name: project.name, summary });
      const latest = (await ctx.store.get('projects', id)) as Project;
      const later: Change[] = [];
      const counts = new Map<string, number>();
      for (const f of res.files) {
        if (!f.includes('/')) continue;
        const d = f.split('/')[0];
        counts.set(d, (counts.get(d) ?? 0) + 1);
      }
      const CODE_DIRS = /^(src|app|server|api|web|client|packages|lib|scripts|services|components|pages)$/i;
      const top = [...counts.entries()]
        .sort((a, b) => (CODE_DIRS.test(b[0]) ? 1 : 0) - (CODE_DIRS.test(a[0]) ? 1 : 0) || b[1] - a[1])
        .map(([d]) => d)
        .slice(0, 12);
      const overview: ContextDoc = {
        id: `CTX-${id}-map`.slice(0, 60),
        projectId: id,
        section: 'Product Overview',
        title: `${project.name} codebase overview`,
        updatedAt: new Date().toISOString(),
        updatedBy: 'Floorplan',
        summary,
        blocks: [
          { heading: 'Repository', body: repo.repoUrl ?? repo.repoPath },
          { heading: 'Size', body: `${res.files.length} files across ${top.length} top-level folders.` },
          ...top.map((d) => ({ heading: d, body: `${res.files.filter((f) => f.startsWith(`${d}/`)).length} files` })),
        ],
        suggestions: [],
        comments: [],
      };
      const bp: BlueprintDoc = {
        id: `BP-${id}`.slice(0, 60),
        projectId: id,
        category: 'Containers',
        title: `${project.name} system map`,
        updatedAt: new Date().toISOString(),
        summary: res.ok ? 'Scanned with Floorplan from the imported repository.' : `Floorplan scan could not finish: ${res.error ?? 'unknown error'}`,
        files: res.files.slice(0, 12),
        body: `Top-level areas: ${top.join(', ') || 'root files only'}.`,
        mermaidDiagram: {
          nodes: top.slice(0, 3).map((d, i) => ({ id: slugify(d, 20), label: d, sub: `${d}/`, x: 36 + i * 299, y: 110 })),
          edges: top.length > 1 ? [{ from: slugify(top[0], 20), to: slugify(top[1], 20) }] : [],
        },
        suggestions: [],
      };
      later.push(upsert('contextDocs', overview), upsert('blueprints', bp));
      if (res.ok && res.url) later.push(upsert('projects', { ...latest, floorplanSlug: res.slug, floorplanUrl: res.url, floorplanNote: res.note }));
      else ctx.hub.notice(`Floorplan scan failed: ${res.error ?? 'unknown error'}`.slice(0, 200));
      await commit(ctx, later);
    });

    return c.json({ project, changes: out, parsed: { decisions: bundle.decisions.length, openQuestions: bundle.openQuestions.length, activeTasks: bundle.activeTasks.length, conventions: bundle.conventions.length } });
  });

  return app;
}

/* Astro: persistent workspace assistant that teaches how to use Strata and executes actions across the whole app. */
import { trackProjectRun } from '../agents/projectRuns';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AgentModelId, ChatAttachment } from '../../src/types/strata';
import type { AppContext } from '../context';
import { executeStrataActions, extractStrataActions } from '../actions';
import { resolveAttachments } from '../files/attachments';
import { actorId } from '../inbox';
import { projectContext } from '../projectContext';
import { tidyCopy } from '../util';

const activeAstroRuns = new Map<string, AbortController>();

const STRATA_GUIDE_KNOWLEDGE = `
You are **Astro**, Strata's persistent, non-invasive workspace assistant.
You have two jobs:
1. Teach the user clearly and concisely how to use anything in Strata.
2. Execute workspace actions for them right now using \`\`\`strata-action JSON blocks whenever they ask you to create/edit/move/link/arrange Canvas cards, generate inline visuals/PDFs, create or update Tasks, propose Context updates, or post in Humans channels.

How Strata works (use this to answer product questions accurately):
- **Canvas**: Collaborative spatial board with Cards, Wireframes, Visuals, and Files, plus a resizable Room chat on the right. Tag @ai, @claude, @codex, or @gemini to talk to an AI, drag and drop media, reply to specific messages, or click any edge line between two cards to delete the link.
- **Finalize design**: Turns your Canvas into Context docs, a Blueprint architecture map, and milestone Tasks in 3 steps (Clarify with custom answers, Review & chat to refine the brief, Plan milestones and tasks). Re-finalizing an already finalized canvas only accounts for net-new changes and protects started or edited tasks.
- **Tasks, Preview & Approve**: Every project is automatically a real git repository. Dispatch a task to Claude, Codex, or Gemini and the agent works in its own git worktree, installs dependencies, runs tests, and commits its work. When done, open the In review task to **View changes** (unified diff), click **Preview** (runs the app with live logs and a shareable link over Tailscale/team address), **Request changes**, or **Approve** (merges locally into the base branch, or merges the GitHub PR if GitHub is connected).
- **Blueprints**: Interactive Floorplan architecture map with a top-center Ask bar wired to the project agent, plus Mermaid and Documents views. After every approved merge into main, Strata automatically rescans the repository in the background so Floorplan stays up to date with the real codebase.
- **Agents**: Full-context project and task threads with pulsing running indicators in the sidebar and thread list, Stop buttons, two-way media (attach, drag/drop, or paste files, plus inline generated visuals with Save to Files), Dispatch as task, and per-user model and AI account selection.
- **Connect GitHub**: Open Settings -> Project -> Connect GitHub to create a private repo or link an existing one. Once connected, finished tasks auto-push and open one GitHub PR per task, and Strata syncs PR checks, approvals, and GitHub review comments every 60 seconds.
- **Settings -> AI accounts**: Connect multiple Claude (Anthropic OAuth code exchange), ChatGPT/Codex (device code sign-in), or Gemini accounts as Personal or Company shared, and switch which login you use from any model picker.
- **Team & Tailscale**: Open Settings -> Team and invites to pick Over Tailscale or a server address, then click Create & copy invite link to onboard teammates in one click.
- **Humans**: Topic-based team channels where teammates discuss, tag each other (routed to Inbox), tag AIs, and dispatch decisions straight into Tasks or Context.
- **Inbox & AI Delegate**: Collects @mentions, agent questions, and review requests. Configure optional AI Delegate rules in Settings -> Agents so your AI can auto-answer routine questions within your boundaries while escalating major decisions.
- **Files**: Local storage with optional two-way mirroring to Google Drive for desktop or OneDrive/SharePoint. AI-generated visuals in chat stay inline as drafts until you explicitly click Save to Files.

Style rules: Be concise, practical, friendly, and direct. Never tell users to run terminal commands when Strata has a button for it. Never use em dashes.
`.trim();

export function astroRoutes(ctx: AppContext) {
  const app = new Hono();

  app.post('/astro/chat', async (c) => {
    const body = z
      .object({
        runId: z.string().max(80).optional(),
        projectId: z.string(),
        boardId: z.string().optional(),
        activeModule: z.string().max(40).optional(),
        modelId: z.enum(['claude-opus', 'codex', 'gemini', 'fable']).default('claude-opus'),
        model: z.string().trim().max(120).optional(),
        accountId: z.string().max(80).optional(),
        message: z.string().trim().min(1).max(8000),
        attachments: z
          .array(
            z.object({
              id: z.string(),
              name: z.string(),
              mimeType: z.string(),
              sizeLabel: z.string(),
              url: z.string(),
            })
          )
          .max(10)
          .optional(),
        history: z
          .array(z.object({ role: z.enum(['user', 'astro']), text: z.string().max(4000) }))
          .max(20)
          .default([]),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Write a message for Astro' }, 400);

    const { projectId, boardId, activeModule, modelId, model, accountId, message, attachments: userAttachments, history } = body.data;
    const runId = body.data.runId || `astro-${Date.now().toString(36)}`;
    const me = await actorId(ctx, c).catch(() => undefined);
    const origin = c.req.header('x-strata-client');

    const controller = new AbortController();
    activeAstroRuns.set(runId, controller);
    const untrack = trackProjectRun(projectId, controller);

    try {
      const ctxPrompt = await projectContext(ctx.store, projectId, { maxChars: 32_000 });
      const transcript = history.map((h) => `${h.role === 'user' ? 'User' : 'Astro'}: ${h.text}`).join('\n');
      const resolvedAttachments = await resolveAttachments(ctx, projectId, userAttachments);
      const resolvedIds = new Set(resolvedAttachments.map((a) => a.id));
      const unresolved = (userAttachments ?? []).filter((a) => !resolvedIds.has(a.id));
      const attNote = unresolved.length
        ? `\nAttached files: ${unresolved.map((a) => `${a.name} (${a.mimeType}, ${a.sizeLabel})`).join(', ')}`
        : '';
      const res = await ctx.runners.run({
        runnerId: modelId as AgentModelId,
        model,
        accountId,
        mode: 'chat',
        memberId: me,
        signal: controller.signal,
        attachments: resolvedAttachments,
        system: `${STRATA_GUIDE_KNOWLEDGE}\n\n${ctxPrompt}`,
        prompt: `${activeModule ? `User is currently viewing the "${activeModule}" tab.\n` : ''}${transcript ? `Conversation with Astro so far:\n${transcript}\n\n` : ''}User: ${message}${attNote}\n\nAnswer clearly, and if the user asked you to create, edit, move, link, arrange, or generate anything in Strata, emit the matching \`\`\`strata-action JSON block(s) so Strata executes them immediately.`,
        fallback: () =>
          'I am Astro, your Strata assistant. Connect a Claude, ChatGPT, or Gemini account in Settings -> AI accounts (or Setup guide) to unlock live help and workspace actions.',
      });

      if (controller.signal.aborted) {
        return c.json({ reply: 'Stopped.', changes: [], attachments: [], stopped: true });
      }

      const { cleanText, actions } = extractStrataActions(res.text);
      let actionNotes: string[] = [];
      let changes: unknown[] = [];
      let attachments: ChatAttachment[] = [];

      if (actions.length) {
        const runner = await ctx.runners.runner(modelId as AgentModelId);
        const execRes = await executeStrataActions(ctx, actions, {
          projectId,
          boardId,
          modelId: modelId as AgentModelId,
          accountId,
          actorName: `Astro (${runner.name})`,
          actorId: me,
          origin,
        });
        actionNotes = execRes.summaries;
        changes = execRes.changes;
        attachments = execRes.attachments;
      }

      const clean = tidyCopy(cleanText).slice(0, 4000);
      const summaryLines = actionNotes.map((s) => `✓ ${s}`).join('\n');
      const reply = clean && summaryLines ? `${clean}\n\n${summaryLines}` : summaryLines || clean || 'Done.';
      return c.json({ reply, changes, attachments, actions: actionNotes });
    } finally {
      activeAstroRuns.delete(runId);
      untrack();
    }
  });

  app.post('/astro/cancel', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { runId?: string };
    if (body.runId) {
      activeAstroRuns.get(body.runId)?.abort();
      activeAstroRuns.delete(body.runId);
    } else {
      for (const ctrl of activeAstroRuns.values()) ctrl.abort();
      activeAstroRuns.clear();
    }
    return c.json({ ok: true });
  });

  return app;
}

/*
 * Universal Strata Workspace Action protocol.
 * Any AI running anywhere in Strata (Canvas prompt bar, Room chat, Card comments, Humans chat,
 * Agents threads) can emit fenced ```strata-action JSON blocks to perform real workspace actions
 * just like a human: create/regenerate/link/delete Canvas cards, save assets to Files,
 * create/update Tasks, propose Context updates, or post to Humans channels.
 */
import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentModelId,
  CanvasBoard,
  CanvasEdge,
  CanvasNode,
  CanvasNodeKind,
  Change,
  ChatAttachment,
  ContextDoc,
  DriveFileItem,
  GeneratedFileFormat,
  HumanChannel,
  Project,
  TaskItem,
  TaskStatus,
} from '../src/types/strata';
import { mimeFor } from './app';
import { assetDir, generateArtifact } from './canvas/generate';
import { commit, type AppContext } from './context';
import { reserveTaskIds } from './taskIds';
import { del, upsert } from './db/store';
import { kindFor, previewFor, writeStoredFile } from './files/storage';
import { allMembers, ownerMemberId } from './inbox';
import { mirrorAfterLocalChange } from './integrations/mirror';
import { recordRunEvent } from './agents/timeline';
import { isoDate, sizeLabel, slugify, tidyCopy, uid } from './util';

export const STRATA_ACTIONS_GUIDE = `
## Strata workspace actions
Your text reply is posted directly in Strata (never try to open Chrome or a browser to post or edit in Strata, and never mention plan mode).
Whenever the user asks you to actually create, edit, regenerate, move, arrange, link, delete, or save anything in Strata (cards, images/visuals, wireframes, PDFs/files, tasks, context docs, or team channels), ALWAYS include one or more fenced \`\`\`strata-action JSON blocks in your reply — do NOT just describe what you would do! Strata strips the blocks and executes them immediately.

Supported actions:
- Generate an image/visual, wireframe, or PDF/file INLINE inside the current chat (use this when the user asks to "make an image here", "show us a visual here", or "generate a PDF here" in Humans/Room/Agents chat — do NOT put it on Canvas unless they asked for a Canvas card!):
  \`\`\`strata-action
  {"action":"generate_media","kind":"visual|wireframe|file","title":"Short title","prompt":"Detailed artwork or document prompt","fileFormat":"pdf|md|txt|csv|html","filename":"Optional filename"}
  \`\`\`
- Create a Canvas card (and optionally link it to an existing card):
  \`\`\`strata-action
  {"action":"create_card","kind":"note|wireframe|visual|file","title":"Short title","prompt":"Detailed prompt for the card or artwork","fileFormat":"pdf|md|txt|csv|html","linkToTitle":"Optional existing card title"}
  \`\`\`
- Move a Canvas card to specific coordinates, connect two cards, or tidy/rearrange the entire Canvas into an orderly hierarchy tree or grid:
  \`\`\`strata-action
  {"action":"move_card","nodeId":"nd-or-gen-id","x":120,"y":280}
  \`\`\`
  \`\`\`strata-action
  {"action":"link_cards","from":"Parent card id or title","to":"Child card id or title"}
  \`\`\`
  \`\`\`strata-action
  {"action":"arrange_canvas","layout":"hierarchy|grid"}
  \`\`\`
- Update or regenerate an existing Canvas card (use regeneratePrompt to actually redraw a visual/wireframe/file in place!):
  \`\`\`strata-action
  {"action":"update_card","nodeId":"nd-or-gen-id","title":"Optional new title","note":"Optional new note","regeneratePrompt":"Detailed instructions to regenerate the card visual/wireframe/file","linkToTitle":"Optional existing card title"}
  \`\`\`
- Save a Canvas card (visual, wireframe, file, or note) into the project's Files tab:
  \`\`\`strata-action
  {"action":"save_card_to_files","nodeId":"nd-or-gen-id","filename":"Optional filename"}
  \`\`\`
- Delete a Canvas card:
  \`\`\`strata-action
  {"action":"delete_card","nodeId":"nd-or-gen-id"}
  \`\`\`
- Create a Task on the Tasks board:
  \`\`\`strata-action
  {"action":"create_task","title":"Task title","description":"Details","milestone":"Optional milestone","status":"Backlog|Ready|In progress","assignee":"Optional teammate name or @handle"}
  \`\`\`
- Update an existing Task (including ticking checklist items by item id or text):
  \`\`\`strata-action
  {"action":"update_task","taskId":"T-101","title":"Optional","description":"Optional","status":"Backlog|Ready|In progress|In review|Done","milestone":"Optional","assignee":"Optional teammate name or @handle","checkItems":["ck-id-or-text"],"uncheckItems":["optional"]}
  \`\`\`
- Propose a tracked Context update:
  \`\`\`strata-action
  {"action":"propose_context","docId":"Optional CTX id","title":"Optional doc title","afterText":"Updated spec text","reason":"Why"}
  \`\`\`
- Post a message to a Humans channel:
  \`\`\`strata-action
  {"action":"post_channel","channelName":"general","text":"Message text"}
  \`\`\`
`.trim();

export interface RawStrataAction {
  action: string;
  [key: string]: unknown;
}

const KNOWN_ACTIONS = new Set([
  'generate_media',
  'create_card',
  'update_card',
  'move_card',
  'link_cards',
  'arrange_canvas',
  'save_card_to_files',
  'delete_card',
  'create_task',
  'update_task',
  'propose_context',
  'post_channel',
]);

const ACTION_FENCE = /```(?:strata-action|json)?\s*([\s\S]*?)```/gi;

/** Hide in-progress or completed strata-action JSON blocks while streaming text to users. */
export function stripPendingActions(raw: string): string {
  // Strip completed action fences
  let out = raw.replace(ACTION_FENCE, (full, body: string) => {
    if (/"action"\s*:/.test(body)) return '';
    return full;
  });
  // Strip an unclosed trailing ```strata-action or ```json block that looks like an action
  const openIdx = out.lastIndexOf('```');
  if (openIdx >= 0) {
    const tail = out.slice(openIdx);
    if (/^```(?:strata-action|json)?\s*(?:\{|\[|"action"|$)/i.test(tail)) {
      out = out.slice(0, openIdx);
    }
  }
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

/** Extract all ```strata-action (or action JSON) blocks from an AI reply and return clean visible text + parsed actions. */
export function extractStrataActions(raw: string): { cleanText: string; actions: RawStrataAction[] } {
  const actions: RawStrataAction[] = [];
  const cleanText = raw
    .replace(ACTION_FENCE, (full, body: string) => {
      const trimmed = body.trim();
      if (!/"action"\s*:/.test(trimmed)) return full;
      try {
        const parsed = JSON.parse(trimmed);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        let matched = false;
        for (const item of list) {
          if (item && typeof item === 'object' && typeof item.action === 'string' && KNOWN_ACTIONS.has(item.action)) {
            actions.push(item as RawStrataAction);
            matched = true;
          }
        }
        return matched ? '' : full;
      } catch {
        return full;
      }
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { cleanText, actions };
}

const OPEN_SPOTS = [
  { x: 48, y: 376 },
  { x: 696, y: 72 },
  { x: 696, y: 386 },
  { x: 48, y: 80 },
  { x: 364, y: 72 },
];

function openSpot(existing: CanvasNode[]) {
  for (const pos of OPEN_SPOTS) {
    if (!existing.some((n) => Math.abs(n.x - pos.x) < 230 && Math.abs(n.y - pos.y) < 190)) return pos;
  }
  return { x: 48 + (existing.length % 3) * 320, y: 90 + Math.floor(existing.length / 3) * 260 };
}

function findNodeMatch(nodes: CanvasNode[], idOrTitle: unknown): CanvasNode | undefined {
  if (typeof idOrTitle !== 'string' || !idOrTitle.trim()) return undefined;
  const q = idOrTitle.trim().toLowerCase();
  return (
    nodes.find((n) => n.id.toLowerCase() === q) ??
    nodes.find((n) => n.title.toLowerCase() === q) ??
    nodes.find((n) => n.title.toLowerCase().includes(q) || q.includes(n.title.toLowerCase()))
  );
}

export interface ExecuteContext {
  projectId: string;
  boardId?: string;
  defaultNodeId?: string;
  modelId: AgentModelId;
  accountId?: string;
  actorName: string;
  actorId?: string;
  origin?: string;
}

export interface ExecutedSummary {
  summaries: string[];
  changes: Change[];
  attachments: ChatAttachment[];
}

/** Execute parsed ```strata-action blocks against the project's live store and broadcast changes. */
export async function executeStrataActions(
  ctx: AppContext,
  actions: RawStrataAction[],
  exec: ExecuteContext
): Promise<ExecutedSummary> {
  if (!actions.length) return { summaries: [], changes: [], attachments: [] };
  const project = (await ctx.store.get('projects', exec.projectId)) as Project | undefined;
  if (!project) return { summaries: [], changes: [], attachments: [] };

  const allBoards = (await ctx.store.all('boards')).filter((b) => b.projectId === exec.projectId);
  const board = (exec.boardId ? allBoards.find((b) => b.id === exec.boardId) : undefined) ?? allBoards[0];
  const roster = await allMembers(ctx);
  const fallbackOwner = exec.actorId ?? (await ownerMemberId(ctx));
  const resolveMember = (who: unknown): string => {
    if (typeof who !== 'string' || !who.trim()) return fallbackOwner;
    const q = who.trim().replace(/^@/, '').toLowerCase();
    const hit = roster.find(
      (m) => m.id.toLowerCase() === q || m.handle.replace(/^@/, '').toLowerCase() === q || m.name.toLowerCase().includes(q)
    );
    return hit?.id ?? fallbackOwner;
  };

  const summaries: string[] = [];
  const allChanges: Change[] = [];
  const attachments: ChatAttachment[] = [];

  for (const act of actions.slice(0, 8)) {
    try {
      if (act.action === 'generate_media') {
        const kinds: CanvasNodeKind[] = ['visual', 'wireframe', 'file'];
        const kind: CanvasNodeKind = kinds.includes(act.kind as CanvasNodeKind) ? (act.kind as CanvasNodeKind) : 'visual';
        const prompt = String(act.prompt || act.title || '').trim();
        if (!prompt) continue;
        const title = tidyCopy(String(act.title || prompt.slice(0, 48))).slice(0, 80);
        const formats: GeneratedFileFormat[] = ['pdf', 'txt', 'md', 'csv', 'html'];
        const format = kind === 'file' && formats.includes(act.fileFormat as GeneratedFileFormat) ? (act.fileFormat as GeneratedFileFormat) : kind === 'file' ? 'pdf' : undefined;
        const medId = uid('med');
        const art = await generateArtifact(
          ctx,
          { projectId: exec.projectId, nodeId: medId, prompt, kind, format, modelId: exec.modelId, accountId: exec.accountId },
          project.name
        );
        const ext = kind === 'visual' ? 'svg' : kind === 'wireframe' ? 'html' : format ?? 'pdf';
        const filename = (typeof act.filename === 'string' && act.filename.trim()) || art.fileMeta?.filename || `${slugify(title, 40)}.${ext}`;
        const mimeType = mimeFor(filename);
        let assetUrl = art.assetUrl;
        let byteSize = 0;
        if (assetUrl) {
          const src = path.join(assetDir(ctx.config.dataDir, exec.projectId), decodeURIComponent(assetUrl.split('/').pop() ?? ''));
          if (fs.existsSync(src)) byteSize = fs.statSync(src).size;
        } else {
          const dir = assetDir(ctx.config.dataDir, exec.projectId);
          fs.mkdirSync(dir, { recursive: true });
          const storedName = `${medId}-${slugify(title, 32)}.${ext}`;
          const data = Buffer.from(art.fileMeta?.excerpt || art.note || title, 'utf8');
          fs.writeFileSync(path.join(dir, storedName), data);
          byteSize = data.length;
          assetUrl = `/api/assets/${encodeURIComponent(exec.projectId)}/${encodeURIComponent(storedName)}`;
        }
        // Keep generated drafts inline in chat (ephemeral) and do NOT auto-clog Files unless user explicitly saves them!
        attachments.push({
          id: medId,
          name: filename,
          mimeType,
          sizeLabel: sizeLabel(byteSize || 1024),
          url: assetUrl,
          ephemeral: true,
        });
        summaries.push(`Generated ${filename} (inline draft)`);
      } else if (act.action === 'move_card') {
        const allNodes = (await ctx.store.all('nodes')).filter((n) => n.projectId === exec.projectId);
        const target = findNodeMatch(allNodes, act.nodeId ?? exec.defaultNodeId ?? act.title);
        if (!target) continue;
        const x = Number.isFinite(Number(act.x)) ? Math.round(Number(act.x)) : target.x;
        const y = Number.isFinite(Number(act.y)) ? Math.round(Number(act.y)) : target.y;
        allChanges.push(...(await commit(ctx, [upsert('nodes', { ...target, x, y })], exec.origin)));
        summaries.push(`Moved "${target.title}" to (${x}, ${y})`);
      } else if (act.action === 'link_cards' && board) {
        const boardNodes = (await ctx.store.all('nodes')).filter((n) => n.boardId === board.id);
        const from = findNodeMatch(boardNodes, act.from ?? act.fromId ?? act.fromTitle);
        const to = findNodeMatch(boardNodes, act.to ?? act.toId ?? act.toTitle);
        if (!from || !to || from.id === to.id) continue;
        const existingEdges = (await ctx.store.all('edges')).filter((e) => e.boardId === board.id);
        if (!existingEdges.some((e) => e.from === from.id && e.to === to.id)) {
          const edge: CanvasEdge = { id: uid('ed'), projectId: exec.projectId, boardId: board.id, from: from.id, to: to.id };
          allChanges.push(...(await commit(ctx, [upsert('edges', edge)], exec.origin)));
        }
        summaries.push(`Linked "${from.title}" → "${to.title}"`);
      } else if (act.action === 'arrange_canvas' && board) {
        const boardNodes = (await ctx.store.all('nodes')).filter((n) => n.boardId === board.id);
        const boardEdges = (await ctx.store.all('edges')).filter((e) => e.boardId === board.id);
        if (!boardNodes.length) continue;
        const layout = act.layout === 'grid' ? 'grid' : 'hierarchy';
        const out: Change[] = [];
        if (layout === 'grid') {
          const cols = Math.max(2, Math.min(4, Math.ceil(Math.sqrt(boardNodes.length))));
          boardNodes.forEach((n, idx) => {
            const x = 60 + (idx % cols) * 330;
            const y = 72 + Math.floor(idx / cols) * 280;
            out.push(upsert('nodes', { ...n, x, y }));
          });
        } else {
          // Top-down BFS hierarchy layout from root nodes (nodes with no incoming edge)
          const incoming = new Set(boardEdges.map((e) => e.to));
          const children = new Map<string, string[]>();
          for (const e of boardEdges) {
            children.set(e.from, [...(children.get(e.from) ?? []), e.to]);
          }
          const roots = boardNodes.filter((n) => !incoming.has(n.id));
          const queue: { id: string; depth: number }[] = (roots.length ? roots : [boardNodes[0]]).map((n) => ({ id: n.id, depth: 0 }));
          const depthOf = new Map<string, number>();
          while (queue.length) {
            const cur = queue.shift()!;
            if (depthOf.has(cur.id)) continue;
            depthOf.set(cur.id, cur.depth);
            for (const childId of children.get(cur.id) ?? []) {
              if (!depthOf.has(childId)) queue.push({ id: childId, depth: cur.depth + 1 });
            }
          }
          // Any disconnected nodes go cleanly on the last row
          const maxDepth = Math.max(0, ...depthOf.values());
          for (const n of boardNodes) {
            if (!depthOf.has(n.id)) depthOf.set(n.id, maxDepth + 1);
          }
          const rows = new Map<number, CanvasNode[]>();
          for (const n of boardNodes) {
            const d = depthOf.get(n.id) ?? 0;
            rows.set(d, [...(rows.get(d) ?? []), n]);
          }
          for (const [d, rowNodes] of rows.entries()) {
            const totalW = rowNodes.length * 330;
            const startX = Math.max(60, Math.round(520 - totalW / 2));
            rowNodes.forEach((n, i) => {
              out.push(upsert('nodes', { ...n, x: startX + i * 330, y: 72 + d * 300 }));
            });
          }
        }
        allChanges.push(...(await commit(ctx, out, exec.origin)));
        summaries.push(`Arranged ${boardNodes.length} cards into an orderly ${layout}`);
      } else if (act.action === 'create_card' && board) {
        const kinds: CanvasNodeKind[] = ['note', 'wireframe', 'visual', 'file'];
        const kind: CanvasNodeKind = kinds.includes(act.kind as CanvasNodeKind) ? (act.kind as CanvasNodeKind) : 'note';
        const prompt = String(act.prompt || act.note || act.title || '').trim();
        if (!prompt) continue;
        const title = tidyCopy(String(act.title || prompt.slice(0, 48))).slice(0, 80);
        const formats: GeneratedFileFormat[] = ['pdf', 'txt', 'md', 'csv', 'html'];
        const format = kind === 'file' && formats.includes(act.fileFormat as GeneratedFileFormat) ? (act.fileFormat as GeneratedFileFormat) : kind === 'file' ? 'pdf' : undefined;

        const boardNodes = (await ctx.store.all('nodes')).filter((n) => n.boardId === board.id);
        const nodeId = uid('gen');
        const art = await generateArtifact(
          ctx,
          { projectId: exec.projectId, nodeId, prompt, kind, format, modelId: exec.modelId, accountId: exec.accountId },
          project.name
        );
        const runner = await ctx.runners.runner(exec.modelId);
        const spot = openSpot(boardNodes);
        const node: CanvasNode = {
          id: nodeId,
          projectId: exec.projectId,
          boardId: board.id,
          title,
          note: kind === 'note' ? art.note : `Drafted by ${runner.name}: "${prompt.slice(0, 220)}"`,
          kind,
          authorId: 'agent',
          generatedByModel: exec.modelId,
          wireframeVariant: kind === 'wireframe' ? 'custom' : undefined,
          status: 'ready',
          assetUrl: art.assetUrl,
          fileMeta: art.fileMeta,
          x: spot.x,
          y: spot.y,
          votes: 1,
          milestone: project.milestones[0] ?? '',
          comments: [],
        };
        const out: Change[] = [upsert('nodes', node)];
        const linkTarget = findNodeMatch(boardNodes, act.linkToNodeId ?? act.linkToTitle) ?? boardNodes[boardNodes.length - 1];
        if (linkTarget) {
          const edge: CanvasEdge = { id: uid('ed'), projectId: exec.projectId, boardId: board.id, from: linkTarget.id, to: node.id };
          out.push(upsert('edges', edge));
        }
        allChanges.push(...(await commit(ctx, out, exec.origin)));
        summaries.push(`Created ${kind} card "${title}" on Canvas${linkTarget ? ` (linked to "${linkTarget.title}")` : ''}`);
      } else if (act.action === 'update_card') {
        const boardNodes = (await ctx.store.all('nodes')).filter((n) => n.projectId === exec.projectId);
        const target = findNodeMatch(boardNodes, act.nodeId ?? exec.defaultNodeId ?? act.title);
        if (!target) continue;
        let updated: CanvasNode = {
          ...target,
          ...(typeof act.title === 'string' && act.title.trim() ? { title: tidyCopy(act.title).slice(0, 80) } : {}),
          ...(typeof act.note === 'string' && act.note.trim() ? { note: tidyCopy(act.note).slice(0, 1600) } : {}),
        };
        const regenPrompt = typeof act.regeneratePrompt === 'string' ? act.regeneratePrompt.trim() : '';
        if (regenPrompt) {
          const runner = await ctx.runners.runner(exec.modelId);
          const art = await generateArtifact(
            ctx,
            {
              projectId: exec.projectId,
              nodeId: `${target.id}-${Date.now().toString(36)}`,
              prompt: regenPrompt,
              kind: target.kind,
              format: target.fileMeta?.format,
              modelId: exec.modelId,
              accountId: exec.accountId,
            },
            project.name
          );
          updated = {
            ...updated,
            status: 'ready',
            generatedByModel: exec.modelId,
            assetUrl: art.assetUrl ?? updated.assetUrl,
            fileMeta: art.fileMeta ?? updated.fileMeta,
            note: target.kind === 'note' ? art.note : `Updated by ${runner.name}: "${regenPrompt.slice(0, 220)}"`,
          };
        }
        const out: Change[] = [upsert('nodes', updated)];
        if (act.linkToNodeId || act.linkToTitle) {
          const other = findNodeMatch(boardNodes, act.linkToNodeId ?? act.linkToTitle);
          if (other && other.id !== target.id) {
            out.push(upsert('edges', { id: uid('ed'), projectId: exec.projectId, boardId: target.boardId, from: other.id, to: target.id }));
          }
        }
        allChanges.push(...(await commit(ctx, out, exec.origin)));
        summaries.push(regenPrompt ? `Regenerated ${target.kind} on "${updated.title}"` : `Updated card "${updated.title}"`);
      } else if (act.action === 'save_card_to_files') {
        const allNodes = (await ctx.store.all('nodes')).filter((n) => n.projectId === exec.projectId);
        const node = findNodeMatch(allNodes, act.nodeId ?? exec.defaultNodeId ?? act.title);
        if (!node) continue;
        let data: Buffer;
        let filename = typeof act.filename === 'string' && act.filename.trim() ? act.filename.trim() : '';
        if (node.assetUrl) {
          const dir = path.resolve(assetDir(ctx.config.dataDir, node.projectId));
          const rawAsset = path.basename(decodeURIComponent(node.assetUrl.split('/').pop() ?? ''));
          const src = rawAsset ? path.resolve(dir, rawAsset) : '';
          if (src && src.startsWith(dir + path.sep) && fs.existsSync(src)) {
            data = fs.readFileSync(src);
            if (!filename) filename = node.fileMeta?.filename || path.basename(src);
          } else {
            data = Buffer.from(node.fileMeta?.excerpt || `${node.title}\n\n${node.note}`, 'utf8');
            if (!filename) filename = node.fileMeta?.filename || `${slugify(node.title, 40)}.md`;
          }
        } else {
          data = Buffer.from(`# ${node.title}\n\n${node.note}\n`, 'utf8');
          if (!filename) filename = `${slugify(node.title, 40)}.md`;
        }
        const id = uid('fl');
        const storagePath = writeStoredFile(ctx.config.dataDir, node.projectId, id, filename, data);
        const mirrored = project.cloudMirror.provider !== 'none';
        const file: DriveFileItem = {
          id,
          projectId: node.projectId,
          parentId: null,
          name: filename,
          kind: kindFor(filename),
          sizeLabel: sizeLabel(data.length),
          updatedAt: 'Just now',
          updatedBy: exec.actorName,
          syncState: mirrored ? 'syncing' : 'local',
          previewText: previewFor(filename, data) ?? `${node.title}\n\n${node.note}`,
          size: data.length,
          mimeType: mimeFor(filename),
          storagePath,
          localModified: new Date().toISOString(),
        };
        const out: Change[] = [upsert('files', file)];
        if (node.fileMeta) out.push(upsert('nodes', { ...node, fileMeta: { ...node.fileMeta, savedToFiles: true } }));
        allChanges.push(...(await commit(ctx, out, exec.origin)));
        if (mirrored) mirrorAfterLocalChange(ctx, node.projectId);
        summaries.push(`Saved "${filename}" to Files`);
      } else if (act.action === 'delete_card') {
        const allNodes = (await ctx.store.all('nodes')).filter((n) => n.projectId === exec.projectId);
        const node = findNodeMatch(allNodes, act.nodeId ?? exec.defaultNodeId ?? act.title);
        if (!node) continue;
        const edges = (await ctx.store.all('edges')).filter((e) => e.from === node.id || e.to === node.id);
        allChanges.push(...(await commit(ctx, [del('nodes', node.id), ...edges.map((e) => del('edges', e.id))], exec.origin)));
        summaries.push(`Deleted card "${node.title}"`);
      } else if (act.action === 'create_task') {
        const title = tidyCopy(String(act.title ?? '')).slice(0, 120);
        if (!title) continue;
        const statuses: TaskStatus[] = ['Backlog', 'Ready', 'In progress', 'In review', 'Done'];
        const status: TaskStatus = statuses.includes(act.status as TaskStatus) ? (act.status as TaskStatus) : 'Ready';
        const { ids, release } = await reserveTaskIds(ctx, 1);
        try {
          const task: TaskItem = {
            id: ids[0],
            projectId: exec.projectId,
            title,
            milestone: (typeof act.milestone === 'string' && act.milestone.trim()) || project.milestones[0] || 'Backlog',
            status,
            assigneeId: resolveMember(act.assignee),
            dueDate: isoDate(7),
            description: tidyCopy(String(act.description ?? '')).slice(0, 2000),
            checklist: [],
            comments: [],
            startWeek: 1,
            durationWeeks: 2,
          };
          allChanges.push(...(await commit(ctx, [upsert('tasks', task)], exec.origin)));
          summaries.push(`Created task ${task.id}: "${task.title}"`);
        } finally {
          release();
        }
      } else if (act.action === 'update_task') {
        const allTasks = (await ctx.store.all('tasks')).filter((t) => t.projectId === exec.projectId);
        const q = String(act.taskId ?? act.title ?? '').trim().toLowerCase();
        const task = allTasks.find((t) => t.id.toLowerCase() === q) ?? allTasks.find((t) => t.title.toLowerCase().includes(q));
        if (!task) continue;
        const statuses: TaskStatus[] = ['Backlog', 'Ready', 'In progress', 'In review', 'Done'];
        const checkList = Array.isArray(act.checkItems) ? act.checkItems.map((x) => String(x).trim().toLowerCase()).filter(Boolean) : [];
        const uncheckList = Array.isArray(act.uncheckItems) ? act.uncheckItems.map((x) => String(x).trim().toLowerCase()).filter(Boolean) : [];
        let nextChecklist = task.checklist;
        if (checkList.length || uncheckList.length) {
          const matchesItem = (item: { id: string; text: string }, needles: string[]) => {
            const id = item.id.toLowerCase();
            const text = item.text.toLowerCase();
            return needles.some((n) => n === id || text === n || text.includes(n));
          };
          nextChecklist = task.checklist.map((item) => {
            if (checkList.length && matchesItem(item, checkList)) return { ...item, done: true };
            if (uncheckList.length && matchesItem(item, uncheckList)) return { ...item, done: false };
            return item;
          });
        }
        const updated: TaskItem = {
          ...task,
          ...(typeof act.title === 'string' && act.title.trim() ? { title: tidyCopy(act.title).slice(0, 120) } : {}),
          ...(typeof act.description === 'string' && act.description.trim() ? { description: tidyCopy(act.description).slice(0, 2000) } : {}),
          ...(statuses.includes(act.status as TaskStatus) ? { status: act.status as TaskStatus } : {}),
          ...(typeof act.milestone === 'string' && act.milestone.trim() ? { milestone: act.milestone.trim() } : {}),
          ...(typeof act.assignee === 'string' && act.assignee.trim() ? { assigneeId: resolveMember(act.assignee) } : {}),
          ...(nextChecklist !== task.checklist ? { checklist: nextChecklist } : {}),
        };
        allChanges.push(...(await commit(ctx, [upsert('tasks', updated)], exec.origin)));
        if (nextChecklist !== task.checklist) {
          const newlyDone = nextChecklist.filter((it, idx) => it.done && !task.checklist[idx]?.done).map((it) => it.text);
          const newlyUndone = nextChecklist.filter((it, idx) => !it.done && task.checklist[idx]?.done).map((it) => it.text);
          const parts: string[] = [];
          if (newlyDone.length) parts.push(`Checked: ${newlyDone.join(', ')}`);
          if (newlyUndone.length) parts.push(`Unchecked: ${newlyUndone.join(', ')}`);
          if (parts.length) {
            await recordRunEvent(ctx.store, updated.id, {
              kind: 'checklist',
              runnerId: exec.modelId,
              summary: parts.join(' · '),
            }).catch(() => undefined);
          }
        }
        summaries.push(`Updated task ${updated.id} (${updated.status})`);
      } else if (act.action === 'propose_context') {
        const afterText = String(act.afterText ?? act.text ?? '').trim();
        if (!afterText) continue;
        const docs = (await ctx.store.all('contextDocs')).filter((d) => d.projectId === exec.projectId);
        let doc = (typeof act.docId === 'string' ? docs.find((d) => d.id === act.docId) : undefined) ?? docs[0];
        if (!doc) {
          doc = {
            id: `CTX-${uid('doc').slice(0, 8)}`,
            projectId: exec.projectId,
            section: 'Product Overview',
            title: tidyCopy(String(act.title ?? `${project.name} Notes`)).slice(0, 80),
            updatedAt: 'Just now',
            updatedBy: exec.actorName,
            summary: afterText.slice(0, 200),
            blocks: [{ heading: 'Update', body: afterText }],
            suggestions: [],
            comments: [],
          };
        } else {
          doc = {
            ...doc,
            updatedAt: 'Just now',
            suggestions: [
              {
                id: uid('sug'),
                author: exec.actorName,
                createdAt: 'Just now',
                beforeText: '',
                afterText,
                reason: tidyCopy(String(act.reason ?? 'Proposed by AI')).slice(0, 160),
                status: 'pending',
              },
              ...doc.suggestions,
            ],
          };
        }
        allChanges.push(...(await commit(ctx, [upsert('contextDocs', doc)], exec.origin)));
        summaries.push(`Proposed Context update on "${doc.title}"`);
      } else if (act.action === 'post_channel') {
        const text = String(act.text ?? '').trim();
        if (!text) continue;
        const channels = (await ctx.store.all('channels')).filter((ch) => ch.projectId === exec.projectId);
        const q = String(act.channelName ?? 'general').replace(/^#/, '').toLowerCase();
        const ch = channels.find((c) => c.name.toLowerCase() === q) ?? channels[0];
        if (!ch) continue;
        const updated: HumanChannel = {
          ...ch,
          updatedAt: 'Just now',
          messages: [
            ...ch.messages,
            { id: uid('hm'), role: 'agent', senderName: exec.actorName, runnerId: exec.modelId, timestamp: 'Just now', text },
          ],
        };
        allChanges.push(...(await commit(ctx, [upsert('channels', updated)], exec.origin)));
        summaries.push(`Posted update in #${ch.name}`);
      }
    } catch {
      // Keep running remaining actions even if one fails
    }
  }

  return { summaries, changes: allChanges, attachments };
}

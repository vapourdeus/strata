import type { CanvasEdge, CanvasNode, CanvasNodeKind } from '../types/strata';

export interface CanvasTemplateContext {
  projectId: string;
  boardId: string;
  authorId: string;
  originX?: number;
  originY?: number;
}

export interface CanvasTemplate {
  id: string;
  name: string;
  description: string;
  build: (ctx: CanvasTemplateContext) => { nodes: CanvasNode[]; edges: CanvasEdge[] };
}

interface NodeBlueprint {
  key: string;
  kind: CanvasNodeKind;
  title: string;
  note: string;
  dx: number;
  dy: number;
  width?: number;
  height?: number;
  milestone?: string;
}

function buildTemplate(
  ctx: CanvasTemplateContext,
  prefix: string,
  blueprints: NodeBlueprint[],
  links: [string, string][]
): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  const ox = ctx.originX ?? 80;
  const oy = ctx.originY ?? 96;
  const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const ids = new Map<string, string>();

  const nodes: CanvasNode[] = blueprints.map((bp, i) => {
    const id = `tpl-${prefix}-${stamp}-${i}`;
    ids.set(bp.key, id);
    return {
      id,
      projectId: ctx.projectId,
      boardId: ctx.boardId,
      title: bp.title,
      note: bp.note,
      kind: bp.kind,
      authorId: ctx.authorId,
      x: ox + bp.dx,
      y: oy + bp.dy,
      ...(bp.width !== undefined ? { width: bp.width } : {}),
      ...(bp.height !== undefined ? { height: bp.height } : {}),
      votes: 1,
      milestone: bp.milestone ?? '',
      comments: [],
    };
  });

  const edges: CanvasEdge[] = links
    .map(([fromKey, toKey], i) => {
      const from = ids.get(fromKey);
      const to = ids.get(toKey);
      if (!from || !to) return null;
      return {
        id: `ed-${prefix}-${stamp}-${i}`,
        projectId: ctx.projectId,
        boardId: ctx.boardId,
        from,
        to,
      };
    })
    .filter((e): e is CanvasEdge => e !== null);

  return { nodes, edges };
}

export const CANVAS_TEMPLATES: CanvasTemplate[] = [
  {
    id: 'user-flow',
    name: 'User flow',
    description: 'Step-by-step journey from entry point to completion and edge cases.',
    build: (ctx) =>
      buildTemplate(
        ctx,
        'flow',
        [
          {
            key: 'frame',
            kind: 'frame',
            title: 'Core user journey',
            note: 'Primary happy path and fallback branch.',
            dx: -24,
            dy: -36,
            width: 960,
            height: 460,
          },
          {
            key: 'entry',
            kind: 'note',
            title: 'Entry point',
            note: 'Where the user arrives and what context they already have.',
            dx: 0,
            dy: 24,
            milestone: 'M1',
          },
          {
            key: 'action',
            kind: 'wireframe',
            title: 'Primary screen',
            note: 'Main interaction, required inputs, and immediate validation.',
            dx: 312,
            dy: 24,
            milestone: 'M1',
          },
          {
            key: 'confirm',
            kind: 'note',
            title: 'Success state',
            note: 'Confirmation feedback, persisted state, and next action.',
            dx: 652,
            dy: 24,
            milestone: 'M1',
          },
          {
            key: 'error',
            kind: 'note',
            title: 'Recovery path',
            note: 'How failed requests, empty states, or cancellations are handled.',
            dx: 312,
            dy: 248,
            milestone: 'M2',
          },
        ],
        [
          ['entry', 'action'],
          ['action', 'confirm'],
          ['action', 'error'],
        ]
      ),
  },
  {
    id: 'feature-spec',
    name: 'Feature spec',
    description: 'Problem statement, scope boundaries, acceptance checks, and open questions.',
    build: (ctx) =>
      buildTemplate(
        ctx,
        'spec',
        [
          {
            key: 'problem',
            kind: 'note',
            title: 'Problem and goal',
            note: 'What user pain this solves and how we know it worked.',
            dx: 0,
            dy: 0,
            milestone: 'M1',
          },
          {
            key: 'scope',
            kind: 'note',
            title: 'In scope',
            note: 'Core capabilities required for the first working release.',
            dx: 304,
            dy: 0,
            milestone: 'M1',
          },
          {
            key: 'non-goals',
            kind: 'note',
            title: 'Out of scope',
            note: 'Explicit non-goals to keep the first milestone focused.',
            dx: 608,
            dy: 0,
            milestone: 'M1',
          },
          {
            key: 'ux',
            kind: 'wireframe',
            title: 'Interface sketch',
            note: 'Key layout, controls, and states users interact with.',
            dx: 0,
            dy: 224,
            milestone: 'M1',
          },
          {
            key: 'checks',
            kind: 'note',
            title: 'Acceptance criteria',
            note: 'Concrete checks that verify behavior before shipping.',
            dx: 336,
            dy: 224,
            milestone: 'M2',
          },
          {
            key: 'questions',
            kind: 'note',
            title: 'Open questions',
            note: 'Decisions to resolve with teammates before implementation.',
            dx: 640,
            dy: 224,
            milestone: 'M2',
          },
        ],
        [
          ['problem', 'scope'],
          ['scope', 'ux'],
          ['scope', 'checks'],
        ]
      ),
  },
  {
    id: 'architecture-sketch',
    name: 'Architecture sketch',
    description: 'Client, API, storage, and background worker boundaries.',
    build: (ctx) =>
      buildTemplate(
        ctx,
        'arch',
        [
          {
            key: 'frame-app',
            kind: 'frame',
            title: 'Application layer',
            note: 'Browser client and API boundary.',
            dx: -24,
            dy: -36,
            width: 656,
            height: 280,
          },
          {
            key: 'client',
            kind: 'wireframe',
            title: 'Client UI',
            note: 'Interactive views, local state, and optimistic updates.',
            dx: 0,
            dy: 24,
            milestone: 'M1',
          },
          {
            key: 'api',
            kind: 'visual',
            title: 'API server',
            note: 'Request validation, auth guards, and domain routes.',
            dx: 328,
            dy: 24,
            milestone: 'M1',
          },
          {
            key: 'db',
            kind: 'note',
            title: 'Data store',
            note: 'Primary tables, indexes, and backup strategy.',
            dx: 680,
            dy: 24,
            milestone: 'M1',
          },
          {
            key: 'worker',
            kind: 'note',
            title: 'Background jobs',
            note: 'Async queues, webhooks, and scheduled sync tasks.',
            dx: 328,
            dy: 288,
            milestone: 'M2',
          },
        ],
        [
          ['client', 'api'],
          ['api', 'db'],
          ['api', 'worker'],
          ['worker', 'db'],
        ]
      ),
  },
  {
    id: 'retro',
    name: 'Retro',
    description: 'Three-column retrospective board for what worked, friction, and next actions.',
    build: (ctx) =>
      buildTemplate(
        ctx,
        'retro',
        [
          {
            key: 'frame-went-well',
            kind: 'frame',
            title: 'Went well',
            note: 'Wins and habits to keep.',
            dx: 0,
            dy: 0,
            width: 304,
            height: 360,
          },
          {
            key: 'frame-improve',
            kind: 'frame',
            title: 'Needs work',
            note: 'Slowdowns, bugs, or unclear handoffs.',
            dx: 328,
            dy: 0,
            width: 304,
            height: 360,
          },
          {
            key: 'frame-actions',
            kind: 'frame',
            title: 'Next actions',
            note: 'Concrete owners and changes for the next cycle.',
            dx: 656,
            dy: 0,
            width: 304,
            height: 360,
          },
          {
            key: 'well-1',
            kind: 'note',
            title: 'Fast review turnaround',
            note: 'Small PRs kept blockers short across the week.',
            dx: 24,
            dy: 64,
          },
          {
            key: 'imp-1',
            kind: 'note',
            title: 'Spec drift during build',
            note: 'Requirements changed mid-sprint without updating Context.',
            dx: 352,
            dy: 64,
          },
          {
            key: 'act-1',
            kind: 'note',
            title: 'Check drift before release',
            note: 'Run Blueprints drift check at milestone close.',
            dx: 680,
            dy: 64,
          },
        ],
        [['imp-1', 'act-1']]
      ),
  },
];

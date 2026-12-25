import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import type { BlueprintDoc, CanvasNode, Project } from '../src/types/strata';
import {
  alignNodes,
  computeAlignmentGuides,
  distributeNodes,
  nodesInMarquee,
  nodesInsideFrame,
} from '../src/lib/canvasGeometry';
import { diffLines } from '../src/lib/diff';
import { CANVAS_TEMPLATES } from '../src/data/canvasTemplates';
import { computeBlueprintDrift } from '../server/floorplan/drift';
import { upsert } from '../server/db/store';
import { makeApp } from './helpers';

function makeNode(overrides: Partial<CanvasNode> & { id: string }): CanvasNode {
  return {
    projectId: 'p1',
    boardId: 'b1',
    title: overrides.id,
    note: '',
    kind: 'note',
    authorId: 'u1',
    x: 0,
    y: 0,
    votes: 1,
    milestone: '',
    comments: [],
    ...overrides,
  };
}

describe('canvasGeometry', () => {
  it('selects nodes intersecting a marquee rect including reversed drags', () => {
    const a = makeNode({ id: 'a', x: 100, y: 100 });
    const b = makeNode({ id: 'b', x: 500, y: 100 });
    const c = makeNode({ id: 'c', x: 200, y: 240 });

    const hits = nodesInMarquee([a, b, c], { x: 80, y: 80, w: 300, h: 250 });
    expect(hits.map((n) => n.id)).toEqual(['a', 'c']);

    // Reversed drag (negative w and h)
    const revHits = nodesInMarquee([a, b, c], { x: 380, y: 330, w: -300, h: -250 });
    expect(revHits.map((n) => n.id)).toEqual(['a', 'c']);
  });

  it('computes alignment guides and snaps within threshold', () => {
    const moving = { x: 103, y: 205, w: 200, h: 100 };
    const others = [{ x: 100, y: 40, w: 200, h: 100 }, { x: 400, y: 202, w: 200, h: 100 }];

    const snap = computeAlignmentGuides(moving, others, 6);
    expect(snap.dx).toBe(-3);
    expect(snap.dy).toBe(-3);
    expect(snap.guides.some((g) => g.orientation === 'vertical' && g.pos === 100)).toBe(true);
    expect(snap.guides.some((g) => g.orientation === 'horizontal' && g.pos === 202)).toBe(true);

    // Outside threshold produces no snap
    const far = computeAlignmentGuides({ x: 120, y: 500, w: 200, h: 100 }, others, 6);
    expect(far.dx).toBe(0);
    expect(far.dy).toBe(0);
    expect(far.guides).toEqual([]);
  });

  it('aligns nodes along left and top edges', () => {
    const a = makeNode({ id: 'a', x: 120, y: 50 });
    const b = makeNode({ id: 'b', x: 40, y: 180 });
    const c = makeNode({ id: 'c', x: 260, y: 90 });

    const left = alignNodes([a, b, c], 'left');
    expect(left.map((p) => p.x)).toEqual([40, 40, 40]);

    const top = alignNodes([a, b, c], 'top');
    expect(top.map((p) => p.y)).toEqual([50, 50, 50]);
  });

  it('distributes 3+ nodes evenly along horizontal and vertical axes', () => {
    const fixedSize = () => ({ w: 100, h: 50 });
    const a = makeNode({ id: 'a', x: 0, y: 0 });
    const b = makeNode({ id: 'b', x: 120, y: 30 });
    const c = makeNode({ id: 'c', x: 400, y: 300 });

    const distH = distributeNodes([a, b, c], 'horizontal', fixedSize);
    expect(distH.map((p) => p.x)).toEqual([0, 200, 400]);

    const distV = distributeNodes([a, b, c], 'vertical', fixedSize);
    expect(distV.map((p) => p.y)).toEqual([0, 150, 300]);

    // Fewer than 3 nodes stay unchanged
    const two = distributeNodes([a, b], 'horizontal', fixedSize);
    expect(two).toEqual([
      { id: 'a', x: 0, y: 0 },
      { id: 'b', x: 120, y: 30 },
    ]);
  });

  it('detects cards whose centers lie inside a frame and ignores other frames', () => {
    const frame = makeNode({ id: 'f1', kind: 'frame', x: 100, y: 100, width: 500, height: 400 });
    const inside = makeNode({ id: 'n1', x: 150, y: 150 });
    const outside = makeNode({ id: 'n2', x: 700, y: 150 });
    const nestedFrame = makeNode({ id: 'f2', kind: 'frame', x: 120, y: 120, width: 200, height: 200 });

    const children = nodesInsideFrame([frame, inside, outside, nestedFrame], frame);
    expect(children.map((n) => n.id)).toEqual(['n1']);
  });
});

describe('diffLines', () => {
  it('computes identical, added, deleted, and replaced lines via LCS', () => {
    expect(diffLines('', '')).toEqual([]);
    expect(diffLines('a\nb', 'a\nb').every((l) => l.kind === 'same')).toBe(true);

    const diff = diffLines('line 1\nline 2\nline 3', 'line 1\nline 2 edited\nline 3\nline 4');
    expect(diff.map((d) => `${d.kind}:${d.text}`)).toEqual([
      'same:line 1',
      'del:line 2',
      'add:line 2 edited',
      'same:line 3',
      'add:line 4',
    ]);
  });
});

describe('canvasTemplates', () => {
  it('provides 4 valid built-in templates with unique IDs and valid edges', () => {
    expect(CANVAS_TEMPLATES.map((t) => t.name)).toEqual([
      'User flow',
      'Feature spec',
      'Architecture sketch',
      'Retro',
    ]);

    for (const tpl of CANVAS_TEMPLATES) {
      const { nodes, edges } = tpl.build({
        projectId: 'proj-1',
        boardId: 'board-1',
        authorId: 'user-1',
      });
      expect(nodes.length).toBeGreaterThanOrEqual(4);
      const ids = new Set(nodes.map((n) => n.id));
      expect(ids.size).toBe(nodes.length);
      for (const e of edges) {
        expect(ids.has(e.from)).toBe(true);
        expect(ids.has(e.to)).toBe(true);
      }
      for (const n of nodes) {
        expect(n.title).not.toMatch(/[—!]/);
        expect(n.note).not.toMatch(/[—!]/);
      }
    }
  });
});

describe('computeBlueprintDrift', () => {
  it('reports missing blueprint paths and unmapped top-level source directories', () => {
    const repoFiles = [
      'src/App.tsx',
      'src/lib/diff.ts',
      'server/app.ts',
      'workers/sync.ts',
      'workers/queue.ts',
      '.github/workflows/ci.yml',
      'package.json',
    ];
    const blueprintPaths = ['src/**', 'server/app.ts', 'server/legacy/old.ts'];

    const report = computeBlueprintDrift(blueprintPaths, repoFiles);
    expect(report.missingPaths).toEqual(['server/legacy/old.ts']);
    expect(report.unmappedDirs).toEqual([{ dir: 'workers', fileCount: 2 }]);
    expect(report.summary).toEqual({
      totalBlueprintPaths: 3,
      mappedCount: 2,
      missingCount: 1,
      unmappedDirCount: 1,
      totalRepoFiles: 7,
      inSync: false,
    });
  });

  it('reports inSync when all blueprint paths exist and source dirs are covered', () => {
    const repoFiles = ['src/index.ts', 'server/index.ts'];
    const report = computeBlueprintDrift(['src/**', 'server/**'], repoFiles);
    expect(report.missingPaths).toEqual([]);
    expect(report.unmappedDirs).toEqual([]);
    expect(report.summary.inSync).toBe(true);
  });
});

describe('Context versions & Blueprints drift API', () => {
  it('saves and lists Context doc version snapshots and enforces the 50-version cap', async () => {
    const t = await makeApp();
    const docs = await t.ctx.store.all('contextDocs');
    const docId = docs[0].id;

    const empty = await t.get(`/api/context/${encodeURIComponent(docId)}/versions`);
    expect(empty.status).toBe(200);
    expect(empty.data.versions).toEqual([]);

    const saved1 = await t.post(`/api/context/${encodeURIComponent(docId)}/versions`, {
      title: 'Spec v1',
      summary: 'First draft',
      blocks: [{ heading: 'Overview', body: 'Hello v1' }],
      author: 'Alex',
    });
    expect(saved1.status).toBe(201);
    expect(saved1.data.version.title).toBe('Spec v1');
    expect(saved1.data.versions).toHaveLength(1);

    const saved2 = await t.post(`/api/context/${encodeURIComponent(docId)}/versions`, {
      title: 'Spec v2',
      summary: 'Second draft',
      blocks: [{ heading: 'Overview', body: 'Hello v2' }],
      author: 'Sam',
    });
    expect(saved2.status).toBe(201);
    expect(saved2.data.versions).toHaveLength(2);
    expect(saved2.data.versions[0].title).toBe('Spec v2');
    expect(saved2.data.versions[1].title).toBe('Spec v1');

    // Enforce 50-version cap
    for (let i = 3; i <= 55; i++) {
      await t.post(`/api/context/${encodeURIComponent(docId)}/versions`, {
        title: `Spec v${i}`,
        summary: 'Draft',
        blocks: [{ heading: 'Overview', body: `Body ${i}` }],
      });
    }
    const listed = await t.get(`/api/context/${encodeURIComponent(docId)}/versions`);
    expect(listed.status).toBe(200);
    expect(listed.data.versions).toHaveLength(50);
    expect(listed.data.versions[0].title).toBe('Spec v55');
  });

  it('computes blueprint drift against a linked git repository', async () => {
    const t = await makeApp();
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-drift-repo-'));
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
    fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'jobs'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'src', 'app.ts'), 'export const ok = true;\n');
    fs.writeFileSync(path.join(repoDir, 'jobs', 'nightly.ts'), 'export const run = () => {};\n');

    const project: Project = {
      id: 'proj-drift',
      name: 'Drift Demo',
      summary: 'Test drift detection',
      floorplanSlug: 'drift-demo',
      repoPath: repoDir,
      milestones: ['M1'],
      isOnboarding: false,
      cloudMirror: {
        provider: 'none',
        folderName: '',
        folderUrl: '',
        twoWayEnabled: false,
        lastSynced: '',
      },
    };
    const bp: BlueprintDoc = {
      id: 'bp-drift-1',
      projectId: project.id,
      category: 'Components',
      title: 'Core App',
      updatedAt: new Date().toISOString(),
      summary: 'Main client code',
      files: ['src/app.ts', 'src/deleted.ts'],
      body: 'Covers src/app.ts',
      mermaidDiagram: { nodes: [], edges: [] },
      suggestions: [],
    };
    await t.ctx.store.apply([upsert('projects', project), upsert('blueprints', bp)]);

    const res = await t.get(`/api/projects/${project.id}/blueprints/drift`);
    expect(res.status).toBe(200);
    expect(res.data.hasRepo).toBe(true);
    expect(res.data.drift.missingPaths).toEqual(['src/deleted.ts']);
    expect(res.data.drift.unmappedDirs).toEqual([{ dir: 'jobs', fileCount: 1 }]);
    expect(res.data.drift.summary.inSync).toBe(false);

    // Project without a linked repo returns hasRepo: false
    const noRepoProject: Project = { ...project, id: 'proj-no-repo', repoPath: undefined };
    await t.ctx.store.apply([upsert('projects', noRepoProject)]);
    const noRepoRes = await t.get(`/api/projects/${noRepoProject.id}/blueprints/drift`);
    expect(noRepoRes.status).toBe(200);
    expect(noRepoRes.data.hasRepo).toBe(false);
    expect(noRepoRes.data.drift).toBeNull();
  });
});

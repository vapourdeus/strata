import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeApp } from './helpers';

const generate = (t: Awaited<ReturnType<typeof makeApp>>, body: Record<string, unknown>) =>
  t.post('/api/projects/new-project/canvas/generate', { boardId: 'brd-onb-main', modelId: 'claude-opus', authorName: 'Jaime', ...body });

describe('live canvas generation', () => {
  it('creates a generating card, then fills an HTML wireframe asset and replies in Room chat', async () => {
    const t = await makeApp();
    const res = await generate(t, { prompt: 'Wireframe the faction territory map', kind: 'wireframe' });
    expect(res.status).toBe(200);
    expect(res.data.node.status).toBe('generating');
    await t.settle();
    const snap = (await t.get('/api/workspace')).data;
    const node = snap.nodes.find((n: { id: string }) => n.id === res.data.node.id);
    expect(node.status).toBe('ready');
    expect(node.assetUrl).toMatch(/^\/api\/assets\/new-project\/.+\.html$/);
    const asset = await t.app.request(node.assetUrl);
    expect(asset.headers.get('content-security-policy')).toContain('sandbox');
    expect(await asset.text()).toContain('<html');
    const msgs = snap.roomMessages.filter((m: { boardId: string }) => m.boardId === 'brd-onb-main');
    expect(msgs.at(-1)).toMatchObject({ senderType: 'agent', createdNodeId: node.id });
    expect(msgs.at(-2)).toMatchObject({ senderType: 'human', text: 'Wireframe the faction territory map' });
    expect(snap.edges.some((e: { to: string }) => e.to === node.id)).toBe(true);
  });

  it('generates a real PDF, SVG visual, CSV and Markdown files', async () => {
    const t = await makeApp();
    const pdf = await generate(t, { prompt: 'PDF game design spec', kind: 'file', fileFormat: 'pdf' });
    const svg = await generate(t, { prompt: 'Sketch system sync diagram', kind: 'visual' });
    const csv = await generate(t, { prompt: 'Item price table', kind: 'file', fileFormat: 'csv' });
    const md = await generate(t, { prompt: 'Lore notes', kind: 'file', fileFormat: 'md' });
    await t.settle();
    const nodes = (await t.get('/api/workspace')).data.nodes;
    const find = (id: string) => nodes.find((n: { id: string }) => n.id === id);
    const pdfNode = find(pdf.data.node.id);
    expect(pdfNode.fileMeta).toMatchObject({ format: 'pdf', filename: 'pdf-game-design-spec.pdf' });
    const bytes = Buffer.from(await (await t.app.request(pdfNode.assetUrl)).arrayBuffer());
    expect(bytes.subarray(0, 8).toString()).toBe('%PDF-1.4');
    expect(bytes.toString('latin1')).toContain('%%EOF');
    expect(await (await t.app.request(find(svg.data.node.id).assetUrl)).text()).toMatch(/^<svg/);
    expect(await (await t.app.request(find(csv.data.node.id).assetUrl)).text()).toMatch(/^item,owner,status,notes/);
    expect(await (await t.app.request(find(md.data.node.id).assetUrl)).text()).toMatch(/^# Lore notes/);
  });

  it('room chat with an AI ask replies in chat and never places a card', async () => {
    const t = await makeApp();
    const before = (await t.get('/api/workspace')).data;
    const res = await t.post('/api/projects/new-project/canvas/room', {
      boardId: 'brd-onb-main',
      text: '@ai draft onboarding checklist',
      senderName: 'Nuha',
      askModel: 'gemini',
      generateKind: 'note',
    });
    expect(res.status).toBe(200);
    await t.settle();
    const snap = (await t.get('/api/workspace')).data;
    expect(snap.roomMessages.length).toBe(before.roomMessages.length + 2);
    expect(snap.nodes.length).toBe(before.nodes.length);
    expect(snap.roomMessages.at(-1)).toMatchObject({ senderType: 'agent' });
    expect(snap.roomMessages.at(-1).status).toBeUndefined();
  });

  it('saves a generated file into Files with its bytes on disk', async () => {
    const t = await makeApp();
    const res = await generate(t, { prompt: 'Spec sheet', kind: 'file', fileFormat: 'txt' });
    await t.settle();
    const saved = await t.post(`/api/canvas/nodes/${res.data.node.id}/save-to-files`);
    expect(saved.status).toBe(200);
    const file = saved.data.file;
    expect(file).toMatchObject({ name: 'spec-sheet.txt', kind: 'txt', syncState: 'local' });
    const abs = path.join(t.dir, 'files', 'new-project', 'store', file.storagePath);
    expect(fs.readFileSync(abs, 'utf8')).toContain('Spec sheet');
    const node = (await t.get('/api/workspace')).data.nodes.find((n: { id: string }) => n.id === res.data.node.id);
    expect(node.fileMeta.savedToFiles).toBe(true);
  });

  it('creates feature canvases and rejects bad input', async () => {
    const t = await makeApp();
    const b = await t.post('/api/projects/teenyverse/boards', { name: 'Guild halls' });
    expect(b.data.board).toMatchObject({ scope: 'feature', projectId: 'teenyverse' });
    expect((await generate(t, { prompt: '', kind: 'note' })).status).toBe(400);
    expect((await t.post('/api/projects/teenyverse/canvas/generate', { boardId: 'brd-onb-main', prompt: 'x', kind: 'note' })).status).toBe(404);
  });
});

describe('3-step frontier model finalize', () => {
  it('greenfield: clarify, brief, forge context, blueprint, milestone tasks and a compiled Floorplan', async () => {
    const t = await makeApp();
    const q = await t.post('/api/projects/new-project/finalize/clarify', { boardId: 'brd-onb-main', modelId: 'claude-opus' });
    expect(q.data.isFeatureExpansion).toBe(false);
    expect(q.data.questions.length).toBeGreaterThanOrEqual(2);
    const answers = q.data.questions.map((x: { question: string; options: string[] }) => ({ question: x.question, answer: x.options[0] }));
    const br = await t.post('/api/projects/new-project/finalize/brief', { boardId: 'brd-onb-main', projectName: 'OpenWorlds Studio', answers });
    expect(br.data.brief.title).toBe('OpenWorlds Studio');
    expect(br.data.brief.summary).toContain('OpenWorlds Studio');
    expect(br.data.brief.summary).not.toMatch(/—|!/);
    const pl = await t.post('/api/projects/new-project/finalize/plan', { boardId: 'brd-onb-main', brief: br.data.brief });
    expect(pl.data.plan.mode).toBe('setup');
    const fg = await t.post('/api/projects/new-project/finalize/forge', {
      boardId: 'brd-onb-main',
      projectName: 'OpenWorlds Studio',
      answers,
      brief: br.data.brief,
      plan: pl.data.plan,
      author: 'Jaime',
      assigneeId: 'jaime',
    });
    expect(fg.status).toBe(200);
    expect(fg.data.createdTaskIds.length).toBe(pl.data.plan.tasks.length);
    await t.settle();
    const snap = (await t.get('/api/workspace')).data;
    const project = snap.projects.find((p: { id: string }) => p.id === 'new-project');
    expect(project).toMatchObject({ name: 'OpenWorlds Studio', isOnboarding: false });
    expect(project.floorplanUrl).toMatch(/^\/floorplans\/new-project-openworlds-studio\/index\.html$/);
    const html = await t.app.request(project.floorplanUrl);
    expect(html.status).toBe(200);
    expect((await html.text()).length).toBeGreaterThan(10_000);
    const tasks = snap.tasks.filter((x: { projectId: string }) => x.projectId === 'new-project');
    expect(tasks.map((x: { id: string }) => x.id)).toEqual(fg.data.createdTaskIds);
    expect(tasks.every((x: { milestone: string; dueDate: string; checklist: unknown[] }) => project.milestones.includes(x.milestone) && x.dueDate && x.checklist.length)).toBe(true);
    expect(snap.contextDocs.filter((d: { projectId: string }) => d.projectId === 'new-project')).toHaveLength(1);
    expect(snap.blueprints.filter((d: { projectId: string }) => d.projectId === 'new-project')).toHaveLength(1);
  });

  it('greenfield finalize keeps the milestone of a task made on the board beforehand', async () => {
    const t = await makeApp();
    const made = await t.post('/api/tasks', { projectId: 'new-project', title: 'Early board task', milestone: 'Milestone 1', assigneeId: 'jaime' });
    expect(made.status).toBe(200);
    const q = await t.post('/api/projects/new-project/finalize/clarify', { boardId: 'brd-onb-main' });
    const answers = q.data.questions.map((x: { question: string; options: string[] }) => ({ question: x.question, answer: x.options[0] }));
    const br = await t.post('/api/projects/new-project/finalize/brief', { boardId: 'brd-onb-main', projectName: 'Early', answers });
    const pl = await t.post('/api/projects/new-project/finalize/plan', { boardId: 'brd-onb-main', brief: br.data.brief });
    const fg = await t.post('/api/projects/new-project/finalize/forge', { boardId: 'brd-onb-main', projectName: 'Early', answers, brief: br.data.brief, plan: pl.data.plan });
    expect(fg.status).toBe(200);
    await t.settle();
    const project = (await t.get('/api/workspace')).data.projects.find((p: { id: string }) => p.id === 'new-project');
    expect(project.milestones).toContain('Milestone 1');
  });

  it('feature expansion appends Feature Context and tasks without overwriting shipped work', async () => {
    const t = await makeApp();
    const before = (await t.get('/api/workspace')).data;
    const tvTasks = before.tasks.filter((x: { projectId: string }) => x.projectId === 'teenyverse');
    const tvDocs = before.contextDocs.filter((x: { projectId: string }) => x.projectId === 'teenyverse');
    const q = await t.post('/api/projects/teenyverse/finalize/clarify', { boardId: 'brd-tv-weather' });
    expect(q.data.isFeatureExpansion).toBe(true);
    const answers = q.data.questions.map((x: { question: string; options: string[] }) => ({ question: x.question, answer: x.options[0] }));
    const br = await t.post('/api/projects/teenyverse/finalize/brief', { boardId: 'brd-tv-weather', answers });
    expect(br.data.brief.title).toContain('Teenyverse');
    const pl = await t.post('/api/projects/teenyverse/finalize/plan', { boardId: 'brd-tv-weather', brief: br.data.brief });
    expect(pl.data.plan.mode).toBe('add');
    const fg = await t.post('/api/projects/teenyverse/finalize/forge', { boardId: 'brd-tv-weather', answers, brief: br.data.brief, plan: pl.data.plan });
    expect(fg.status).toBe(200);
    await t.settle();
    const after = (await t.get('/api/workspace')).data;
    const newTasks = after.tasks.filter((x: { projectId: string }) => x.projectId === 'teenyverse');
    expect(newTasks.length).toBe(tvTasks.length + fg.data.createdTaskIds.length);
    for (const old of tvTasks) expect(newTasks.find((x: { id: string }) => x.id === old.id)).toEqual(old);
    const docs = after.contextDocs.filter((x: { projectId: string }) => x.projectId === 'teenyverse');
    expect(docs.length).toBe(tvDocs.length + 1);
    expect(docs.at(-1).section).toBe('Feature Context');
    const project = after.projects.find((p: { id: string }) => p.id === 'teenyverse');
    expect(project.name).toBe('Teenyverse');
    expect(project.floorplanUrl).toBeUndefined();
  });
});

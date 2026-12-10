import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeApp } from './helpers';
import { abortProjectRuns, trackProjectRun } from '../server/agents/projectRuns';
import { removeProjectDirs } from '../server/routes/projects';
import type { Project } from '../src/types/strata';

type T = Awaited<ReturnType<typeof makeApp>>;

const remove = async (t: T, id: string, body: unknown = { confirm: true }) => {
  const res = await t.app.request(`/api/projects/${id}`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
};

const owned = (ws: Record<string, unknown>, id: string) =>
  Object.entries(ws).flatMap(([name, list]) =>
    Array.isArray(list) ? list.filter((x: { projectId?: string }) => x?.projectId === id).map(() => name) : []
  );

describe('delete a project', () => {
  it('removes the project, its rows and its folders, and leaves other projects alone', async () => {
    const t = await makeApp();
    const keep = (await t.post('/api/projects', { name: 'Keep' })).data.project.id as string;
    const created = await t.post('/api/projects', { name: 'Scratch' });
    const id = created.data.project.id as string;
    const repo = path.join(t.dir, 'repos', id);
    expect(fs.existsSync(repo)).toBe(true);
    const filesDir = path.join(t.dir, 'files', id, 'store');
    fs.mkdirSync(filesDir, { recursive: true });
    fs.writeFileSync(path.join(filesDir, 'a.txt'), 'x');

    const preview = await t.get(`/api/projects/${id}/delete`);
    expect(preview.status).toBe(200);
    expect(preview.data).toMatchObject({ boards: 1, threads: 1, tasks: 0, lastProject: false });

    expect((await remove(t, id, {})).status).toBe(400);
    const res = await remove(t, id);
    expect(res.status).toBe(200);
    expect(res.data.removed.entities).toBeGreaterThanOrEqual(3);

    const ws = (await t.get('/api/workspace')).data;
    expect(ws.projects.some((p: { id: string }) => p.id === id)).toBe(false);
    expect(owned(ws, id)).toEqual([]);
    expect(ws.projects.some((p: { id: string }) => p.id === keep)).toBe(true);
    expect(owned(ws, keep).length).toBeGreaterThan(0);
    expect(fs.existsSync(repo)).toBe(false);
    expect(fs.existsSync(path.join(t.dir, 'files', id))).toBe(false);
    expect(fs.existsSync(path.join(t.dir, 'repos', keep))).toBe(true);

    expect((await remove(t, id)).status).toBe(404);
  });

  it('refuses a bare row delete that would leave the project data behind', async () => {
    const t = await makeApp();
    const id = (await t.post('/api/projects', { name: 'Scratch' })).data.project.id as string;
    expect((await t.del(`/api/collections/projects/${id}`)).status).toBe(400);
  });

  it('stops runs still going for the project', () => {
    const a = new AbortController();
    const b = new AbortController();
    const other = new AbortController();
    trackProjectRun('prj-a', a);
    const untrackB = trackProjectRun('prj-a', b);
    trackProjectRun('prj-b', other);
    untrackB();
    expect(abortProjectRuns('prj-a')).toBe(1);
    expect(a.signal.aborted).toBe(true);
    expect(b.signal.aborted).toBe(false);
    expect(other.signal.aborted).toBe(false);
    abortProjectRuns('prj-b');
  });

  it('never removes a repo the user linked from outside the data dir', () => {
    const dataDir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'strata-del-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-user-repo-'));
    const shared = path.join(dataDir, 'repos', 'shared');
    fs.mkdirSync(shared, { recursive: true });
    const base = { name: 'x', summary: '', floorplanSlug: '', milestones: [], isOnboarding: true } as unknown as Project;
    removeProjectDirs(dataDir, { ...base, id: 'p1', repoPath: outside }, []);
    expect(fs.existsSync(outside)).toBe(true);
    removeProjectDirs(dataDir, { ...base, id: 'p2', repoPath: shared }, [{ ...base, id: 'p3', repoPath: shared }]);
    expect(fs.existsSync(shared)).toBe(true);
    removeProjectDirs(dataDir, { ...base, id: 'p2', repoPath: shared }, []);
    expect(fs.existsSync(shared)).toBe(false);
    fs.rmSync(outside, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
});

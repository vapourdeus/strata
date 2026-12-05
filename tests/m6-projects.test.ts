import { describe, expect, it } from 'vitest';
import { makeApp } from './helpers';

describe('projects', () => {
  it('starts with no premade projects', async () => {
    const t = await makeApp({ sample: false });
    expect((await t.get('/api/workspace')).data.projects).toEqual([]);
  });

  it('creates a blank project with a canvas and a thread', async () => {
    const t = await makeApp({ sample: false });
    const res = await t.post('/api/projects', { name: 'Garden planner' });
    expect(res.data.project).toMatchObject({ name: 'Garden planner', isOnboarding: true });
    const snap = (await t.get('/api/workspace')).data;
    expect(snap.boards.filter((b: { projectId: string }) => b.projectId === res.data.project.id)).toHaveLength(1);
    expect((await t.post('/api/projects', {})).data.project.name).toBe('Untitled project');
  });
});

import { describe, expect, it } from 'vitest';
import type { InboxItem, Project, TaskItem } from '../src/types/strata';
import { queryAudit } from '../server/audit';
import { commit } from '../server/context';
import { upsert } from '../server/db/store';
import { GitHubClient } from '../server/integrations/github';
import { buildDigestEmail, runDigestTick } from '../server/notify/digest';
import { makeApp } from './helpers';

type T = Awaited<ReturnType<typeof makeApp>>;

async function req(t: T, method: string, url: string, opts: { host?: string; cookie?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { host: opts.host ?? 'localhost:5173' };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await t.app.request(url, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const cookie = res.headers.get('set-cookie')?.split(';')[0];
  return { status: res.status, data: (await res.json().catch(() => ({}))) as any, cookie }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

const OWNER = { name: 'Ana Owner', email: 'ana@example.com', password: 'correct horse' };
const LAN = '192.168.1.20:8790';

async function teamSetup(opts: Parameters<typeof makeApp>[0] = {}) {
  const t = await makeApp(opts);
  const claim = await req(t, 'POST', '/api/access/claim', { body: OWNER });
  expect(claim.status).toBe(200);
  const ownerCookie = claim.cookie!;
  const ownerUser = claim.data.user;
  expect((await req(t, 'POST', '/api/access/mode', { cookie: ownerCookie, body: { mode: 'team' } })).status).toBe(200);
  await t.ctx.store.setSetting('publicUrl', `http://${LAN}`);
  await t.ctx.store.setSetting('reach', 'server');
  return { t, ownerCookie, ownerUser };
}

async function inviteAndJoin(
  t: T,
  ownerCookie: string,
  role: 'member' | 'viewer' | 'guest',
  person: { name: string; email: string; password: string }
) {
  const inv = await req(t, 'POST', '/api/access/invites', { host: LAN, cookie: ownerCookie, body: { role } });
  expect(inv.status).toBe(200);
  const join = await req(t, 'POST', '/api/access/join', {
    host: LAN,
    body: { token: inv.data.token, ...person },
  });
  expect(join.status).toBe(200);
  expect(join.data.user.role).toBe(role);
  return { cookie: join.cookie!, user: join.data.user };
}

describe('m22: roles, permissions, audit log, inbox digests, and GitHub issues sync', () => {
  it('enforces viewer read 200 and write 403 while allowing own inbox prefs and read-state', async () => {
    const { t, ownerCookie } = await teamSetup();
    const viewer = await inviteAndJoin(t, ownerCookie, 'viewer', {
      name: 'Vera Viewer',
      email: 'vera@example.com',
      password: 'viewer password',
    });

    // Read endpoints succeed
    const ws = await req(t, 'GET', '/api/workspace', { host: LAN, cookie: viewer.cookie });
    expect(ws.status).toBe(200);
    expect(ws.data.projects.length).toBeGreaterThan(0);

    // Non-GET write endpoints are blocked with 403
    const projectId = ws.data.projects[0].id as string;
    const createTask = await req(t, 'POST', '/api/tasks', {
      host: LAN,
      cookie: viewer.cookie,
      body: { projectId, title: 'Blocked task', assigneeId: viewer.user.memberId },
    });
    expect(createTask.status).toBe(403);

    const delTask = await req(t, 'DELETE', '/api/collections/tasks/nonexistent', {
      host: LAN,
      cookie: viewer.cookie,
    });
    expect(delTask.status).toBe(403);

    // Own inbox prefs update is allowed
    const prefRes = await req(t, 'PUT', '/api/inbox/prefs', {
      host: LAN,
      cookie: viewer.cookie,
      body: { emailDigest: 'daily', digestHourUtc: 14 },
    });
    expect(prefRes.status).toBe(200);
    expect(prefRes.data.prefs.emailDigest).toBe('daily');
    expect(prefRes.data.prefs.digestHourUtc).toBe(14);

    // Own inbox item read-state update is allowed, someone else's is blocked
    const ownItem: InboxItem = {
      id: 'ib-viewer-1',
      projectId,
      recipientId: viewer.user.memberId,
      kind: 'note',
      title: 'Hello viewer',
      createdAt: Date.now(),
    };
    await commit(t.ctx, [upsert('inbox', ownItem)]);
    const markRead = await req(t, 'PUT', `/api/collections/inbox/${ownItem.id}`, {
      host: LAN,
      cookie: viewer.cookie,
      body: { ...ownItem, readAt: Date.now() },
    });
    expect(markRead.status).toBe(200);

    const otherRead = await req(t, 'PUT', '/api/collections/inbox/ib-other', {
      host: LAN,
      cookie: viewer.cookie,
      body: { id: 'ib-other', projectId, recipientId: 'someone-else', kind: 'note', title: 'Other', createdAt: Date.now(), readAt: Date.now() },
    });
    expect(otherRead.status).toBe(403);

    // Audit endpoint is owner-only
    const auditDenied = await req(t, 'GET', '/api/audit', { host: LAN, cookie: viewer.cookie });
    expect(auditDenied.status).toBe(403);
  });

  it('filters GET /api/workspace and Hub.broadcast for guest users by project.access', async () => {
    const { t, ownerCookie } = await teamSetup();
    const guest = await inviteAndJoin(t, ownerCookie, 'guest', {
      name: 'Gabe Guest',
      email: 'gabe@example.com',
      password: 'guest password',
    });

    const projects = await t.ctx.store.all('projects');
    const p1 = projects[0]!;
    const p2: Project = {
      id: 'proj-secret',
      name: 'Secret Project',
      summary: 'Restricted',
      floorplanSlug: 'secret',
      milestones: ['M1'],
      isOnboarding: false,
      cloudMirror: { provider: 'none', folderName: '', folderUrl: '', twoWayEnabled: false, lastSynced: '' },
    };

    // Grant guest access to p1 only
    await commit(t.ctx, [
      upsert('projects', { ...p1, access: [{ memberId: guest.user.memberId, role: 'viewer' }] }),
      upsert('projects', p2),
      upsert('tasks', {
        id: 't-secret-1',
        projectId: p2.id,
        title: 'Secret task',
        milestone: 'M1',
        status: 'Ready',
        assigneeId: 'owner',
        description: 'Hidden from guest',
        checklist: [],
        comments: [],
        startWeek: 1,
        durationWeeks: 1,
      }),
    ]);

    const guestWs = await req(t, 'GET', '/api/workspace', { host: LAN, cookie: guest.cookie });
    expect(guestWs.status).toBe(200);
    expect(guestWs.data.projects.map((p: Project) => p.id)).toEqual([p1.id]);
    expect(guestWs.data.tasks.some((task: TaskItem) => task.projectId === p2.id)).toBe(false);

    // Hub.broadcast filters changes sent to guest sockets
    const guestSent: string[] = [];
    const ownerSent: string[] = [];
    t.ctx.hub.join(
      { readyState: 1, send: (d) => guestSent.push(d) },
      'c-guest',
      undefined,
      undefined,
      guest.user.id,
      'guest',
      guest.user.memberId
    );
    t.ctx.hub.join(
      { readyState: 1, send: (d) => ownerSent.push(d) },
      'c-owner',
      undefined,
      undefined,
      'owner-id',
      'owner',
      'owner-member'
    );

    guestSent.length = 0;
    ownerSent.length = 0;

    await commit(t.ctx, [
      upsert('tasks', {
        id: 't-secret-2',
        projectId: p2.id,
        title: 'Another secret task',
        milestone: 'M1',
        status: 'Ready',
        assigneeId: 'owner',
        description: '',
        checklist: [],
        comments: [],
        startWeek: 1,
        durationWeeks: 1,
      }),
    ]);

    expect(ownerSent.length).toBe(1);
    expect(guestSent.length).toBe(0);

    await commit(t.ctx, [
      upsert('tasks', {
        id: 't-visible-1',
        projectId: p1.id,
        title: 'Visible task',
        milestone: '',
        status: 'Ready',
        assigneeId: 'owner',
        description: '',
        checklist: [],
        comments: [],
        startWeek: 1,
        durationWeeks: 1,
      }),
    ]);
    expect(guestSent.length).toBe(1);
    expect(JSON.parse(guestSent[0]).changes[0].item.id).toBe('t-visible-1');
  });

  it('writes audit rows on commit and auth events and serves them via owner-only GET /api/audit', async () => {
    const { t, ownerCookie } = await teamSetup();

    // Login produces an auth.login audit row
    const login = await req(t, 'POST', '/api/access/login', {
      host: LAN,
      body: { email: OWNER.email, password: OWNER.password },
    });
    expect(login.status).toBe(200);

    // Commit produces an entity.upsert audit row
    const projectId = (await t.ctx.store.all('projects'))[0]!.id;
    const created = await req(t, 'POST', '/api/tasks', {
      host: LAN,
      cookie: ownerCookie,
      body: { projectId, title: 'Audited task', assigneeId: 'owner' },
    });
    expect(created.status).toBe(200);

    const res = await req(t, 'GET', '/api/audit?limit=50', { host: LAN, cookie: ownerCookie });
    expect(res.status).toBe(200);
    const actions = res.data.items.map((r: { action: string }) => r.action);
    expect(actions).toContain('auth.login');
    expect(actions).toContain('auth.mode.changed');
    expect(actions).toContain('entity.upsert');

    // Never stores passwords in audit log
    const rawJson = JSON.stringify(res.data.items);
    expect(rawJson).not.toContain(OWNER.password);

    // Filter by projectId works
    const byProject = await queryAudit(t.ctx.store, { projectId });
    expect(byProject.some((r) => r.collection === 'tasks' && r.entityId === created.data.task.id)).toBe(true);
  });

  it('formats digest emails cleanly and batches unread inbox items via runDigestTick', async () => {
    const sent: Record<string, unknown>[] = [];
    const { t, ownerCookie, ownerUser } = await teamSetup({
      mailTransport: () => ({
        verify: async () => true,
        sendMail: async (m) => {
          sent.push(m);
        },
      }),
    });

    const sampleItems: InboxItem[] = [
      {
        id: 'ib-d-1',
        projectId: 'p1',
        recipientId: ownerUser.memberId,
        kind: 'mention',
        title: 'Sam mentioned you on T-1',
        body: 'Check the schema update.',
        createdAt: 1_700_000_000_000,
      },
      {
        id: 'ib-d-2',
        projectId: 'p1',
        recipientId: ownerUser.memberId,
        kind: 'review',
        title: 'Task T-2 is ready for review',
        createdAt: 1_700_000_060_000,
      },
    ];

    const formatted = buildDigestEmail('Ana Owner', sampleItems);
    expect(formatted.subject).toContain('2 unread items');
    expect(formatted.text).toContain('Sam mentioned you on T-1');
    expect(formatted.text).toContain('Task T-2 is ready for review');
    // Strict copy rules: zero em dashes, zero exclamation marks
    expect(formatted.subject).not.toMatch(/[\u2014!]/);
    expect(formatted.text).not.toMatch(/[\u2014!]/);
    expect(formatted.html).not.toMatch(/[\u2014!]/);

    // Skips silently when SMTP is not configured
    await commit(t.ctx, sampleItems.map((i) => upsert('inbox', i)));
    await t.ctx.store.setSetting(`inboxPrefs:${ownerUser.memberId}`, {
      askBeforeResume: 'team',
      autoAnswer: { enabled: false, rules: '' },
      emailDigest: 'immediate',
    });
    const skipped = await runDigestTick(t.ctx, 1_700_000_120_000);
    expect(skipped.skipped).toBe(true);
    expect(sent.length).toBe(0);

    // Configure SMTP and run tick: sends batched email once
    await t.ctx.mail.save({ preset: 'custom', host: 'smtp.example.com', port: 587, secure: false, user: '', from: 'strata@example.com' });
    const first = await runDigestTick(t.ctx, 1_700_000_120_000);
    expect(first.skipped).toBe(false);
    expect(first.sent).toBe(1);
    expect(sent.length).toBe(1);
    expect(sent[0].to).toBe(OWNER.email);
    expect(String(sent[0].text)).toContain('Sam mentioned you on T-1');
    expect(String(sent[0].text)).toContain('Task T-2 is ready for review');

    // Second tick at same time does not re-send already-digested items
    const second = await runDigestTick(t.ctx, 1_700_000_180_000);
    expect(second.sent).toBe(0);
    expect(sent.length).toBe(1);

    // Owner test-send route works
    const testSend = await req(t, 'POST', '/api/inbox/digest/test', { host: LAN, cookie: ownerCookie, body: {} });
    expect(testSend.status).toBe(200);
    expect(testSend.data.ok).toBe(true);
    expect(sent.length).toBe(2);
  });

  it('syncs GitHub issues two-way with a mocked GitHub fetch', async () => {
    const githubCalls: { method: string; url: string; body?: unknown }[] = [];
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      githubCalls.push({ method, url, body });

      if (method === 'GET' && url.includes('/repos/acme/strata/issues')) {
        return new Response(
          JSON.stringify([
            {
              number: 101,
              title: 'New bug from GitHub',
              body: 'Steps to reproduce',
              state: 'open',
              html_url: 'https://github.com/acme/strata/issues/101',
              labels: [{ name: 'sync' }],
            },
            {
              number: 102,
              title: 'Pull request should be ignored',
              body: '',
              state: 'open',
              html_url: 'https://github.com/acme/strata/pull/102',
              pull_request: { url: 'https://api.github.com/repos/acme/strata/pulls/102' },
            },
            {
              number: 103,
              title: 'Issue closed remotely',
              body: '',
              state: 'closed',
              html_url: 'https://github.com/acme/strata/issues/103',
            },
            {
              number: 104,
              title: 'Task completed locally',
              body: '',
              state: 'open',
              html_url: 'https://github.com/acme/strata/issues/104',
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (method === 'PATCH' && url.endsWith('/repos/acme/strata/issues/104')) {
        return new Response(
          JSON.stringify({
            number: 104,
            title: 'Task completed locally',
            body: '',
            state: 'closed',
            html_url: 'https://github.com/acme/strata/issues/104',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (method === 'POST' && url.endsWith('/repos/acme/strata/issues')) {
        return new Response(
          JSON.stringify({
            number: 105,
            title: body.title,
            body: body.body ?? '',
            state: 'open',
            html_url: 'https://github.com/acme/strata/issues/105',
          }),
          { status: 201, headers: { 'content-type': 'application/json' } }
        );
      }

      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const { t, ownerCookie } = await teamSetup();
    t.ctx.githubClient = (token) => new GitHubClient(token || 'mock-token', mockFetch);

    const project: Project = {
      id: 'proj-gh',
      name: 'GitHub Sync Test',
      summary: 'Testing two-way issues sync',
      floorplanSlug: 'gh-sync',
      repoUrl: 'https://github.com/acme/strata',
      milestones: ['M1'],
      isOnboarding: false,
      issueSync: { enabled: true, label: 'sync' },
      cloudMirror: { provider: 'none', folderName: '', folderUrl: '', twoWayEnabled: false, lastSynced: '' },
    };

    const existingRemoteClosed: TaskItem = {
      id: 'T-GH-1',
      projectId: project.id,
      title: 'Issue closed remotely',
      milestone: 'M1',
      status: 'In progress',
      assigneeId: 'owner',
      description: '',
      checklist: [],
      comments: [],
      githubIssue: { number: 103, url: 'https://github.com/acme/strata/issues/103', state: 'open' },
      startWeek: 1,
      durationWeeks: 1,
    };

    const existingLocalDone: TaskItem = {
      id: 'T-GH-2',
      projectId: project.id,
      title: 'Task completed locally',
      milestone: 'M1',
      status: 'Done',
      assigneeId: 'owner',
      description: '',
      checklist: [],
      comments: [],
      githubIssue: { number: 104, url: 'https://github.com/acme/strata/issues/104', state: 'open' },
      startWeek: 1,
      durationWeeks: 1,
    };

    const newLocalTask: TaskItem = {
      id: 'T-GH-3',
      projectId: project.id,
      title: 'Local task to push',
      milestone: 'M1',
      status: 'Ready',
      assigneeId: 'owner',
      description: 'Push me to GitHub',
      checklist: [],
      comments: [],
      startWeek: 1,
      durationWeeks: 1,
    };

    await commit(t.ctx, [
      upsert('projects', project),
      upsert('tasks', existingRemoteClosed),
      upsert('tasks', existingLocalDone),
      upsert('tasks', newLocalTask),
    ]);

    const res = await req(t, 'POST', `/api/projects/${project.id}/issues/sync`, {
      host: LAN,
      cookie: ownerCookie,
    });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({
      ok: true,
      imported: 1,
      completedTasks: 1,
      closedIssues: 1,
      pushed: 1,
    });

    const tasks = (await t.ctx.store.all('tasks')).filter((x) => x.projectId === project.id);
    // Open issue #101 imported, PR #102 ignored
    expect(tasks.some((x) => x.githubIssue?.number === 101 && x.title === 'New bug from GitHub')).toBe(true);
    expect(tasks.some((x) => x.githubIssue?.number === 102)).toBe(false);
    // Issue #103 closed remotely -> task marked Done
    expect(tasks.find((x) => x.id === 'T-GH-1')?.status).toBe('Done');
    // Task T-GH-2 Done locally -> PATCH closed issue #104
    expect(githubCalls.some((c) => c.method === 'PATCH' && c.url.endsWith('/issues/104') && (c.body as { state?: string })?.state === 'closed')).toBe(true);
    // Local task T-GH-3 pushed -> assigned githubIssue #105
    expect(tasks.find((x) => x.id === 'T-GH-3')?.githubIssue?.number).toBe(105);
    // Project lastSyncedAt updated
    const updatedProject = (await t.ctx.store.get('projects', project.id)) as Project;
    expect(updatedProject.issueSync?.lastSyncedAt).toBeTruthy();
  });
});

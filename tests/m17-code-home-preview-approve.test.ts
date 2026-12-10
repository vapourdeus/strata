import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { makeApp } from './helpers';
import type { GitHubClient, PullSummary } from '../server/integrations/github';
import { upsert } from '../server/db/store';
import { commit } from '../server/context';

type TestApp = Awaited<ReturnType<typeof makeApp>>;

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanup.length) {
    try {
      await cleanup.pop()!();
    } catch {
      /* best effort */
    }
  }
});

async function freshApp(env?: Record<string, string>): Promise<TestApp> {
  const t = await makeApp(env ? { config: { env } } : {});
  cleanup.push(async () => {
    await t.settle().catch(() => undefined);
    await t.ctx.previews?.stopAll();
  });
  return t;
}

describe('Spec: where code lives, Preview and Approve', () => {
  it('gives a blank project a real repo; approving T-1 makes T-2 see T-1 files, and env files stay uncommitted', async () => {
    const t = await freshApp();
    const created = await t.post('/api/projects', { name: 'Gameday' });
    expect(created.status).toBe(200);
    const project = created.data.project;
    expect(project.repoPath).toBeTruthy();
    expect(project.repoManaged).toBe(true);
    expect(fs.existsSync(path.join(project.repoPath, '.git'))).toBe(true);

    // Save a project .env file
    const envSave = await t.put(`/api/projects/${project.id}/env-files`, { name: '.env', content: 'SECRET_KEY=super-secret\n' });
    expect(envSave.status).toBe(200);

    // Create two tasks on the project
    const t1 = {
      id: 'T-501',
      projectId: project.id,
      title: 'Build TV lobby',
      milestone: 'M1',
      status: 'Ready' as const,
      assigneeId: 'anan',
      description: 'Create lobby.txt',
      checklist: [],
      comments: [],
      startWeek: 1,
      durationWeeks: 1,
    };
    const t2 = {
      ...t1,
      id: 'T-502',
      title: 'Build kart mode',
      description: 'Read lobby.txt and build kart.txt',
    };
    await commit(t.ctx, [upsert('tasks', t1), upsert('tasks', t2)]);

    // Mock runner for T-501: writes lobby.txt inside worktree and checks .env exists!
    let sawEnvInWorktree = false;
    t.ctx.runners.run = (async (req: { cwd?: string }) => {
      if (req.cwd) {
        sawEnvInWorktree = fs.existsSync(path.join(req.cwd, '.env'));
        fs.writeFileSync(path.join(req.cwd, 'lobby.txt'), 'TV lobby v1\n', 'utf8');
      }
      return { text: 'Implemented lobby.txt.\nStart command: node server.js', backend: 'claude-cli' };
    }) as never;

    const d1 = await t.post(`/api/tasks/${t1.id}/dispatch`, { runnerId: 'codex' });
    expect(d1.status).toBe(200);
    await t.settle();
    expect(sawEnvInWorktree).toBe(true);

    // Agent Start command: should be saved to project.previewCommand
    const wsMid = (await t.get('/api/workspace')).data;
    const projMid = wsMid.projects.find((p: { id: string }) => p.id === project.id);
    expect(projMid.previewCommand).toBe('node server.js');

    // View changes diff returns lobby.txt and MUST NOT contain .env
    const diff = await t.get(`/api/tasks/${t1.id}/diff`);
    expect(diff.status).toBe(200);
    expect(diff.data.files.some((f: { path: string }) => f.path === 'lobby.txt')).toBe(true);
    expect(diff.data.files.some((f: { path: string }) => f.path === '.env')).toBe(false);
    expect(diff.data.diff).toContain('TV lobby v1');

    // Approve T-501 -> merges into project's main repo
    const ap1 = await t.post(`/api/tasks/${t1.id}/review`, { action: 'approve', author: { name: 'Anan', memberId: 'anan' } });
    expect(ap1.status).toBe(200);
    expect(fs.existsSync(path.join(project.repoPath, 'lobby.txt'))).toBe(true);
    expect(fs.existsSync(path.join(project.repoPath, '.env'))).toBe(false);

    // Dispatch T-502 -> its worktree MUST already contain T-501's lobby.txt!
    let t2SawT1File = false;
    t.ctx.runners.run = (async (req: { cwd?: string }) => {
      if (req.cwd) {
        t2SawT1File = fs.existsSync(path.join(req.cwd, 'lobby.txt'));
        fs.writeFileSync(path.join(req.cwd, 'kart.txt'), 'Sabah kart racer\n', 'utf8');
      }
      return { text: 'Built kart.txt on top of lobby.txt.', backend: 'codex-cli' };
    }) as never;

    const d2 = await t.post(`/api/tasks/${t2.id}/dispatch`, { runnerId: 'codex' });
    expect(d2.status).toBe(200);
    await t.settle();
    expect(t2SawT1File).toBe(true);

    // Follow-up message inside an existing task thread MUST stay in task mode inside that task's worktree!
    let followUpMode = '';
    let followUpCwd = '';
    t.ctx.runners.run = (async (req: { mode?: string; cwd?: string }) => {
      followUpMode = req.mode ?? '';
      followUpCwd = req.cwd ?? '';
      return { text: 'Updated kart.txt in worktree.', backend: 'codex-cli' };
    }) as never;
    const fup = await t.post(`/api/threads/${d2.data.threadId}/messages`, {
      text: 'Add sound effects to kart mode',
      author: { name: 'Nana', memberId: 'anan' },
    });
    expect(fup.status).toBe(200);
    await t.settle();
    expect(followUpMode).toBe('task');
    expect(followUpCwd).toContain(t2.id.toLowerCase());
  });

  it('aborts cleanly on local merge conflict, leaves base untouched, and resumes the agent', async () => {
    const t = await freshApp();
    const created = await t.post('/api/projects', { name: 'ConflictTest' });
    const project = created.data.project;

    fs.writeFileSync(path.join(project.repoPath, 'shared.txt'), 'line 1\n', 'utf8');
    execSync('git add -A && git -c user.name=Test -c user.email=t@t commit -q -m "add shared"', { cwd: project.repoPath });

    const task = {
      id: 'T-601',
      projectId: project.id,
      title: 'Edit shared file',
      milestone: 'M1',
      status: 'Ready' as const,
      assigneeId: 'anan',
      description: 'Modify shared.txt',
      checklist: [],
      comments: [],
      startWeek: 1,
      durationWeeks: 1,
    };
    await commit(t.ctx, [upsert('tasks', task)]);

    let resumePrompt = '';
    let runCount = 0;
    t.ctx.runners.run = (async (req: { cwd?: string; prompt: string }) => {
      runCount++;
      if (runCount === 1 && req.cwd) {
        fs.writeFileSync(path.join(req.cwd, 'shared.txt'), 'agent branch change\n', 'utf8');
        return { text: 'Updated shared.txt on branch.', backend: 'codex-cli' };
      }
      resumePrompt = req.prompt;
      return { text: 'Resolved conflict.', backend: 'codex-cli' };
    }) as never;

    await t.post(`/api/tasks/${task.id}/dispatch`, { runnerId: 'codex' });
    await t.settle();

    // Advance base branch with a conflicting edit to shared.txt
    fs.writeFileSync(path.join(project.repoPath, 'shared.txt'), 'base branch conflicting change\n', 'utf8');
    execSync('git add -A && git -c user.name=Test -c user.email=t@t commit -q -m "conflicting base"', { cwd: project.repoPath });

    const ap = await t.post(`/api/tasks/${task.id}/review`, { action: 'approve', author: { name: 'Anan', memberId: 'anan' } });
    expect(ap.status).toBe(409);
    expect(ap.data.conflict).toBe(true);
    await t.settle();

    // Base branch untouched and clean (merge aborted!)
    expect(fs.readFileSync(path.join(project.repoPath, 'shared.txt'), 'utf8').trim()).toBe('base branch conflicting change');
    expect(execSync('git status --porcelain', { cwd: project.repoPath }).toString().trim()).toBe('');

    // Agent was resumed with the conflict-resolution prompt
    expect(resumePrompt).toContain('The base branch moved. Merge it into your branch, fix the conflicts and run the tests.');
  });

  it('refuses Approve when the user own imported folder has uncommitted changes', async () => {
    const t = await freshApp();
    const userRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-imported-dirty-'));
    cleanup.push(() => fs.rmSync(userRepo, { recursive: true, force: true }));
    execSync('git init -q -b main && echo hello > README.md && git add -A && git -c user.name=U -c user.email=u@u commit -q -m init', { cwd: userRepo });

    const created = await t.post('/api/projects', { name: 'Imported' });
    const project = { ...created.data.project, repoPath: userRepo, repoManaged: false };
    const task = {
      id: 'T-701',
      projectId: project.id,
      title: 'Add feature',
      milestone: 'M1',
      status: 'Ready' as const,
      assigneeId: 'anan',
      description: 'Add a.txt',
      checklist: [],
      comments: [],
      startWeek: 1,
      durationWeeks: 1,
    };
    await commit(t.ctx, [upsert('projects', project), upsert('tasks', task)]);

    t.ctx.runners.run = (async (req: { cwd?: string }) => {
      if (req.cwd) fs.writeFileSync(path.join(req.cwd, 'a.txt'), 'ok\n');
      return { text: 'Added a.txt.', backend: 'codex-cli' };
    }) as never;

    await t.post(`/api/tasks/${task.id}/dispatch`, { runnerId: 'codex' });
    await t.settle();

    // Leave uncommitted changes in the user's imported folder
    fs.writeFileSync(path.join(userRepo, 'README.md'), 'unsaved local edit\n');

    const ap = await t.post(`/api/tasks/${task.id}/review`, { action: 'approve', author: { name: 'Anan', memberId: 'anan' } });
    expect(ap.status).toBe(409);
    expect(ap.data.error).toBe('Your project folder has unsaved changes. Commit or stash them, then approve.');
  });

  it('works end to end on a repo whose default branch is master', async () => {
    const t = await freshApp();
    const masterRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-master-repo-'));
    cleanup.push(() => fs.rmSync(masterRepo, { recursive: true, force: true }));
    execSync('git init -q -b master && echo base > base.txt && git add -A && git -c user.name=U -c user.email=u@u commit -q -m init', { cwd: masterRepo });

    const created = await t.post('/api/projects', { name: 'MasterProj' });
    const project = { ...created.data.project, repoPath: masterRepo, repoManaged: true };
    const task = {
      id: 'T-801',
      projectId: project.id,
      title: 'Master feature',
      milestone: 'M1',
      status: 'Ready' as const,
      assigneeId: 'anan',
      description: 'Add master-feature.txt',
      checklist: [],
      comments: [],
      startWeek: 1,
      durationWeeks: 1,
    };
    await commit(t.ctx, [upsert('projects', project), upsert('tasks', task)]);

    t.ctx.runners.run = (async (req: { cwd?: string }) => {
      if (req.cwd) fs.writeFileSync(path.join(req.cwd, 'master-feature.txt'), 'works on master\n');
      return { text: 'Done on master.', backend: 'codex-cli' };
    }) as never;

    await t.post(`/api/tasks/${task.id}/dispatch`, { runnerId: 'codex' });
    await t.settle();

    const diff = await t.get(`/api/tasks/${task.id}/diff`);
    expect(diff.status).toBe(200);
    expect(diff.data.base).toBe('master');
    expect(diff.data.files.some((f: { path: string }) => f.path === 'master-feature.txt')).toBe(true);

    const ap = await t.post(`/api/tasks/${task.id}/review`, { action: 'approve', author: { name: 'Anan', memberId: 'anan' } });
    expect(ap.status).toBe(200);
    expect(fs.existsSync(path.join(masterRepo, 'master-feature.txt'))).toBe(true);
    expect(execSync('git symbolic-ref --short HEAD', { cwd: masterRepo }).toString().trim()).toBe('master');
  });

  it('with mocked GitHubClient: pushes & opens 1 PR, reuses PR on 2nd run, shows merge refusal, and syncs review comment exactly once', async () => {
    const t = await freshApp();
    // Create a local bare repo as `origin` so real git push works cleanly in tests!
    const bareRemote = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-bare-origin-'));
    const workRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-gh-work-'));
    cleanup.push(() => {
      fs.rmSync(bareRemote, { recursive: true, force: true });
      fs.rmSync(workRepo, { recursive: true, force: true });
    });
    execSync('git init --bare -q -b main', { cwd: bareRemote });
    execSync(`git clone -q "${bareRemote}" .`, { cwd: workRepo });
    fs.writeFileSync(path.join(workRepo, 'README.md'), '# GH Repo\n');
    execSync('git add -A && git -c user.name=U -c user.email=u@u commit -q -m init && git push -q -u origin main', { cwd: workRepo });

    await t.ctx.auth.saveCredential('github', { method: 'oauth', accessToken: 'fake-gh-token', refreshToken: null, expiresAt: null, account: 'tester' });

    let createPullCalls = 0;
    const pullsList: PullSummary[] = [];
    let allowMerge = false;
    const mockGh = {
      getRepo: async () => ({ owner: 'acme', repo: 'gameday', defaultBranch: 'main', htmlUrl: 'https://github.com/acme/gameday', cloneUrl: bareRemote, private: true }),
      createPull: async (_o: string, _r: string, head: string, base: string, title: string) => {
        createPullCalls++;
        const pr: PullSummary = {
          number: 42,
          title,
          head,
          base,
          sha: 'abc123',
          merged: false,
          state: 'open',
          url: 'https://github.com/acme/gameday/pull/42',
          mergeableState: 'blocked',
        };
        pullsList.push(pr);
        return pr;
      },
      pulls: async () => pullsList,
      pullDetail: async () => pullsList[0],
      checksStatus: async () => 'passing' as const,
      checksPassing: async () => true,
      reviews: async () => [],
      reviewComments: async () => [
        { id: 'rc-999', body: 'Please rename this variable.', path: 'feature.txt', line: 1, user: 'jaime-gh', createdAt: '2026-12-06T00:00:00Z' },
      ],
      approvals: async () => [],
      merge: async () =>
        allowMerge
          ? { merged: true, sha: 'merge-sha', message: 'Pull Request successfully merged' }
          : { merged: false, message: 'Waiting for 1 review required by branch protection' },
    } as unknown as GitHubClient;
    t.ctx.githubClient = () => mockGh;

    const created = await t.post('/api/projects', { name: 'GHProj' });
    const project = { ...created.data.project, repoPath: workRepo, repoUrl: 'https://github.com/acme/gameday', repoManaged: true };
    const task = {
      id: 'T-901',
      projectId: project.id,
      title: 'Ship GH feature',
      milestone: 'M1',
      status: 'Ready' as const,
      assigneeId: 'anan',
      description: 'Add feature.txt',
      checklist: [],
      comments: [],
      startWeek: 1,
      durationWeeks: 1,
    };
    await commit(t.ctx, [upsert('projects', project), upsert('tasks', task)]);

    let runNo = 0;
    t.ctx.runners.run = (async (req: { cwd?: string }) => {
      runNo++;
      if (req.cwd) fs.writeFileSync(path.join(req.cwd, 'feature.txt'), `version ${runNo}\n`);
      return { text: `Wrote feature v${runNo}.`, backend: 'codex-cli' };
    }) as never;

    // Run 1: pushes branch & calls createPull ONCE
    await t.post(`/api/tasks/${task.id}/dispatch`, { runnerId: 'codex' });
    await t.settle();
    expect(createPullCalls).toBe(1);
    const remoteBranches = execSync('git branch', { cwd: bareRemote }).toString();
    expect(remoteBranches).toContain('agent/t-901');

    // Run 2 (request changes -> agent runs again): pushes to same branch, does NOT open a 2nd PR!
    await t.post(`/api/tasks/${task.id}/review`, { action: 'request-changes', note: 'Update to v2', author: { name: 'Anan', memberId: 'anan' } });
    await t.settle();
    expect(createPullCalls).toBe(1);

    // Approve while GitHub refuses merge -> shows GitHub's message & keeps task In review
    const blocked = await t.post(`/api/tasks/${task.id}/review`, { action: 'approve', author: { name: 'Anan', memberId: 'anan' } });
    expect(blocked.status).toBe(409);
    expect(blocked.data.blocked).toBe(true);
    expect(blocked.data.error).toMatch(/review/i);
    const wsBlocked = (await t.get('/api/workspace')).data;
    const tBlocked = wsBlocked.tasks.find((x: { id: string }) => x.id === task.id);
    expect(tBlocked.status).toBe('In review');
    expect(tBlocked.pr.blockedReason).toBeTruthy();

    // Sync GitHub twice -> review comment syncs into thread + Inbox EXACTLY ONCE!
    await t.post(`/api/projects/${project.id}/github/sync`, {});
    await t.post(`/api/projects/${project.id}/github/sync`, {});
    const wsSynced = (await t.get('/api/workspace')).data;
    const th = wsSynced.threads.find((x: { linkedTaskId?: string }) => x.linkedTaskId === task.id);
    const ghCommentMsgs = th.messages.filter((m: { text: string }) => m.text.includes('Please rename this variable.'));
    expect(ghCommentMsgs.length).toBe(1);
    expect(ghCommentMsgs[0].senderName).toBe('jaime-gh');

    // Now allow merge -> Approve merges via GitHub API and marks Done
    allowMerge = true;
    const okMerge = await t.post(`/api/tasks/${task.id}/review`, { action: 'approve', author: { name: 'Anan', memberId: 'anan' } });
    expect(okMerge.status).toBe(200);
    const wsDone = (await t.get('/api/workspace')).data;
    const tDone = wsDone.tasks.find((x: { id: string }) => x.id === task.id);
    expect(tDone.status).toBe('Done');
    expect(tDone.pr.merged).toBe(true);
  });

  it('Preview: fixture app with dev script reaches Running with URL & Stop kills it; no-URL command shows output and exit code', async () => {
    const t = await freshApp();
    const created = await t.post('/api/projects', { name: 'PreviewFixture' });
    const project = created.data.project;

    // 1. Fixture app whose dev script binds PORT and prints http://localhost:<port>
    fs.writeFileSync(
      path.join(project.repoPath, 'package.json'),
      JSON.stringify({ name: 'fixture-web', version: '1.0.0', scripts: { dev: 'node server.cjs' } }, null, 2)
    );
    fs.writeFileSync(
      path.join(project.repoPath, 'server.cjs'),
      `const http = require('node:http');
const port = Number(process.env.PORT) || 4123;
const s = http.createServer((_, res) => { res.writeHead(200); res.end('HELLO_PREVIEW'); });
s.listen(port, '127.0.0.1', () => { console.log('Ready at http://localhost:' + port); });
`
    );

    const started = await t.post('/api/previews/start', { projectId: project.id });
    expect(started.status).toBe(200);
    expect(started.data.preview).toBeTruthy();

    // Poll until Running with URL
    let snap = started.data.preview;
    for (let i = 0; i < 40 && snap.state !== 'running'; i++) {
      await new Promise((r) => setTimeout(r, 150));
      snap = (await t.get(`/api/previews/${encodeURIComponent(`main:${project.id}`)}`)).data.preview;
    }
    expect(snap.state).toBe('running');
    expect(snap.url).toMatch(/^http:\/\/localhost:\d+/);

    // Fetch the live preview URL to prove the server is really alive!
    const liveRes = await fetch(snap.url);
    expect(await liveRes.text()).toBe('HELLO_PREVIEW');

    // Stop kills the process tree
    const stopped = await t.post(`/api/previews/${encodeURIComponent(`main:${project.id}`)}/stop`, {});
    expect(stopped.status).toBe(200);
    expect(stopped.data.preview.state).toBe('stopped');

    // Verify port is no longer reachable
    let stillAlive = false;
    try {
      await fetch(snap.url);
      stillAlive = true;
    } catch {
      stillAlive = false;
    }
    expect(stillAlive).toBe(false);

    // 2. Command that prints NO URL -> shows its output and exit code
    const cliRun = await t.post('/api/previews/start', { projectId: project.id, command: 'node -e "console.log(\'CLI_OUTPUT_OK\')"' });
    expect(cliRun.status).toBe(200);
    let cliSnap = cliRun.data.preview;
    for (let i = 0; i < 30 && (cliSnap.state === 'starting' || cliSnap.state === 'running'); i++) {
      await new Promise((r) => setTimeout(r, 120));
      cliSnap = (await t.get(`/api/previews/${encodeURIComponent(`main:${project.id}`)}`)).data.preview;
    }
    expect(cliSnap.state).toBe('exited');
    expect(cliSnap.exitCode).toBe(0);
    expect(cliSnap.logs.join('\n')).toContain('CLI_OUTPUT_OK');
  });

  it('supports claude setup-token account route (plus paste fallback), inline-only media drafts, Room chat replies, brief chat, and Astro actions', async () => {
    const { parseClaudeSetup } = await import('../server/routes/accounts.js');
    const parsedSetup = parseClaudeSetup(
      'Open https://claude.ai/oauth/device and enter ABCD-EFGH\nToken: sk-ant-oat01-testtoken1234567890'
    );
    expect(parsedSetup.url).toBe('https://claude.ai/oauth/device');
    expect(parsedSetup.code).toBe('ABCD-EFGH');
    expect(parsedSetup.token).toBe('sk-ant-oat01-testtoken1234567890');

    const t = await freshApp();
    const ws0 = (await t.get('/api/workspace')).data;
    const projectId = ws0.projects[0].id as string;
    const boardId = ws0.boards.find((b: { projectId: string }) => b.projectId === projectId).id as string;
    const initialFilesCount = ws0.files.filter((f: { projectId: string }) => f.projectId === projectId).length;

    // 1. Official claude-token route: create account + paste token fallback stores secret and marks ready
    const acctRes = await t.post('/api/ai-accounts', { provider: 'claude', kind: 'claude-token', label: 'Anan Claude', personal: false });
    expect(acctRes.status).toBe(200);
    const acctId = acctRes.data.account.id as string;
    expect(acctRes.data.account.ready).toBe(false);

    const savedTok = await t.post(`/api/ai-accounts/${acctId}/token`, { secret: 'sk-ant-oat01-official-setup-token-123456' });
    expect(savedTok.status).toBe(200);
    expect(savedTok.data.account.ready).toBe(true);

    // 2. Inline-only generated media in card comments: attaches preview to comment and does NOT auto-clog Files!
    const node = ws0.nodes.find((n: { projectId: string }) => n.projectId === projectId);
    let cStep = 0;
    t.ctx.runners.run = (async () => {
      cStep++;
      if (cStep === 1) {
        return {
          text:
            'Drafted a poster for you inline!\n```strata-action\n' +
            JSON.stringify({ action: 'generate_media', kind: 'visual', title: 'Zombie Poster', filename: 'zombie-poster.svg', prompt: 'Zombie shooter poster' }) +
            '\n```',
          backend: 'local',
        };
      }
      return { text: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500"><rect width="800" height="500" fill="#7c66dc"/></svg>', backend: 'local' };
    }) as never;

    const cm = await t.post(`/api/canvas/nodes/${node.id}/comments`, {
      text: '@ai make a poster and send it here',
      author: { name: 'Nana', memberId: 'anan' },
    });
    expect(cm.status).toBe(200);
    await t.settle();

    const wsAfterMedia = (await t.get('/api/workspace')).data;
    // Files count MUST NOT increase automatically!
    expect(wsAfterMedia.files.filter((f: { projectId: string }) => f.projectId === projectId).length).toBe(initialFilesCount);
    const updatedNode = wsAfterMedia.nodes.find((n: { id: string }) => n.id === node.id);
    const aiComment = updatedNode.comments[updatedNode.comments.length - 1];
    expect(aiComment.attachments?.length).toBe(1);
    expect(aiComment.attachments[0].ephemeral).toBe(true);

    // Explicitly saving that inline draft to Files adds it cleanly
    const saved = await t.post(`/api/projects/${projectId}/files/from-asset`, {
      url: aiComment.attachments[0].url,
      name: aiComment.attachments[0].name,
      updatedBy: 'Nana',
    });
    expect(saved.status).toBe(200);
    const wsAfterSave = (await t.get('/api/workspace')).data;
    expect(wsAfterSave.files.filter((f: { projectId: string }) => f.projectId === projectId).length).toBe(initialFilesCount + 1);

    // 3. WhatsApp-style replyTo in Canvas Room chat
    const r1 = await t.post(`/api/projects/${projectId}/canvas/room`, {
      boardId,
      text: 'Original idea message',
      senderName: 'Nana',
      askAi: false,
    });
    const wsR1 = (await t.get('/api/workspace')).data;
    const origMsg = wsR1.roomMessages.find((m: { text: string }) => m.text === 'Original idea message');
    expect(r1.status).toBe(200);
    const r2 = await t.post(`/api/projects/${projectId}/canvas/room`, {
      boardId,
      text: 'Replying directly to that!',
      replyTo: { id: origMsg.id, senderName: 'Nana', text: 'Original idea message' },
      senderName: 'Jaime',
      askAi: false,
    });
    expect(r2.status).toBe(200);
    const wsR2 = (await t.get('/api/workspace')).data;
    const replyMsg = wsR2.roomMessages.find((m: { text: string }) => m.text === 'Replying directly to that!');
    expect(replyMsg.replyTo?.id).toBe(origMsg.id);

    // 4. Finalize Step 2 interactive brief chat (revise-brief)
    t.ctx.runners.run = (async () => ({
      text: JSON.stringify({
        reply: 'Added the 2-guest format to the brief.',
        title: 'Gameday Party',
        summary: 'A party game built for our two guests (day trader and handbag designer).',
        scope: [{ title: 'Party lobby', note: 'Four players join on phones.' }],
      }),
      backend: 'local',
    })) as never;
    const revBrief = await t.post(`/api/projects/${projectId}/finalize/revise-brief`, {
      boardId,
      modelId: 'claude-opus',
      brief: { title: 'Gameday', summary: 'Old summary', scope: [{ title: 'Lobby', note: 'Old note' }] },
      instruction: 'Clarify it is built for our two guests',
    });
    expect(revBrief.status).toBe(200);
    expect(revBrief.data.brief.summary).toContain('day trader');

    // 5. Astro assistant executes workspace actions across the app
    t.ctx.runners.run = (async () => ({
      text:
        'Created the task for you!\n```strata-action\n' +
        JSON.stringify({ action: 'create_task', title: 'Design zombie wave spawner', description: 'Spawn waves every 15s' }) +
        '\n```',
      backend: 'local',
    })) as never;
    const astroRes = await t.post('/api/astro/chat', {
      projectId,
      boardId,
      activeModule: 'canvas',
      modelId: 'claude-opus',
      message: 'Go create a task to design the zombie wave spawner',
    });
    expect(astroRes.status).toBe(200);
    expect(astroRes.data.reply).toContain('Design zombie wave spawner');
    const wsAfterAstro = (await t.get('/api/workspace')).data;
    expect(wsAfterAstro.tasks.some((tk: { title: string }) => tk.title === 'Design zombie wave spawner')).toBe(true);
  });

  it('previews from task worktreePath (not empty main repo) and auto-migrates legacy standalone scratch worktrees', async () => {
    const t = await freshApp();
    const created = await t.post('/api/projects', { name: 'LegacyProj' });
    const project = created.data.project;

    // Simulate a legacy pre-migration standalone scratch repo on disk for T-901
    const legacyDir = path.join(t.ctx.config.dataDir, 'worktrees', project.id, 't-901');
    fs.mkdirSync(legacyDir, { recursive: true });
    execSync('git init -q -b agent/t-901', { cwd: legacyDir });
    fs.writeFileSync(
      path.join(legacyDir, 'package.json'),
      JSON.stringify({ name: 'legacy-app', scripts: { start: 'node -e "console.log(\'http://localhost:\'+process.env.PORT)"' } })
    );
    fs.writeFileSync(path.join(legacyDir, 'app.txt'), 'legacy worktree file\n');
    execSync('git add -A && git -c user.name=U -c user.email=u@u commit -q -m "Start task workspace"', { cwd: legacyDir });

    const task = {
      id: 'T-901',
      projectId: project.id,
      title: 'Legacy task',
      milestone: 'M1',
      status: 'In review' as const,
      assigneeId: 'anan',
      description: 'Legacy task description',
      checklist: [],
      comments: [],
      branch: 'agent/t-901',
      startWeek: 1,
      durationWeeks: 1,
    };
    const thread = {
      id: 'th-legacy-901',
      projectId: project.id,
      title: 'Legacy task (T-901)',
      runnerId: 'codex' as const,
      linkedTaskId: task.id,
      branch: 'agent/t-901',
      worktreePath: legacyDir,
      status: 'active' as const,
      updatedAt: 'Just now',
      messages: [],
    };
    await commit(t.ctx, [upsert('tasks', task), upsert('threads', thread)]);

    // 1. Preview MUST inspect thread.worktreePath (finding package.json) rather than empty project.repoPath
    const prev = await t.post('/api/previews/start', { projectId: project.id, taskId: task.id });
    expect(prev.status).toBe(200);
    expect(prev.data.needsCommand).toBeFalsy();
    expect(prev.data.preview?.command).toBe('npm start');
    await t.post(`/api/previews/${task.id}/stop`, {});

    // 2. View changes & Approve auto-migrate the standalone scratch repo into a real linked worktree and merge into main
    const diff = await t.get(`/api/tasks/${task.id}/diff`);
    expect(diff.status).toBe(200);
    expect(diff.data.files.some((f: { path: string }) => f.path === 'app.txt')).toBe(true);

    const ap = await t.post(`/api/tasks/${task.id}/review`, { action: 'approve', author: { name: 'Anan', memberId: 'anan' } });
    expect(ap.status).toBe(200);
    expect(fs.existsSync(path.join(project.repoPath, 'app.txt'))).toBe(true);
    expect(fs.readFileSync(path.join(project.repoPath, 'app.txt'), 'utf8')).toContain('legacy worktree file');
  });

  it('Connect GitHub link existing repo: refuses when a task branch/worktree exists without deleting anything, and links untouched repo via remote+fetch', async () => {
    const t = await freshApp();
    // Create a local bare repo to act as the existing GitHub remote
    const bareRemote = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-link-bare-'));
    const seedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-link-seed-'));
    cleanup.push(() => {
      fs.rmSync(bareRemote, { recursive: true, force: true });
      fs.rmSync(seedDir, { recursive: true, force: true });
    });
    execSync('git init --bare -q -b main', { cwd: bareRemote });
    execSync(`git clone -q "${bareRemote}" .`, { cwd: seedDir });
    fs.writeFileSync(path.join(seedDir, 'remote-file.txt'), 'from existing remote\n');
    execSync('git add -A && git -c user.name=U -c user.email=u@u commit -q -m "remote init" && git push -q -u origin main', { cwd: seedDir });

    await t.ctx.auth.saveCredential('github', { method: 'oauth', accessToken: 'fake-gh-token', refreshToken: null, expiresAt: null, account: 'tester' });
    t.ctx.githubClient = (() => ({
      getRepo: async () => ({
        owner: 'acme',
        repo: 'existing',
        defaultBranch: 'main',
        htmlUrl: 'https://github.com/acme/existing',
        cloneUrl: bareRemote,
        private: true,
      }),
    })) as never;

    // Case A: project has ONLY 1 commit on main, BUT has a task branch + worktree (like Gameday with agent/t-102)
    const pA = (await t.post('/api/projects', { name: 'HasBranchProj' })).data.project;
    const taskA = {
      id: 'T-950',
      projectId: pA.id,
      title: 'Phone join flow',
      milestone: 'M1',
      status: 'Ready' as const,
      assigneeId: 'anan',
      description: 'Add phone.txt',
      checklist: [],
      comments: [],
      startWeek: 1,
      durationWeeks: 1,
    };
    await commit(t.ctx, [upsert('tasks', taskA)]);
    t.ctx.runners.run = (async (req: { cwd?: string }) => {
      if (req.cwd) fs.writeFileSync(path.join(req.cwd, 'phone.txt'), 'precious work\n');
      return { text: 'Added phone.txt.', backend: 'codex-cli' };
    }) as never;

    await t.post(`/api/tasks/${taskA.id}/dispatch`, { runnerId: 'codex' });
    await t.settle();

    // Main still has only 1 commit, while agent/t-950 exists with a worktree
    const mainCommits = Number(execSync('git rev-list --count main', { cwd: pA.repoPath }).toString().trim());
    expect(mainCommits).toBe(1);

    const refused = await t.post(`/api/projects/${pA.id}/github/connect`, {
      mode: 'link',
      repoUrl: 'acme/existing',
    });
    expect(refused.status).toBe(409);
    expect(refused.data.error).toMatch(/task branch|worktree/i);

    // Nothing was deleted: repo, branch agent/t-950, and worktree file are all still intact
    expect(fs.existsSync(pA.repoPath)).toBe(true);
    const branches = execSync('git branch "--format=%(refname:short)"',{ cwd: pA.repoPath }).toString();
    expect(branches).toContain('agent/t-950');
    const wtPath = path.join(t.ctx.config.dataDir, 'worktrees', pA.id, 't-950');
    expect(fs.existsSync(path.join(wtPath, 'phone.txt'))).toBe(true);

    // Case B: untouched fresh project links cleanly via git remote add + fetch (without rm'ing repoPath)
    const pB = (await t.post('/api/projects', { name: 'EmptyProj' })).data.project;
    const markerFile = path.join(pB.repoPath, '.git', 'strata-no-rm-marker');
    fs.writeFileSync(markerFile, 'kept');

    const linked = await t.post(`/api/projects/${pB.id}/github/connect`, {
      mode: 'link',
      repoUrl: 'acme/existing',
    });
    expect(linked.status).toBe(200);
    // .git directory was NEVER deleted and recreated!
    expect(fs.existsSync(markerFile)).toBe(true);
    expect(fs.existsSync(path.join(pB.repoPath, 'remote-file.txt'))).toBe(true);
  });

  it('Agents: PATCH thread runner never auto-fires, per-request model overrides workspace modelPrefs, and cancel never prints fallback', async () => {
    const t = await freshApp();
    const ws0 = (await t.get('/api/workspace')).data;
    const projectId = ws0.projects[0].id as string;

    // Set workspace-wide Claude model pref to Sonnet
    await t.ctx.store.setSetting('modelPrefs', { 'claude-opus': 'claude-sonnet-5-5' });

    // Create thread on codex, then switch to claude-opus via PATCH -> MUST NOT auto-fire a message!
    const created = await t.post('/api/threads', { projectId, runnerId: 'codex' });
    expect(created.status).toBe(200);
    const threadId = created.data.thread.id as string;
    const initialMsgCount = created.data.thread.messages.length;

    const patchRes = await t.app.request(`/api/threads/${threadId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ runnerId: 'claude-opus' }),
    });
    const patchData = await patchRes.json();
    expect(patchRes.status).toBe(200);
    expect(patchData.thread.runnerId).toBe('claude-opus');
    expect(patchData.thread.messages.length).toBe(initialMsgCount);

    // Send a message explicitly requesting claude-opus-5-5 -> must pass req.model & label as Claude Opus 5.5 despite Sonnet pref
    let seenModel: string | undefined;
    let seenAccount: string | undefined;
    t.ctx.runners.run = (async (req: { model?: string; accountId?: string }) => {
      seenModel = req.model;
      seenAccount = req.accountId;
      return { text: 'I am Claude Opus 5.5.', backend: 'claude-cli' };
    }) as never;

    const sent = await t.post(`/api/threads/${threadId}/messages`, {
      text: 'what model are you',
      runnerId: 'claude-opus',
      model: 'claude-opus-5-5',
      accountId: 'acc-jaime',
      author: { name: 'Jaime' },
    });
    expect(sent.status).toBe(200);
    await t.settle();
    expect(seenModel).toBe('claude-opus-5-5');
    expect(seenAccount).toBe('acc-jaime');
    const thAfter = (await t.get('/api/workspace')).data.threads.find((x: { id: string }) => x.id === threadId);
    const lastAgent = thAfter.messages[thAfter.messages.length - 1];
    expect(lastAgent.senderName).toBe('Claude Opus 5.5');
    expect(lastAgent.text).toContain('Claude Opus 5.5');
  });

  it('restores built-in connectors on fresh installs and allows pushing local branches to an empty GitHub repo link', async () => {
    const t = await freshApp();
    // Wipe connectors table to simulate a fresh empty install
    const existingConns = await t.ctx.store.all('connectors');
    for (const c of existingConns) await t.ctx.store.remove('connectors', c.id);
    expect((await t.ctx.store.all('connectors')).length).toBe(0);

    // GET /api/workspace auto-restores all built-in connectors including GitHub
    const ws = (await t.get('/api/workspace')).data;
    expect(ws.connectors.some((c: { id: string }) => c.id === 'conn-github')).toBe(true);
    expect(ws.connectors.some((c: { id: string }) => c.id === 'conn-gdrive')).toBe(true);

    // Create a brand-new EMPTY bare remote (like a newly created repo on github.com)
    const emptyBare = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-empty-bare-'));
    cleanup.push(() => fs.rmSync(emptyBare, { recursive: true, force: true }));
    execSync('git init --bare -q -b main', { cwd: emptyBare });

    let createdPrs: { head: string; base: string; title: string }[] = [];
    await t.ctx.auth.saveCredential('github', { method: 'oauth', accessToken: 'fake-gh-token', refreshToken: null, expiresAt: null, account: 'tester' });
    t.ctx.githubClient = (() => ({
      getRepo: async () => ({
        owner: 'acme',
        repo: 'gameday-new',
        defaultBranch: 'main',
        htmlUrl: 'https://github.com/acme/gameday-new',
        cloneUrl: emptyBare,
        private: true,
      }),
      createPull: async (_o: string, _r: string, head: string, base: string, title: string) => {
        createdPrs.push({ head, base, title });
        return { number: 1, title, head, base, sha: 'abc', merged: false, state: 'open', url: 'https://github.com/acme/gameday-new/pull/1' };
      },
    })) as never;

    const proj = (await t.post('/api/projects', { name: 'GamedayLocal' })).data.project;
    const task = {
      id: 'T-960',
      projectId: proj.id,
      title: 'Phone join flow',
      milestone: 'M1',
      status: 'Ready' as const,
      assigneeId: 'anan',
      description: 'Add phone join',
      checklist: [],
      comments: [],
      startWeek: 1,
      durationWeeks: 1,
    };
    await commit(t.ctx, [upsert('tasks', task)]);
    t.ctx.runners.run = (async (req: { cwd?: string }) => {
      if (req.cwd) fs.writeFileSync(path.join(req.cwd, 'join.txt'), 'phone join\n');
      return { text: 'Added phone join.', backend: 'codex-cli' };
    }) as never;

    await t.post(`/api/tasks/${task.id}/dispatch`, { runnerId: 'codex' });
    await t.settle();

    // Link the empty remote repo -> pushes main AND pushes agent/t-960 + opens PR #1!
    const linked = await t.post(`/api/projects/${proj.id}/github/connect`, {
      mode: 'link',
      repoUrl: 'https://github.com/acme/gameday-new',
    });
    expect(linked.status).toBe(200);
    const remoteHeads = execSync('git for-each-ref "--format=%(refname:short)" refs/heads',{ cwd: emptyBare }).toString();
    expect(remoteHeads).toContain('main');
    expect(remoteHeads).toContain('agent/t-960');
    expect(createdPrs.length).toBe(1);
    expect(createdPrs[0].head).toBe('agent/t-960');
  });

  it('fixes locked STRATA_MODE=team onboarding, errors cleanly on Git diff/commit failure, prevents stuck tasks on failed dispatch, and supports Agents chat attachments', async () => {
    // 1. Locked STRATA_MODE=team: setMode('team') succeeds idempotently; setMode('local') still returns 409
    const tLocked = await freshApp({ STRATA_MODE: 'team' });
    await expect(tLocked.ctx.access.setMode('team')).resolves.toBeUndefined();
    await expect(tLocked.ctx.access.setMode('local')).rejects.toThrow(/STRATA_MODE/);

    // 2. diffBranch & commitWorktree throw actionable errors instead of silently returning 0 files / committed:false
    const t = await freshApp();
    const proj = (await t.post('/api/projects', { name: 'GitFailProj' })).data.project;
    const { commitWorktree, diffBranch } = await import('../server/runners/worktrees');
    await expect(
      diffBranch({ repoPath: proj.repoPath, base: 'nonexistent-ref-xyz', branch: 'main' })
    ).rejects.toThrow(/Git could not read changes/i);

    const notARepo = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-not-git-'));
    cleanup.push(() => fs.rmSync(notARepo, { recursive: true, force: true }));
    await expect(commitWorktree({ dir: notARepo, message: 'should fail' })).rejects.toThrow(/git status failed/i);

    // 3. Failed dispatch (worktree parent path blocked by a regular file) returns 500 and leaves NO task stuck In progress
    const badProj = { ...proj, id: 'prj-bad-git' };
    const thBad = {
      id: 'th-bad-dispatch',
      projectId: badProj.id,
      title: 'Bad dispatch thread',
      runnerId: 'codex' as const,
      status: 'active' as const,
      updatedAt: 'Just now',
      messages: [],
    };
    await commit(t.ctx, [upsert('projects', badProj), upsert('threads', thBad)]);
    const wtParent = path.join(t.ctx.config.dataDir, 'worktrees');
    fs.mkdirSync(wtParent, { recursive: true });
    fs.writeFileSync(path.join(wtParent, badProj.id), 'blocker-not-a-dir');

    const failedDisp = await t.post(`/api/threads/${thBad.id}/messages`, {
      text: 'Implement feature that should fail worktree creation',
      runnerId: 'codex',
      dispatch: true,
      author: { name: 'Maya' },
    });
    expect(failedDisp.status).toBe(500);
    expect(failedDisp.data.error).toMatch(/worktree/i);
    const stuckTasks = (await t.ctx.store.all('tasks')).filter((tk) => tk.projectId === badProj.id);
    expect(stuckTasks.length).toBe(0);

    // 4. Agents thread messages persist human media attachments and pass them to the agent prompt
    const thOk = (await t.post('/api/threads', { projectId: proj.id, runnerId: 'codex' })).data.thread;
    let seenPrompt = '';
    t.ctx.runners.run = (async (req: { prompt: string }) => {
      seenPrompt = req.prompt;
      return { text: 'Reviewed your mockup image.', backend: 'codex-cli' };
    }) as never;

    const sentWithAtt = await t.post(`/api/threads/${thOk.id}/messages`, {
      text: 'Check this blaster mockup',
      attachments: [
        {
          id: 'att-1',
          name: 'blaster-sketch.png',
          mimeType: 'image/png',
          sizeLabel: '42 KB',
          url: '/api/files/att-1/content',
        },
      ],
      runnerId: 'codex',
      author: { name: 'Nana' },
    });
    expect(sentWithAtt.status).toBe(200);
    await t.settle();
    expect(seenPrompt).toContain('blaster-sketch.png');
    const wsAfter = (await t.get('/api/workspace')).data;
    const updatedTh = wsAfter.threads.find((x: { id: string }) => x.id === thOk.id);
    const humanMsg = updatedTh.messages.find((m: { role: string }) => m.role === 'human');
    expect(humanMsg.attachments?.length).toBe(1);
    expect(humanMsg.attachments[0].name).toBe('blaster-sketch.png');
    // Real ISO timestamps (never hardcoded "Just now") and live relative formatting
    expect(humanMsg.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const { formatRelativeTime } = await import('../src/lib/time');
    const baseNow = Date.parse('2026-12-06T12:00:00.000Z');
    expect(formatRelativeTime('2026-12-06T11:59:40.000Z', baseNow)).toBe('Just now');
    expect(formatRelativeTime('2026-12-06T11:45:00.000Z', baseNow)).toBe('15m ago');
    expect(formatRelativeTime('2026-12-06T09:00:00.000Z', baseNow)).toBe('3h ago');
    expect(formatRelativeTime('2026-12-05T12:00:00.000Z', baseNow)).toBe('Yesterday');
  });

  it('concurrent dispatches allocate distinct task IDs without overwriting, and Approve aborts & preserves worktree when final commit fails', async () => {
    const t = await freshApp();
    const proj = (await t.post('/api/projects', { name: 'RaceAndLockProj' })).data.project;

    // 1. Concurrent dispatches from two separate threads on the same project
    const th1 = (await t.post('/api/threads', { projectId: proj.id, runnerId: 'codex' })).data.thread;
    const th2 = (await t.post('/api/threads', { projectId: proj.id, runnerId: 'codex' })).data.thread;
    t.ctx.runners.run = (async (req: { cwd?: string; prompt: string }) => {
      if (req.cwd) {
        const fname = req.prompt.includes('First') ? 'first.txt' : 'second.txt';
        fs.writeFileSync(path.join(req.cwd, fname), fname + '\n');
      }
      return { text: 'Done.', backend: 'codex-cli' };
    }) as never;

    const p1 = t.post(`/api/threads/${th1.id}/messages`, {
      text: 'First concurrent task',
      runnerId: 'codex',
      dispatch: true,
      author: { name: 'Nana' },
    });
    await new Promise((r) => setTimeout(r, 25));
    const p2 = t.post(`/api/threads/${th2.id}/messages`, {
      text: 'Second concurrent task',
      runnerId: 'codex',
      dispatch: true,
      author: { name: 'Nana' },
    });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r1.data.taskId).toBeTruthy();
    expect(r2.data.taskId).toBeTruthy();
    expect(r1.data.taskId).not.toBe(r2.data.taskId);
    await t.settle();

    const tasksNow = (await t.ctx.store.all('tasks')).filter((tk) => tk.projectId === proj.id);
    expect(tasksNow.some((tk) => tk.id === r1.data.taskId && tk.title.includes('First'))).toBe(true);
    expect(tasksNow.some((tk) => tk.id === r2.data.taskId && tk.title.includes('Second'))).toBe(true);

    // 2. Approval with an uncommitted file + Git index.lock MUST fail (409), NOT mark Done, and preserve the worktree & uncommitted file!
    const targetId = r1.data.taskId as string;
    const targetThread = (await t.ctx.store.allInternal('threads')).find((x) => x.linkedTaskId === targetId)!;
    const wtDir = targetThread.worktreePath as string;
    expect(fs.existsSync(wtDir)).toBe(true);

    // Add an extra uncommitted file AND place a real Git index.lock inside the worktree's gitdir
    const extraFile = path.join(wtDir, 'extra-uncommitted.txt');
    fs.writeFileSync(extraFile, 'do not lose me\n');
    const gitdirLine = fs.readFileSync(path.join(wtDir, '.git'), 'utf8').trim();
    const gitdir = gitdirLine.replace(/^gitdir:\s*/i, '').trim();
    const lockFile = path.join(gitdir, 'index.lock');
    fs.writeFileSync(lockFile, 'locked');

    const blockedAp = await t.post(`/api/tasks/${targetId}/review`, {
      action: 'approve',
      author: { name: 'Anan', memberId: 'anan' },
    });
    expect(blockedAp.status).toBe(409);
    expect(blockedAp.data.error).toMatch(/worktree preserved|commit/i);

    // Task must NOT be Done, worktree + uncommitted file MUST still exist, and main must NOT have merged without it
    const taskAfterBlocked = await t.ctx.store.get('tasks', targetId);
    expect(taskAfterBlocked?.status).not.toBe('Done');
    expect(fs.existsSync(extraFile)).toBe(true);
    expect(fs.existsSync(path.join(proj.repoPath, 'first.txt'))).toBe(false);

    // Removing the lock lets approval succeed cleanly and merge BOTH committed + trailing files into main!
    fs.unlinkSync(lockFile);
    const okAp = await t.post(`/api/tasks/${targetId}/review`, {
      action: 'approve',
      author: { name: 'Anan', memberId: 'anan' },
    });
    expect(okAp.status).toBe(200);
    expect(fs.existsSync(path.join(proj.repoPath, 'first.txt'))).toBe(true);
    expect(fs.existsSync(path.join(proj.repoPath, 'extra-uncommitted.txt'))).toBe(true);
  });

  it('prevents silent task loss on mixed board + agent + Humans task creation races, and accurately labels raw node:http repos in Floorplan', async () => {
    const t = await freshApp();
    const pA = (await t.post('/api/projects', { name: 'Alpha Race' })).data.project;
    const pB = (await t.post('/api/projects', { name: 'Beta Race' })).data.project;
    const thA = (await t.post('/api/threads', { projectId: pA.id, runnerId: 'codex' })).data.thread;
    const chB = (await t.ctx.store.all('channels')).find((c) => c.projectId === pB.id)!;

    // 1. Agents dispatch in pA overlaps with POST /api/tasks in pB AND raw PUT /api/collections/tasks/T-101
    const dispatchP = t.post(`/api/threads/${thA.id}/messages`, {
      text: 'Agent task in Alpha',
      runnerId: 'codex',
      dispatch: true,
      author: { name: 'Nana', memberId: 'owner' },
    });
    await new Promise((r) => setTimeout(r, 30));
    // Raw legacy PUT trying to grab T-101 while dispatch owns it must be rejected with 409 (never silent 200 overwrite!)
    const collidePut = await t.put('/api/collections/tasks/T-101', {
      id: 'T-101',
      projectId: pB.id,
      title: 'Colliding raw PUT',
      milestone: pB.milestones[0] || 'Backlog',
      status: 'Ready',
      assigneeId: 'owner',
      description: 'Should conflict',
      checklist: [],
      comments: [],
      startWeek: 1,
      durationWeeks: 1,
    });
    // Server-allocated board create via POST /api/tasks gets the next free ID (T-102) cleanly!
    const boardCreate = await t.post('/api/tasks', {
      projectId: pB.id,
      title: 'Manual board task in Beta',
      milestone: pB.milestones[0] || 'Backlog',
      assigneeId: 'owner',
    });
    // Humans "Send AI to build" also allocates from the same shared sequence (T-103)!
    const humansActP = t.post(`/api/channels/${chB.id}/act`, {
      action: 'task',
      instruction: 'Build decision from Humans chat',
      runnerId: 'codex',
      author: { name: 'Nana', memberId: 'owner' },
    });

    const [dispRes, humRes] = await Promise.all([dispatchP, humansActP]);
    await t.settle();

    expect(dispRes.status).toBe(200);
    expect(collidePut.status).toBe(409);
    expect(boardCreate.status).toBe(200);
    expect(humRes.status).toBe(200);

    const ids = new Set([dispRes.data.taskId, boardCreate.data.task.id, humRes.data.taskId]);
    expect(ids.size).toBe(3);

    const allTasks = await t.ctx.store.all('tasks');
    expect(allTasks.some((tk) => tk.id === dispRes.data.taskId && tk.title.includes('Agent task in Alpha'))).toBe(true);
    expect(allTasks.some((tk) => tk.id === boardCreate.data.task.id && tk.title === 'Manual board task in Beta')).toBe(true);
    expect(allTasks.some((tk) => tk.id === humRes.data.taskId && tk.title.includes('Build decision from Humans'))).toBe(true);

    // Normal edit of an existing committed task via PUT still succeeds with 200
    const editRes = await t.put(`/api/collections/tasks/${boardCreate.data.task.id}`, {
      ...boardCreate.data.task,
      status: 'Done',
    });
    expect(editRes.status).toBe(200);

    // 2. S-6: Floorplan heuristicArchitecture classifies raw node:http src/ as service and public/ as ui,
    //    and compileRepo notes undetected framework routes instead of showing a misleading healthy badge.
    const { heuristicArchitecture, compileRepo } = await import('../server/floorplan/compiler');
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-nodehttp-'));
    try {
      fs.mkdirSync(path.join(tmpRepo, 'src'), { recursive: true });
      fs.mkdirSync(path.join(tmpRepo, 'public'), { recursive: true });
      fs.mkdirSync(path.join(tmpRepo, 'test'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpRepo, 'src', 'server.js'),
        `import { createServer } from 'node:http';\nexport const server = createServer((req, res) => { res.end('ok'); });\n`
      );
      fs.writeFileSync(path.join(tmpRepo, 'src', 'db.js'), `export function openDb() { return {}; }\n`);
      fs.writeFileSync(path.join(tmpRepo, 'public', 'index.html'), `<!doctype html><html><body>Hi</body></html>\n`);
      fs.writeFileSync(path.join(tmpRepo, 'public', 'app.js'), `console.log('ui');\n`);
      fs.writeFileSync(path.join(tmpRepo, 'test', 'core.test.js'), `console.log('test');\n`);

      const files = ['src/server.js', 'src/db.js', 'public/index.html', 'public/app.js', 'test/core.test.js'];
      const arch = heuristicArchitecture('RawHttp', 'Raw node:http app', files, tmpRepo);
      const srcNode = arch.nodes.find((n) => n.id === 'src');
      const pubNode = arch.nodes.find((n) => n.id === 'public');
      expect(srcNode?.kind).toBe('service');
      expect(pubNode?.kind).toBe('ui');

      const compiled = await compileRepo({
        root: t.ctx.config.root,
        dataDir: t.ctx.config.dataDir,
        slug: 'raw-http-check',
        repoPath: tmpRepo,
        name: 'RawHttp',
        summary: 'Raw node:http app',
      });
      expect(compiled.ok).toBe(true);
      expect(compiled.note).toMatch(/did not detect framework routes/i);
      const exportedHtml = fs.readFileSync(compiled.htmlPath!, 'utf8');
      expect(exportedHtml).toContain('"kind":"service"');
      expect(exportedHtml).toContain('"kind":"ui"');
      // Misleading health panel should be omitted when 0 framework endpoints were scanned on raw HTTP server code
      expect(exportedHtml).not.toContain('"label":"Endpoint sign-in"');
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});

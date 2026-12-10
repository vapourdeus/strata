import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { GoogleDriveAdapter, parseDriveFolderId } from '../server/integrations/gdrive';
import { parseRepo } from '../server/integrations/github';
import { setAdapterFactory, syncProject } from '../server/integrations/mirror';
import type { MirrorAdapter, RemoteItem } from '../server/integrations/remote';
import { SharePointAdapter, shareIdFor } from '../server/integrations/sharepoint';
import { makeApp } from './helpers';

type T = Awaited<ReturnType<typeof makeApp>>;

async function upload(t: T, projectId: string, files: { name: string; body: string; type?: string }[], parentId?: string) {
  const form = new FormData();
  for (const f of files) form.append('files', new File([f.body], f.name, { type: f.type ?? 'text/plain' }));
  if (parentId) form.append('parentId', parentId);
  form.append('updatedBy', 'Nuha');
  const res = await t.app.request(`/api/projects/${projectId}/files/upload`, { method: 'POST', body: form });
  return { status: res.status, data: await res.json() };
}

/** In-memory cloud folder that behaves like Drive: ids, modified times and a change counter. */
class FakeCloud implements MirrorAdapter {
  readonly provider = 'google-drive' as const;
  items = new Map<string, RemoteItem & { parent: string; data: Buffer }>();
  version = 0;
  private n = 0;
  private stamp = () => new Date(Date.UTC(2026, 11, 1, 0, 0, ++this.n)).toISOString();
  add(parent: string, name: string, body: string | null) {
    const id = `r${++this.n}`;
    this.items.set(id, { id, name, isFolder: body === null, modified: this.stamp(), parent, data: Buffer.from(body ?? '') });
    this.version++;
    return id;
  }
  edit(id: string, body: string) {
    const it = this.items.get(id)!;
    it.data = Buffer.from(body);
    it.modified = this.stamp();
    this.version++;
  }
  async resolve() {
    return { folderId: 'root', name: 'Team folder' };
  }
  async list(folderId: string) {
    return [...this.items.values()].filter((i) => i.parent === folderId).map(({ id, name, isFolder, modified }) => ({ id, name, isFolder, modified }));
  }
  async download(item: RemoteItem) {
    return { data: this.items.get(item.id)!.data, name: item.name };
  }
  async upload(parentId: string, name: string, data: Buffer, _mime: string, existingId?: string) {
    if (existingId && this.items.has(existingId)) {
      this.edit(existingId, data.toString());
      return this.items.get(existingId)!;
    }
    const id = this.add(parentId, name, data.toString());
    return this.items.get(id)!;
  }
  async createFolder(parentId: string, name: string) {
    return this.items.get(this.add(parentId, name, null))!;
  }
  async trash(id: string) {
    this.items.delete(id);
    this.version++;
  }
  async changes(token?: string) {
    return { changed: token !== String(this.version), token: String(this.version) };
  }
}

describe('Files storage', () => {
  it('uploads by drag and drop, previews, moves into folders and deletes recursively', async () => {
    const t = await makeApp();
    const seeded = new Set((await t.get('/api/workspace')).data.files.map((f: { id: string }) => f.id));
    const up = await upload(t, 'new-project', [
      { name: 'notes.md', body: '# Plan\nShip the map' },
      { name: 'data.csv', body: 'a,b\n1,2', type: 'text/csv' },
    ]);
    expect(up.status).toBe(200);
    const [md, csv] = up.data.files;
    expect(md).toMatchObject({ kind: 'md', syncState: 'local', updatedBy: 'Nuha', size: 19 });
    expect(md.previewText).toContain('Ship the map');
    expect(csv.kind).toBe('csv');
    const content = await t.app.request(`/api/files/${md.id}/content`);
    expect(await content.text()).toBe('# Plan\nShip the map');

    const folder = (await t.post('/api/projects/new-project/folders', { name: 'Specs' })).data.folder;
    expect((await t.post(`/api/files/${md.id}/move`, { parentId: folder.id })).status).toBe(200);
    const inner = (await t.post('/api/projects/new-project/folders', { name: 'Inner', parentId: folder.id })).data.folder;
    expect((await t.post(`/api/files/${folder.id}/move`, { parentId: inner.id })).status).toBe(400);
    const nested = await upload(t, 'new-project', [{ name: 'deep.txt', body: 'deep' }], inner.id);
    expect(nested.data.files[0].parentId).toBe(inner.id);

    await t.del(`/api/files/${folder.id}`);
    const files = (await t.get('/api/workspace')).data.files.filter((f: { id: string; projectId: string }) => f.projectId === 'new-project' && !seeded.has(f.id));
    expect(files.map((f: { name: string }) => f.name)).toEqual(['data.csv']);
  });

  it('serves preview text for sample files that have no bytes yet', async () => {
    const t = await makeApp();
    const sample = (await t.get('/api/workspace')).data.files.find((f: { kind: string; previewText?: string }) => f.kind !== 'folder' && f.previewText);
    const res = await t.app.request(`/api/files/${sample.id}/content`);
    expect(await res.text()).toBe(sample.previewText);
  });
});

describe('two-way cloud mirror', () => {
  it('stays local with a clear message when OAuth keys are absent', async () => {
    const t = await makeApp();
    const res = await t.post('/api/projects/new-project/mirror', { folderUrl: 'https://drive.google.com/drive/folders/1lzF62nKUa9Z5FPz9ggaFFPeQpkr3nEC_' });
    expect(res.status).toBe(200);
    expect(res.data.error).toContain('Connect Google Drive');
    expect(res.data.project.cloudMirror).toMatchObject({ provider: 'google-drive', folderId: '1lzF62nKUa9Z5FPz9ggaFFPeQpkr3nEC_' });
    const up = await upload(t, 'new-project', [{ name: 'a.txt', body: 'x' }]);
    expect(up.data.files[0].syncState).toBe('local');
    expect((await t.post('/api/projects/new-project/mirror', { folderUrl: 'https://example.com/x' })).status).toBe(400);
  });

  it('pulls cloud files down, pushes local files up and follows edits and deletes both ways', async () => {
    const t = await makeApp();
    const cloud = new FakeCloud();
    setAdapterFactory(t.ctx, () => cloud);
    await t.ctx.auth.saveCredential('google', { method: 'oauth', accessToken: 'tok', refreshToken: null, expiresAt: null, account: null });
    const remoteDoc = cloud.add('root', 'brief.md', '# Brief v1');
    const remoteFolder = cloud.add('root', 'Art', null);
    cloud.add(remoteFolder, 'palette.txt', 'graphite');
    await upload(t, 'new-project', [{ name: 'local.txt', body: 'from strata' }]);

    const link = await t.post('/api/projects/new-project/mirror', { folderUrl: 'https://drive.google.com/drive/folders/1lzF62nKUa9Z5FPz9ggaFFPeQpkr3nEC_' });
    expect(link.data.error).toBeUndefined();
    expect(link.data.project.cloudMirror.folderName).toBe('Team folder');
    await t.settle();

    const files = () => t.get('/api/workspace').then((r) => r.data.files.filter((f: { projectId: string }) => f.projectId === 'new-project'));
    let local = await files();
    const byName = (n: string) => local.find((f: { name: string }) => f.name === n);
    expect(byName('brief.md')).toMatchObject({ syncState: 'synced', remoteId: remoteDoc });
    expect(byName('palette.txt').parentId).toBe(byName('Art').id);
    expect(byName('local.txt').remoteId).toBeTruthy();
    expect([...cloud.items.values()].some((i) => i.name === 'local.txt' && i.data.toString() === 'from strata')).toBe(true);

    cloud.edit(remoteDoc, '# Brief v2');
    let report = await syncProject(t.ctx, 'new-project');
    expect(report.pulled).toBe(1);
    local = await files();
    expect(await (await t.app.request(`/api/files/${byName('brief.md').id}/content`)).text()).toBe('# Brief v2');

    report = await syncProject(t.ctx, 'new-project');
    expect(report.skipped).toBe(true);

    cloud.items.delete(remoteDoc);
    cloud.version++;
    report = await syncProject(t.ctx, 'new-project');
    expect(report.deletedLocal).toBe(1);
    local = await files();
    expect(byName('brief.md')).toBeUndefined();

    await t.del(`/api/files/${byName('local.txt').id}`);
    expect([...cloud.items.values()].some((i) => i.name === 'local.txt')).toBe(false);
    const project = (await t.get('/api/workspace')).data.projects.find((p: { id: string }) => p.id === 'new-project');
    expect(project.cloudMirror.lastSynced).toBe('Just now');
    expect(project.cloudMirror.lastError).toBeUndefined();
  });

  it('talks to Drive API v3 with multipart uploads and the Changes API', async () => {
    const calls: { url: string; method: string; body?: string }[] = [];
    const fake = (async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method ?? 'GET', body: init.body ? Buffer.from(init.body as Uint8Array).toString() : undefined });
      if (url.includes('/changes/startPageToken')) return Response.json({ startPageToken: '7' });
      if (url.includes('/changes?')) return Response.json({ changes: [{ fileId: 'x' }], newStartPageToken: '9' });
      if (url.includes('uploadType=multipart')) return Response.json({ id: 'new1', name: 'a.txt', mimeType: 'text/plain', modifiedTime: '2026-12-04T00:00:00Z', size: '5' });
      if (url.includes('/files?q=')) return Response.json({ files: [{ id: 'd1', name: 'Doc', mimeType: 'application/vnd.google-apps.document', modifiedTime: 't' }] });
      return Response.json({ id: 'f1', name: 'Team', mimeType: 'application/vnd.google-apps.folder' });
    }) as unknown as typeof fetch;
    const drive = new GoogleDriveAdapter('tok', fake);
    expect(parseDriveFolderId('https://drive.google.com/drive/u/0/folders/1lzF62nKUa9Z5FPz9ggaFFPeQpkr3nEC_?usp=sharing')).toBe('1lzF62nKUa9Z5FPz9ggaFFPeQpkr3nEC_');
    expect(await drive.resolve('https://drive.google.com/drive/folders/1lzF62nKUa9Z5FPz9ggaFFPeQpkr3nEC_')).toEqual({ folderId: '1lzF62nKUa9Z5FPz9ggaFFPeQpkr3nEC_', name: 'Team' });
    const listed = await drive.list('f1');
    expect(listed[0]).toMatchObject({ name: 'Doc', isFolder: false });
    const up = await drive.upload('f1', 'a.txt', Buffer.from('hello'), 'text/plain');
    expect(up.id).toBe('new1');
    const mp = calls.find((c) => c.url.includes('uploadType=multipart'))!;
    expect(mp.body).toContain('"parents":["f1"]');
    expect(mp.body).toContain('hello');
    expect(await drive.changes()).toEqual({ changed: true, token: '7' });
    expect(await drive.changes('7')).toEqual({ changed: true, token: '9' });
  });

  it('resolves SharePoint sharing links through Microsoft Graph', async () => {
    const urls: string[] = [];
    const fake = (async (url: string) => {
      urls.push(url);
      return Response.json({ id: 'item1', name: 'Design', folder: {}, lastModifiedDateTime: 't', parentReference: { driveId: 'drive9' } });
    }) as unknown as typeof fetch;
    const sp = new SharePointAdapter('tok', undefined, fake);
    const link = 'https://contoso.sharepoint.com/:f:/s/team/EabcDEF';
    expect(await sp.resolve(link)).toEqual({ folderId: 'item1', driveId: 'drive9', name: 'Design' });
    expect(urls[0]).toBe(`https://graph.microsoft.com/v1.0/shares/${shareIdFor(link)}/driveItem`);
    expect(shareIdFor(link)).toMatch(/^u![A-Za-z0-9_-]+$/);
  });
});

describe('connectors', () => {
  it('connects an open MCP server over Streamable HTTP and lists its tools', async () => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const msg = JSON.parse(body);
        if (msg.id === undefined) {
          res.writeHead(202).end();
          return;
        }
        const result = msg.method === 'initialize' ? { protocolVersion: '2025-06-18', serverInfo: { name: 'notion-mcp', version: '1' }, capabilities: {} } : { tools: [{ name: 'search_pages' }, { name: 'create_page' }] };
        res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-1' });
        res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n\n`);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    const t = await makeApp();
    const res = await t.post('/api/connectors/mcp', { url });
    server.close();
    expect(res.data.connector).toMatchObject({ name: 'notion-mcp', status: 'connected', kind: 'mcp', tools: ['search_pages', 'create_page'] });
    const bad = await t.post('/api/connectors/mcp', { url: 'http://127.0.0.1:1/none' });
    expect(bad.data.connector.status).toBe('available');
    expect((await t.del(`/api/connectors/${bad.data.connector.id}`)).status).toBe(200);
    expect((await t.del('/api/connectors/conn-github')).status).toBe(400);
  });

  it('adds a Composio key from Connectors after checking it with Composio', async () => {
    const fake = (async (url: string, init: RequestInit = {}) => {
      const key = (init.headers as Record<string, string>)['x-api-key'];
      if (!String(url).includes('composio.dev')) return new Response('{}');
      return key === 'cmp_good_key_123' ? Response.json({ items: [{ slug: 'gmail', name: 'Gmail' }] }) : new Response('unauthorized', { status: 401 });
    }) as unknown as typeof fetch;
    const t = await makeApp({ fetch: fake });
    const row = async () => (await t.get('/api/workspace')).data.connectors.find((c: { id: string }) => c.id === 'conn-composio');
    expect((await row()).status).toBe('available');
    expect((await t.post('/api/connectors/composio/key', { apiKey: 'cmp_bad_key_000' })).status).toBe(400);
    expect((await row()).status).toBe('available');
    expect((await t.post('/api/connectors/composio/key', { apiKey: 'cmp_good_key_123' })).status).toBe(200);
    expect(await row()).toMatchObject({ status: 'connected', detail: 'Composio bridge active' });
    expect((await t.get('/api/connectors/composio/toolkits')).data).toMatchObject({ enabled: true, toolkits: [{ slug: 'gmail' }] });
    expect((await t.del('/api/connectors/composio/key')).status).toBe(200);
    expect((await row()).status).toBe('available');
  });

  it('connects apps like Slack through Composio sign-in pages', async () => {
    const calls: string[] = [];
    const accounts = [{ id: 'ca_gh', status: 'ACTIVE', toolkit: { slug: 'github' } }];
    const fake = (async (url: string, init: RequestInit = {}) => {
      const u = new URL(String(url));
      calls.push(`${init.method ?? 'GET'} ${u.pathname}${u.search}`);
      if (u.pathname.endsWith('/toolkits')) return Response.json({ items: [] });
      if (u.pathname.endsWith('/connected_accounts') && !init.method) return Response.json({ items: accounts });
      if (u.pathname.endsWith('/auth_configs') && !init.method) return Response.json({ items: [] });
      if (u.pathname.endsWith('/auth_configs')) return Response.json({ toolkit: { slug: 'slack' }, auth_config: { id: 'ac_slack' } }, { status: 201 });
      if (u.pathname.endsWith('/connected_accounts/link')) {
        const body = JSON.parse(String(init.body));
        accounts.push({ id: 'ca_slack', status: 'INITIATED', toolkit: { slug: 'slack' } });
        return Response.json({ redirect_url: `https://connect.composio.dev/link/${body.auth_config_id}`, connected_account_id: 'ca_slack', link_token: 't', expires_at: 'x' }, { status: 201 });
      }
      if (init.method === 'DELETE') {
        accounts.splice(accounts.findIndex((x) => u.pathname.endsWith(x.id)), 1);
        return new Response(null, { status: 204 });
      }
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;
    const t = await makeApp({ fetch: fake });
    expect((await t.get('/api/connectors/composio/apps')).data).toEqual({ enabled: false, apps: [] });
    await t.post('/api/connectors/composio/key', { apiKey: 'cmp_good_key_123' });
    const status = async (slug: string) => (await t.get('/api/connectors/composio/apps')).data.apps.find((a: { slug: string }) => a.slug === slug).status;
    expect(await status('github')).toBe('connected');
    expect(await status('slack')).toBe('available');
    const link = await t.post('/api/connectors/composio/apps/slack/connect');
    expect(link.data.url).toBe('https://connect.composio.dev/link/ac_slack');
    expect(calls).toContain('POST /api/v3.1/auth_configs');
    expect(await status('slack')).toBe('pending');
    expect((await t.post('/api/connectors/composio/apps/myspace/connect')).status).toBe(404);
    expect((await t.del('/api/connectors/composio/apps/github')).status).toBe(200);
    expect(await status('github')).toBe('available');
  });

  it('reflects real credentials on native connectors', async () => {
    const t = await makeApp();
    let conns = (await t.get('/api/workspace')).data.connectors;
    expect(conns.find((c: { id: string }) => c.id === 'conn-github').status).toBe('available');
    await t.ctx.auth.saveCredential('github', { method: 'oauth', accessToken: 'gh', refreshToken: null, expiresAt: null, account: 'octo' });
    conns = (await t.get('/api/workspace')).data.connectors;
    expect(conns.find((c: { id: string }) => c.id === 'conn-github')).toMatchObject({ status: 'connected', kind: 'native' });
    expect(conns.find((c: { id: string }) => c.id === 'conn-github').detail).toContain('octo');
  });

  it('merges pull requests on GitHub when linked, and locally otherwise', async () => {
    expect(parseRepo('https://github.com/team/teenyverse.git')).toEqual({ owner: 'team', repo: 'teenyverse' });
    expect(parseRepo('team/teenyverse')).toEqual({ owner: 'team', repo: 'teenyverse' });
    const local = await makeApp();
    const withPr = (await local.get('/api/workspace')).data.tasks.find((x: { pr?: { merged: boolean } }) => x.pr && !x.pr.merged);
    const res = await local.post(`/api/tasks/${withPr.id}/merge`);
    expect(res.data).toMatchObject({ remote: false });
    expect((await local.post(`/api/tasks/${withPr.id}/merge`)).status).toBe(409);

    const calls: string[] = [];
    const fake = (async (url: string, init: RequestInit = {}) => {
      calls.push(`${init.method ?? 'GET'} ${url}`);
      return Response.json({ merged: true, sha: 'abc', message: 'Pull Request successfully merged' });
    }) as unknown as typeof fetch;
    const t = await makeApp({ fetch: fake, config: { env: { GITHUB_TOKEN: 'ghp_test' } } });
    const project = (await t.get('/api/workspace')).data.projects.find((p: { id: string }) => p.id === withPr.projectId);
    await t.put(`/api/collections/projects/${project.id}`, { ...project, repoUrl: 'https://github.com/team/teenyverse' });
    const merged = await t.post(`/api/tasks/${withPr.id}/merge`);
    expect(merged.data.remote).toBe(true);
    expect(calls).toContain(`PUT https://api.github.com/repos/team/teenyverse/pulls/${withPr.pr.number}/merge`);
    const task = (await t.get('/api/workspace')).data.tasks.find((x: { id: string }) => x.id === withPr.id);
    expect(task).toMatchObject({ status: 'Done', pr: { merged: true } });
  });

  it('refuses cross-site writes', async () => {
    const t = await makeApp();
    const res = await t.app.request('/api/projects/teenyverse/boards', {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'x' }),
    });
    expect(res.status).toBe(403);
    const ok = await t.app.request('/api/projects/teenyverse/boards', {
      method: 'POST',
      headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'x' }),
    });
    expect(ok.status).toBe(200);
  });
});

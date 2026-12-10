import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { applyPendingRestore, createBackup, encodeTar, packTarGz, stageRestore, unpackTarGz } from '../server/backup';
import { checkSecretsReadable, clearKeyCache, encryptSecret } from '../server/crypto';
import { parseCollectionEntity } from '../server/db/collectionSchemas';
import { providerCredentials } from '../server/db/schema';
import { upsert } from '../server/db/store';
import type { HumanChannel, HumanMessage } from '../src/types/strata';

function tmpDir(prefix = 'strata-m24-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('M24 platform: backup/restore, encryption UX, incremental child rows, typed collection writes', () => {
  it('round-trips tar+gzip archives with nested paths, binary data, and empty files', () => {
    const entries = [
      { name: 'manifest.json', data: Buffer.from('{"version":1}\n', 'utf8'), mode: 0o644 },
      { name: 'files/proj-1/nested/hello.txt', data: Buffer.from('hello strata', 'utf8'), mode: 0o644 },
      { name: 'files/proj-1/bin.dat', data: Buffer.from([0, 1, 2, 255, 128, 64, 0]), mode: 0o600 },
      { name: 'files/empty.txt', data: Buffer.alloc(0), mode: 0o644 },
    ];
    const archive = packTarGz(entries);
    const decoded = unpackTarGz(archive);
    expect(decoded.map((e) => e.name)).toEqual(entries.map((e) => e.name));
    for (let i = 0; i < entries.length; i++) {
      expect(decoded[i]!.data.equals(entries[i]!.data)).toBe(true);
    }
  });

  it('creates a consistent backup with manifest and restores it on next startup', async () => {
    const dirA = tmpDir('strata-bak-a-');
    const dirB = tmpDir('strata-bak-b-');
    try {
      const { ctx: ctxA } = await createApp({ config: { dataDir: dirA, runnerMode: 'local' }, seed: 'sample' });
      // Write a file in files/, floorplans/, and a secret key
      fs.mkdirSync(path.join(dirA, 'files', 'p1'), { recursive: true });
      fs.writeFileSync(path.join(dirA, 'files', 'p1', 'spec.txt'), 'backup payload');
      fs.mkdirSync(path.join(dirA, 'floorplans', 'p1'), { recursive: true });
      fs.writeFileSync(path.join(dirA, 'floorplans', 'p1', 'index.html'), '<h1>fp</h1>');
      encryptSecret('super-secret', dirA, '');

      // Without STRATA_SECRET_KEY, .secret.key is included
      const { archive, manifest } = await createBackup({
        db: ctxA.store.db,
        dataDir: dirA,
        dbUrl: ctxA.config.dbUrl,
        envSecret: '',
      });
      expect(manifest.version).toBe(1);
      expect(manifest.hasSecretKey).toBe(true);
      expect(manifest.files.some((f) => f.path === 'strata.db')).toBe(true);
      expect(manifest.files.some((f) => f.path === 'files/p1/spec.txt')).toBe(true);
      expect(manifest.files.some((f) => f.path === 'floorplans/p1/index.html')).toBe(true);
      expect(manifest.files.some((f) => f.path === '.secret.key')).toBe(true);

      // With STRATA_SECRET_KEY set, .secret.key is omitted
      const envBak = await createBackup({
        db: ctxA.store.db,
        dataDir: dirA,
        dbUrl: ctxA.config.dbUrl,
        envSecret: 'external-env-key',
      });
      expect(envBak.manifest.hasSecretKey).toBe(false);
      expect(envBak.manifest.files.some((f) => f.path === '.secret.key')).toBe(false);

      // Stage restore into dirB and open a fresh app (which applies pending restore before opening DB)
      const staged = stageRestore(archive, dirB);
      expect(staged.manifest.version).toBe(1);
      expect(fs.existsSync(path.join(dirB, 'restore-pending.json'))).toBe(true);

      const { ctx: ctxB } = await createApp({ config: { dataDir: dirB, runnerMode: 'local' }, seed: 'none' });
      expect(fs.existsSync(path.join(dirB, 'restore-pending.json'))).toBe(false);
      expect(fs.readFileSync(path.join(dirB, 'files', 'p1', 'spec.txt'), 'utf8')).toBe('backup payload');
      expect(fs.readFileSync(path.join(dirB, 'floorplans', 'p1', 'index.html'), 'utf8')).toBe('<h1>fp</h1>');
      expect(fs.existsSync(path.join(dirB, '.secret.key'))).toBe(true);
      const projects = await ctxB.store.all('projects');
      expect(projects.length).toBeGreaterThan(0);
    } finally {
      fs.rmSync(dirA, { recursive: true, force: true });
      fs.rmSync(dirB, { recursive: true, force: true });
    }
  });

  it('rejects invalid, corrupted, or malicious backup archives', () => {
    const dir = tmpDir('strata-bad-');
    try {
      // Not gzip
      expect(() => stageRestore(Buffer.from('not a gzip file'), dir)).toThrow(/Invalid gzip/i);

      // Corrupted tar checksum
      const rawTar = encodeTar([{ name: 'manifest.json', data: Buffer.from('{}') }]);
      rawTar[10] = (rawTar[10]! + 1) & 0xff;
      expect(() => unpackTarGz(Buffer.from(packTarGz([])))).not.toThrow();
      expect(() => stageRestore(Buffer.from(rawTar), dir)).toThrow();

      // Missing manifest.json
      const noManifest = packTarGz([{ name: 'strata.db', data: Buffer.from('SQLite format 3\0rest') }]);
      expect(() => stageRestore(noManifest, dir)).toThrow(/manifest\.json/i);

      // Bad SQLite header
      const badDb = packTarGz([
        { name: 'manifest.json', data: Buffer.from(JSON.stringify({ version: 1, createdAt: new Date().toISOString(), appVersion: '0.1.0', hasSecretKey: false, files: [] })) },
        { name: 'strata.db', data: Buffer.from('NOT_SQLITE_DATA_1234567890') },
      ]);
      expect(() => stageRestore(badDb, dir)).toThrow(/SQLite/i);

      // Path traversal attempt
      const traversal = packTarGz([
        { name: '../escape.txt', data: Buffer.from('evil') },
      ]);
      expect(() => stageRestore(traversal, dir)).toThrow(/Unsafe archive entry path/i);

      // Unexpected top-level file
      const unexpected = packTarGz([
        { name: 'manifest.json', data: Buffer.from(JSON.stringify({ version: 1, createdAt: new Date().toISOString(), appVersion: '0.1.0', hasSecretKey: false, files: [] })) },
        { name: 'strata.db', data: Buffer.from('SQLite format 3\0rest') },
        { name: 'evil.sh', data: Buffer.from('echo hi') },
      ]);
      expect(() => stageRestore(unexpected, dir)).toThrow(/Unexpected file/i);

      // applyPendingRestore returns false when nothing is staged
      expect(applyPendingRestore(dir, `file:${path.join(dir, 'strata.db')}`)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves GET /api/backup and POST /api/backup/restore for the owner and detects unreadable secrets', async () => {
    const dir = tmpDir('strata-routes-');
    try {
      const { app, ctx } = await createApp({ config: { dataDir: dir, runnerMode: 'local' }, seed: 'sample' });

      // Download backup via HTTP (local owner)
      const dl = await app.request('/api/backup');
      expect(dl.status).toBe(200);
      expect(dl.headers.get('content-type')).toContain('application/gzip');
      const buf = Buffer.from(await dl.arrayBuffer());
      const entries = unpackTarGz(buf);
      expect(entries.some((e) => e.name === 'manifest.json')).toBe(true);
      expect(entries.some((e) => e.name === 'strata.db')).toBe(true);

      // Stage restore via HTTP
      const restoreRes = await app.request('/api/backup/restore', {
        method: 'POST',
        body: new Uint8Array(buf),
        headers: { 'content-type': 'application/gzip' },
      });
      expect(restoreRes.status).toBe(200);
      const restoreJson = (await restoreRes.json()) as { ok: boolean; restartRequired: boolean };
      expect(restoreJson.ok).toBe(true);
      expect(restoreJson.restartRequired).toBe(true);

      // Encryption key readability check
      const encrypted = encryptSecret('sk-test-123', dir, 'original-key');
      await ctx.store.db.insert(providerCredentials).values({
        provider: 'claude',
        method: 'api-key',
        accessToken: encrypted,
        refreshToken: null,
        expiresAt: null,
        account: 'test',
        updatedAt: new Date().toISOString(),
      });
      expect(await checkSecretsReadable(ctx.store, dir, 'original-key')).toBe(true);
      clearKeyCache();
      expect(await checkSecretsReadable(ctx.store, dir, 'wrong-key')).toBe(false);

      // Session endpoint surfaces secretsUnreadable when key does not match
      const { app: appWrong } = await createApp({
        config: { dataDir: dir, runnerMode: 'local', env: { STRATA_SECRET_KEY: 'wrong-key' } },
        seed: 'none',
      });
      // Re-insert the secret encrypted under original-key after restore ran
      await ctx.store.db
        .insert(providerCredentials)
        .values({
          provider: 'codex',
          method: 'api-key',
          accessToken: encryptSecret('sk-other', dir, 'original-key'),
          refreshToken: null,
          expiresAt: null,
          account: 'test',
          updatedAt: new Date().toISOString(),
        })
        .onConflictDoNothing();
      // Fresh app reading same DB with wrong key
      const dir2 = tmpDir('strata-sess-');
      try {
        const { app: sessApp, ctx: sessCtx } = await createApp({
          config: { dataDir: dir2, runnerMode: 'local', env: { STRATA_SECRET_KEY: 'wrong-key' } },
          seed: 'none',
        });
        await sessCtx.store.setSetting('aiAccounts', [{ id: 'a1', secret: encryptSecret('sk-live', dir2, 'right-key') }]);
        clearKeyCache();
        const sessRes = await sessApp.request('/api/access/session');
        expect(sessRes.status).toBe(200);
        const sessJson = (await sessRes.json()) as { secretsUnreadable?: boolean };
        expect(sessJson.secretsUnreadable).toBe(true);
      } finally {
        fs.rmSync(dir2, { recursive: true, force: true });
      }
      void appWrong;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('preserves both messages on concurrent appendChild and updates in place with updateChild', async () => {
    const dir = tmpDir('strata-child-');
    try {
      const { ctx } = await createApp({ config: { dataDir: dir, runnerMode: 'local' }, seed: 'sample' });
      const ch: HumanChannel = {
        id: 'ch-concurrent',
        projectId: 'teenyverse',
        name: 'general',
        updatedAt: new Date().toISOString(),
        messages: [],
      };
      await ctx.store.apply([upsert('channels', ch)]);

      const m1: HumanMessage = {
        id: 'hm-1',
        role: 'human',
        senderName: 'Alice',
        timestamp: new Date().toISOString(),
        text: 'First concurrent message',
      };
      const m2: HumanMessage = {
        id: 'hm-2',
        role: 'human',
        senderName: 'Bob',
        timestamp: new Date().toISOString(),
        text: 'Second concurrent message',
      };

      await Promise.all([
        ctx.store.appendChild('channels', ch.id, 'messages', m1, { updatedAt: new Date().toISOString() }),
        ctx.store.appendChild('channels', ch.id, 'messages', m2, { updatedAt: new Date().toISOString() }),
      ]);

      const afterAppend = await ctx.store.get('channels', ch.id);
      expect(afterAppend?.messages.map((m) => m.id).sort()).toEqual(['hm-1', 'hm-2']);

      // Update m1 in place; m2 must remain untouched
      await ctx.store.updateChild('channels', ch.id, 'messages', 'hm-1', { ...m1, text: 'Edited first message' });
      const afterUpdate = await ctx.store.get('channels', ch.id);
      expect(afterUpdate?.messages.find((m) => m.id === 'hm-1')?.text).toBe('Edited first message');
      expect(afterUpdate?.messages.find((m) => m.id === 'hm-2')?.text).toBe('Second concurrent message');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates typed collection writes, strips unknown fields, and preserves CLIENT_IMMUTABLE fields', async () => {
    // Direct schema check
    const badTask = parseCollectionEntity('tasks', { id: 'T-1', projectId: 'p1', title: 'Bad', status: 'NotAStatus', assigneeId: 'a', description: '' });
    expect(badTask.ok).toBe(false);

    const goodNode = parseCollectionEntity('nodes', {
      id: 'n-1',
      projectId: 'p1',
      boardId: 'b1',
      title: 'Card',
      note: 'Details',
      kind: 'note',
      authorId: 'u1',
      x: 10,
      y: 20,
      votes: 1,
      milestone: 'M1',
      comments: [],
      injectedField: 'should-be-stripped',
    });
    expect(goodNode.ok).toBe(true);
    if (goodNode.ok) {
      expect('injectedField' in goodNode.data).toBe(false);
    }

    // End-to-end PUT /api/collections/:collection/:id
    const dir = tmpDir('strata-typed-');
    try {
      const { app, ctx } = await createApp({ config: { dataDir: dir, runnerMode: 'local' }, seed: 'sample' });
      const [task] = await ctx.store.all('tasks');
      expect(task).toBeDefined();

      // Invalid status rejected with 400
      const invalidRes = await app.request(`/api/collections/tasks/${task!.id}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...task, status: 'BogusStatus' }),
      });
      expect(invalidRes.status).toBe(400);

      // Unknown fields stripped on valid PUT
      const stripRes = await app.request(`/api/collections/tasks/${task!.id}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...task, title: 'Updated via typed PUT', extraMaliciousProp: 999 }),
      });
      expect(stripRes.status).toBe(200);
      const saved = await ctx.store.get('tasks', task!.id);
      expect(saved?.title).toBe('Updated via typed PUT');
      expect('extraMaliciousProp' in (saved ?? {})).toBe(false);

      // CLIENT_IMMUTABLE field (worktreePath on threads) preserved
      const [thread] = await ctx.store.allInternal('threads');
      expect(thread).toBeDefined();
      await ctx.store.apply([upsert('threads', { ...thread!, worktreePath: '/safe/worktree' })]);
      const threadPut = await app.request(`/api/collections/threads/${thread!.id}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...thread!, title: 'Renamed thread', worktreePath: '/evil/override' }),
      });
      expect(threadPut.status).toBe(200);
      const updatedThread = await ctx.store.get('threads', thread!.id);
      expect(updatedThread?.title).toBe('Renamed thread');
      expect(updatedThread?.worktreePath).toBe('/safe/worktree');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

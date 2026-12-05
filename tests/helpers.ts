import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp, type CreateOptions } from '../server/app';
import { settle } from '../server/context';
import { setSyncRoots } from '../server/integrations/mirror';
import { loadSample } from './fixtures/sample';

export async function makeApp(opts: CreateOptions & { sample?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-test-'));
  const { app, ctx } = await createApp({
    ...opts,
    config: {
      root: path.resolve(__dirname, '..'),
      dataDir: dir,
      dbUrl: `file:${path.join(dir, 'test.db').replace(/\\/g, '/')}`,
      runnerMode: 'local',
      publicUrl: 'http://localhost:5173',
      env: {},
      ...(opts.config ?? {}),
    },
    detectCli: opts.detectCli ?? (async () => ({ ok: false, version: '' })),
  });
  // Never pick up the real Google Drive or OneDrive folders of the machine running the tests.
  setSyncRoots(ctx, []);
  if (opts.sample !== false) await loadSample(ctx.store, 'jaime');
  const json = async (method: string, url: string, body?: unknown) => {
    const res = await app.request(url, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data: any; // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: res.status, data, res };
  };
  return {
    app,
    ctx,
    dir,
    get: (url: string) => json('GET', url),
    post: (url: string, body?: unknown) => json('POST', url, body ?? {}),
    put: (url: string, body: unknown) => json('PUT', url, body),
    del: (url: string) => json('DELETE', url),
    settle: () => settle(ctx),
  };
}

/* Owner-only workspace backup download and staged restore routes. */
import { Hono } from 'hono';
import type { AppContext } from '../context';
import { requireOwner } from '../access/routes';
import { createBackup, stageRestore } from '../backup';

const MAX_RESTORE_BYTES = 250 * 1024 * 1024; // 250 MB

export function backupRoutes(ctx: AppContext) {
  const app = new Hono();

  app.get('/backup', async (c) => {
    if (!requireOwner(c)) return c.json({ error: 'Only the owner can download a backup' }, 403);
    const { archive } = await createBackup({
      db: ctx.store.db,
      dataDir: ctx.config.dataDir,
      dbUrl: ctx.config.dbUrl,
      envSecret: ctx.config.env.STRATA_SECRET_KEY,
    });
    const stamp = new Date().toISOString().slice(0, 10);
    return new Response(new Uint8Array(archive), {
      headers: {
        'content-type': 'application/gzip',
        'content-disposition': `attachment; filename="strata-backup-${stamp}.tar.gz"`,
        'content-length': String(archive.length),
        'cache-control': 'no-store',
      },
    });
  });

  app.post('/backup/restore', async (c) => {
    if (!requireOwner(c)) return c.json({ error: 'Only the owner can restore a backup' }, 403);
    let archive: Buffer;
    const contentType = c.req.header('content-type') ?? '';
    if (contentType.includes('multipart/form-data')) {
      const form = await c.req.formData().catch(() => null);
      const file = form?.get('file');
      if (!(file instanceof File)) return c.json({ error: 'Upload a .tar.gz backup file' }, 400);
      if (file.size === 0 || file.size > MAX_RESTORE_BYTES) {
        return c.json({ error: 'Backup file is empty or exceeds the size limit' }, 400);
      }
      archive = Buffer.from(await file.arrayBuffer());
    } else {
      const raw = await c.req.arrayBuffer().catch(() => null);
      if (!raw || raw.byteLength === 0 || raw.byteLength > MAX_RESTORE_BYTES) {
        return c.json({ error: 'Send a valid .tar.gz backup archive' }, 400);
      }
      archive = Buffer.from(raw);
    }

    try {
      const { manifest } = stageRestore(archive, ctx.config.dataDir);
      return c.json({ ok: true, restartRequired: true, manifest });
    } catch (e) {
      return c.json({ error: (e as Error).message || 'Invalid backup archive' }, 400);
    }
  });

  return app;
}

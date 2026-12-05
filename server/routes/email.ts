import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { requireOwner } from '../access/routes';
import type { AppContext } from '../context';
import { clearMailSettings, mailSettings, saveMailSettings, sendMail } from '../integrations/mail';

/** SMTP settings for invite emails. The owner sets them up; the password is never sent back. */
export function emailRoutes(ctx: AppContext) {
  const app = new Hono();
  const denied = (c: Context) => (requireOwner(c) ? null : c.json({ error: 'Only the workspace owner can change email settings' }, 403));

  app.get('/settings/email', async (c) => {
    const s = await mailSettings(ctx);
    if (!s) return c.json({ configured: false });
    return c.json({ configured: true, source: s.source, host: s.host, port: s.port, user: s.user, from: s.from, hasPassword: !!s.pass });
  });

  app.put('/settings/email', async (c) => {
    const no = denied(c);
    if (no) return no;
    const current = await mailSettings(ctx);
    if (current?.source === 'env') return c.json({ error: 'Email is set in the server .env file. Change it there.' }, 409);
    const body = z
      .object({
        host: z.string().trim().min(1).max(200),
        port: z.coerce.number().int().min(1).max(65535),
        user: z.string().trim().max(200).default(''),
        pass: z.string().max(500).optional(),
        from: z.string().trim().max(200).default(''),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Enter the SMTP server and port' }, 400);
    // Leaving the password blank keeps the saved one.
    const settings = { ...body.data, pass: body.data.pass || current?.pass || '' };
    try {
      await saveMailSettings(ctx, settings);
    } catch (e) {
      return c.json({ error: `The mail server refused the connection: ${(e as Error).message}` }, 400);
    }
    return c.json({ ok: true });
  });

  app.delete('/settings/email', async (c) => {
    const no = denied(c);
    if (no) return no;
    await clearMailSettings(ctx);
    return c.json({ ok: true });
  });

  app.post('/settings/email/test', async (c) => {
    const no = denied(c);
    if (no) return no;
    const body = z.object({ to: z.email().max(200) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Enter a valid email address' }, 400);
    try {
      await sendMail(ctx, { to: body.data.to, subject: 'Strata test email', text: 'Email from Strata works.', html: '<p>Email from Strata works.</p>' });
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400);
    }
    return c.json({ ok: true });
  });

  return app;
}

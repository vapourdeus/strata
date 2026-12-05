import { describe, expect, it } from 'vitest';
import { setMailTransportFactory } from '../server/integrations/mail';
import { makeApp } from './helpers';

type T = Awaited<ReturnType<typeof makeApp>>;
const LAN = '192.168.1.20:8790';

/** Request with an explicit Host header and optional session cookie. */
async function req(t: T, method: string, url: string, opts: { host?: string; cookie?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { host: opts.host ?? LAN };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await t.app.request(url, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as any, cookie: res.headers.get('set-cookie')?.split(';')[0] }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

async function teamWithOwner(opts: Parameters<typeof makeApp>[0] = {}) {
  const t = await makeApp(opts);
  const claim = await req(t, 'POST', '/api/access/claim', { host: 'localhost:5173', body: { name: 'Ana Owner', email: 'ana@example.com', password: 'correct horse' } });
  const owner = claim.cookie!;
  expect((await req(t, 'POST', '/api/access/mode', { host: 'localhost:5173', cookie: owner, body: { mode: 'team' } })).status).toBe(200);
  return { t, owner };
}

describe('email invites', () => {
  const sent: { to: string; subject: string; text: string; from: string }[] = [];
  let failWith: string | null = null;
  let verified = 0;
  setMailTransportFactory((s) => ({
    verify: async () => {
      if (s.host === 'bad.example.com') throw new Error('connect ECONNREFUSED');
      verified++;
    },
    sendMail: async (m) => {
      if (failWith) throw new Error(failWith);
      sent.push(m);
    },
  }));

  it('lets the owner set up SMTP, hides the password, and emails invite links', async () => {
    const { t, owner } = await teamWithOwner();
    const invite = (body: unknown) => req(t, 'POST', '/api/access/invites', { cookie: owner, body });
    expect((await req(t, 'GET', '/api/settings/email', { cookie: owner })).data).toEqual({ configured: false });
    expect((await invite({ email: 'sam@example.com', base: 'https://team.example.com' })).status).toBe(409);

    const put = (body: unknown) => req(t, 'PUT', '/api/settings/email', { cookie: owner, body });
    expect((await put({ host: 'bad.example.com', port: 587 })).status).toBe(400);
    expect((await put({ host: 'smtp.example.com', port: 587, user: 'ana@example.com', pass: 'secret', from: 'Strata <ana@example.com>' })).status).toBe(200);
    expect(verified).toBe(1);
    const status = (await req(t, 'GET', '/api/settings/email', { cookie: owner })).data;
    expect(status).toMatchObject({ configured: true, source: 'app', host: 'smtp.example.com', hasPassword: true });
    expect(JSON.stringify(status)).not.toContain('secret');
    // Saving again without a password keeps the stored one.
    await put({ host: 'smtp.example.com', port: 465, user: 'ana@example.com', from: 'Strata <ana@example.com>' });
    expect((await req(t, 'GET', '/api/settings/email', { cookie: owner })).data).toMatchObject({ port: 465, hasPassword: true });

    const ok = await invite({ email: 'sam@example.com', base: 'https://team.example.com/' });
    expect(ok.data).toMatchObject({ sent: true });
    expect(sent.at(-1)).toMatchObject({ to: 'sam@example.com', subject: 'Ana Owner invited you to Strata', from: 'Strata <ana@example.com>' });
    expect(sent.at(-1)!.text).toContain(`https://team.example.com/invite/${ok.data.token}`);
    expect((await req(t, 'GET', `/api/access/invite-info?token=${ok.data.token}`)).data).toMatchObject({ valid: true });

    expect((await invite({ email: 'not-an-email', base: 'https://team.example.com' })).status).toBe(400);
    expect((await invite({ email: 'kim@example.com', base: 'javascript:alert(1)' })).status).toBe(400);
    failWith = 'mailbox full';
    expect((await invite({ email: 'kim@example.com', base: 'https://team.example.com' })).data).toMatchObject({ sent: false, sendError: 'mailbox full' });
    failWith = null;

    expect((await req(t, 'POST', '/api/settings/email/test', { cookie: owner, body: { to: 'ana@example.com' } })).status).toBe(200);
    expect(sent.at(-1)).toMatchObject({ to: 'ana@example.com', subject: 'Strata test email' });
  });

  it('keeps email settings owner only and respects .env', async () => {
    const { t, owner } = await teamWithOwner();
    const token = (await req(t, 'POST', '/api/access/invites', { cookie: owner, body: {} })).data.token;
    const member = (await req(t, 'POST', '/api/access/join', { body: { token, name: 'Ben Builder', email: 'ben@example.com', password: 'another pass' } })).cookie!;
    expect((await req(t, 'PUT', '/api/settings/email', { cookie: member, body: { host: 'smtp.example.com', port: 587 } })).status).toBe(403);
    expect((await req(t, 'POST', '/api/settings/email/test', { cookie: member, body: { to: 'ben@example.com' } })).status).toBe(403);

    const env = await teamWithOwner({ config: { env: { SMTP_HOST: 'smtp.env.example', SMTP_USER: 'ops@example.com', SMTP_PASS: 'x' } } });
    expect((await req(env.t, 'GET', '/api/settings/email', { cookie: env.owner })).data).toMatchObject({ configured: true, source: 'env', from: 'ops@example.com' });
    expect((await req(env.t, 'PUT', '/api/settings/email', { cookie: env.owner, body: { host: 'other', port: 587 } })).status).toBe(409);
  });
});

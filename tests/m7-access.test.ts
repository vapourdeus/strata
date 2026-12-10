import { describe, expect, it } from 'vitest';
import { users } from '../server/db/schema';
import { isFromThisComputer } from '../server/access/routes';
import { makeApp } from './helpers';

type T = Awaited<ReturnType<typeof makeApp>>;

/** Request with an explicit Host header and optional session cookie. */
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

async function teamWithOwner() {
  const t = await makeApp();
  const claim = await req(t, 'POST', '/api/access/claim', { body: OWNER });
  expect(claim.status).toBe(200);
  const owner = claim.cookie!;
  expect((await req(t, 'POST', '/api/access/mode', { cookie: owner, body: { mode: 'team' } })).status).toBe(200);
  // Teammates open Strata at a LAN address in these tests.
  await t.ctx.store.setSetting('publicUrl', `http://${LAN}`);
  await t.ctx.store.setSetting('reach', 'server');
  return { t, owner };
}

describe('access modes, accounts and invites', () => {
  it('treats only loopback peers with a localhost Host as this computer', () => {
    expect(isFromThisComputer('127.0.0.1', 'localhost:5173')).toBe(true);
    expect(isFromThisComputer('::1', '127.0.0.1:8787')).toBe(true);
    expect(isFromThisComputer('127.0.0.1', 'quiet-river.trycloudflare.com')).toBe(false);
    expect(isFromThisComputer('192.168.1.7', 'localhost:8787')).toBe(false);
  });

  it('before the first account exists only this computer opens Strata, then everyone signs in', async () => {
    const t = await makeApp();
    expect((await req(t, 'GET', '/api/workspace')).status).toBe(200);
    const away = await req(t, 'GET', '/api/workspace', { host: LAN });
    expect(away.status).toBe(403);
    expect(away.data.code).toBe('setup');
    const claim = await req(t, 'POST', '/api/access/claim', { body: OWNER });
    expect((await req(t, 'GET', '/api/access/session', { cookie: claim.cookie })).data).toMatchObject({ mode: 'local', needsSetup: true });
    // Solo still asks for sign-in, on this computer too.
    expect((await req(t, 'GET', '/api/workspace')).status).toBe(401);
    expect((await req(t, 'GET', '/api/workspace', { cookie: claim.cookie })).status).toBe(200);
  });

  it('lets this computer claim ownership once and stores only a password hash', async () => {
    const t = await makeApp();
    expect((await req(t, 'GET', '/api/access/session')).data).toMatchObject({ hasOwner: false, canClaimHere: true });
    const claim = await req(t, 'POST', '/api/access/claim', { body: OWNER });
    expect(claim.status).toBe(200);
    expect(claim.cookie).toMatch(/^strata_session=/);
    expect(claim.data.user).toMatchObject({ name: 'Ana Owner', role: 'owner' });
    expect((await req(t, 'POST', '/api/access/claim', { body: { ...OWNER, email: 'b@example.com' } })).status).toBe(409);
    const [row] = await t.ctx.store.db.select().from(users);
    expect(row!.passwordHash).toMatch(/^scrypt\$/);
    expect(row!.passwordHash).not.toContain('correct horse');
  });

  it('requires the claim code from the server log to claim from another device', async () => {
    const t = await makeApp();
    expect((await req(t, 'POST', '/api/access/claim', { host: LAN, body: OWNER })).status).toBe(403);
    const code = await t.ctx.access.ensureClaimCode();
    expect((await req(t, 'POST', '/api/access/claim', { host: LAN, body: { ...OWNER, code: 'wrong-code-123' } })).status).toBe(403);
    expect((await req(t, 'POST', '/api/access/claim', { host: LAN, body: { ...OWNER, code } })).status).toBe(200);
  });

  it('Team mode needs an owner and then requires sign-in from any address', async () => {
    const t = await makeApp();
    expect((await req(t, 'POST', '/api/access/mode', { body: { mode: 'team' } })).status).toBe(409);
    const { t: team, owner } = await teamWithOwner();
    expect((await req(team, 'GET', '/api/workspace', { host: LAN })).status).toBe(401);
    expect((await req(team, 'GET', '/api/workspace')).status).toBe(401);
    expect((await req(team, 'GET', '/api/workspace', { host: LAN, cookie: owner })).status).toBe(200);
    expect((await req(team, 'GET', '/floorplans/teenyverse/index.html', { host: LAN })).status).toBe(401);
    // Health and the bearer-key feedback API stay open.
    expect((await req(team, 'GET', '/api/health', { host: LAN })).status).toBe(200);
    expect((await req(team, 'POST', '/v2/reporting-api/feedback', { host: LAN, body: {} })).status).toBe(401);
  });

  it('turns a one-time invite into a member account', async () => {
    const { t, owner } = await teamWithOwner();
    const invite = await req(t, 'POST', '/api/access/invites', { host: LAN, cookie: owner, body: { role: 'member' } });
    expect(invite.status).toBe(200);
    const token = invite.data.token as string;
    expect(invite.data.link).toBe(`http://${LAN}/invite/${token}`);
    expect((await req(t, 'GET', `/api/access/invite-info?token=${token}`, { host: LAN })).data).toMatchObject({ valid: true, invitedBy: 'Ana Owner' });

    const join = await req(t, 'POST', '/api/access/join', { host: LAN, body: { token, name: 'Ben Builder', email: 'ben@example.com', password: 'another pass' } });
    expect(join.status).toBe(200);
    expect(join.data.user).toMatchObject({ role: 'member', name: 'Ben Builder' });
    const member = join.cookie!;
    const ws = await req(t, 'GET', '/api/workspace', { host: LAN, cookie: member });
    expect(ws.status).toBe(200);
    expect(ws.data.members.some((m: { name: string }) => m.name === 'Ben Builder')).toBe(true);

    expect((await req(t, 'POST', '/api/access/join', { host: LAN, body: { token, name: 'Eve', email: 'eve@example.com', password: 'eve password' } })).status).toBe(410);
    expect((await req(t, 'POST', '/api/access/invites', { host: LAN, cookie: member, body: {} })).status).toBe(403);
    expect((await req(t, 'POST', '/api/access/mode', { host: LAN, cookie: member, body: { mode: 'local' } })).status).toBe(403);
  });

  it('lets people sign up only after the owner opens sign-up', async () => {
    const { t, owner } = await teamWithOwner();
    const ben = { name: 'Ben Builder', email: 'ben@example.com', password: 'another pass' };
    expect((await req(t, 'POST', '/api/access/signup', { host: LAN, body: ben })).status).toBe(403);
    expect((await req(t, 'GET', '/api/access/session', { host: LAN })).data.openSignup).toBe(false);

    const set = await req(t, 'POST', '/api/access/signup-setting', { host: LAN, cookie: owner, body: { open: true } });
    expect(set.data.openSignup).toBe(true);
    expect((await req(t, 'GET', '/api/access/session', { host: LAN })).data.openSignup).toBe(true);

    const signup = await req(t, 'POST', '/api/access/signup', { host: LAN, body: ben });
    expect(signup.status).toBe(200);
    expect(signup.data.user).toMatchObject({ role: 'member', name: 'Ben Builder' });
    expect((await req(t, 'GET', '/api/workspace', { host: LAN, cookie: signup.cookie })).status).toBe(200);
    expect((await req(t, 'POST', '/api/access/signup', { host: LAN, body: ben })).status).toBe(409);
    expect((await req(t, 'POST', '/api/access/signup-setting', { host: LAN, cookie: signup.cookie, body: { open: false } })).status).toBe(403);
  });

  it('signs in with email and password, and signs out', async () => {
    const { t } = await teamWithOwner();
    expect((await req(t, 'POST', '/api/access/login', { host: LAN, body: { email: OWNER.email, password: 'nope nope' } })).status).toBe(401);
    const login = await req(t, 'POST', '/api/access/login', { host: LAN, body: { email: 'ANA@example.com', password: OWNER.password } });
    expect(login.status).toBe(200);
    expect((await req(t, 'GET', '/api/workspace', { host: LAN, cookie: login.cookie })).status).toBe(200);
    await req(t, 'POST', '/api/access/logout', { host: LAN, cookie: login.cookie });
    expect((await req(t, 'GET', '/api/workspace', { host: LAN, cookie: login.cookie })).status).toBe(401);
  });

  it('keeps Public mode for servers and honours STRATA_MODE', async () => {
    const { t, owner } = await teamWithOwner();
    expect((await req(t, 'POST', '/api/access/mode', { cookie: owner, body: { mode: 'public' } })).status).toBe(400);
    const server = await makeApp({ config: { env: { STRATA_MODE: 'public' } } });
    expect((await req(server, 'GET', '/api/access/session')).data).toMatchObject({ mode: 'public', modeLocked: true, hasOwner: false });
    expect((await req(server, 'GET', '/api/workspace', { host: LAN })).status).toBe(403);
  });

  it('refuses to share while in Just me mode', async () => {
    const t = await makeApp();
    expect((await req(t, 'POST', '/api/access/share/lan/start')).status).toBe(409);
  });
});

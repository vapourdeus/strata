import type { IncomingMessage } from 'node:http';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { AccessError, SESSION_COOKIE, type AccessService, type UserView } from './service';
import { inviteMail, mailSettings, sendMail, type MailContext } from '../integrations/mail';
import { actingMember, type Actor } from './acting';
import { shareInstallHints, type ShareService } from './share';

const LOOPBACK_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const hostname = (host: string | undefined) => (host ?? '').toLowerCase().replace(/:\d+$/, '');

/**
 * A request counts as "from this computer" only when the TCP peer is loopback and the Host header
 * names localhost. Tunnels and the Wi-Fi forwarder also connect over loopback, but they carry the
 * public host name, so they never pass as local.
 */
export function isFromThisComputer(peer: string | undefined, host: string | undefined): boolean {
  const peerOk = peer === undefined || LOOPBACK_ADDRS.has(peer);
  return peerOk && LOOPBACK_HOSTS.has(hostname(host));
}

export function cookieValue(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

type Who = { local: boolean; user?: UserView; mode: Awaited<ReturnType<AccessService['mode']>> };

/** Decide whether a raw request (HTTP or WebSocket upgrade) may use the workspace. */
export async function authorize(access: AccessService, req: { peer?: string; host?: string; cookie?: string }): Promise<{ ok: true; who: Who } | { ok: false; status: 401 | 403; code: string; error: string }> {
  const mode = await access.mode();
  const local = isFromThisComputer(req.peer, req.host);
  const user = await access.userForSession(cookieValue(req.cookie, SESSION_COOKIE));
  if (mode === 'local') {
    if (!local) return { ok: false, status: 403, code: 'local-only', error: 'This workspace is set to Just me and only opens on the computer it runs on.' };
    return { ok: true, who: { local, user, mode } };
  }
  if (!user) return { ok: false, status: 401, code: 'signin', error: 'Sign in to continue' };
  return { ok: true, who: { local, user, mode } };
}

export const peerOf = (c: Context): string | undefined => (c.env as { incoming?: IncomingMessage } | undefined)?.incoming?.socket?.remoteAddress;
/** Host header, or the URL host for in-process requests that carry none. */
export const hostOf = (c: Context): string => c.req.header('host') ?? new URL(c.req.url).host;
export const peerOfReq = (req: IncomingMessage) => req.socket?.remoteAddress;

const OPEN = [/^\/api\/health$/, /^\/api\/access\/(session|login|logout|claim|join)$/, /^\/api\/access\/invite-info$/, /^\/v2\//];

/** Guard for /api and /floorplans. The access routes themselves are open so people can sign in. */
export function accessGuard(access: AccessService): MiddlewareHandler {
  return async (c, next) => {
    if (OPEN.some((r) => r.test(c.req.path))) return next();
    const res = await authorize(access, { peer: peerOf(c), host: hostOf(c), cookie: c.req.header('cookie') });
    if (!res.ok) return c.json({ error: res.error, code: res.code }, res.status);
    c.set('who' as never, res.who as never);
    const actor = actorOf(res.who);
    return actor ? actingMember.run(actor, () => next()) : next();
  };
}

/** Signed-in people act as themselves; in Just me mode the person at this computer is the owner. */
function actorOf(w: Who): Actor | undefined {
  if (w.user) return { id: w.user.memberId, isOwner: w.user.role === 'owner' };
  if (w.mode === 'local' && w.local) return { id: 'local', isOwner: true };
  return undefined;
}

const who = (c: Context) => c.get('who' as never) as Who;

export function requireOwner(c: Context): UserView | null {
  const w = who(c);
  if (w.user?.role === 'owner') return w.user;
  // In Just me mode the person at this computer manages the workspace.
  if (w.mode === 'local' && w.local) return w.user ?? ({ id: 'local', role: 'owner' } as UserView);
  return null;
}

const secureRequest = (c: Context) => c.req.header('x-forwarded-proto') === 'https' || new URL(c.req.url).protocol === 'https:';

async function signIn(c: Context, access: AccessService, user: UserView) {
  const { token, maxAge } = await access.startSession(user.id);
  setCookie(c, SESSION_COOKIE, token, { httpOnly: true, sameSite: 'Lax', path: '/', maxAge, secure: secureRequest(c) });
}

export function accessRoutes(access: AccessService, share: ShareService, onModeChange: (mode: string) => Promise<void> = async () => undefined, mail?: MailContext) {
  const app = new Hono();

  app.onError((err, c) => {
    if (err instanceof AccessError) return c.json({ error: err.message }, err.status);
    throw err;
  });

  app.get('/session', async (c) => {
    const mode = await access.mode();
    const local = isFromThisComputer(peerOf(c), hostOf(c));
    const user = await access.userForSession(getCookie(c, SESSION_COOKIE));
    const owner = await access.owner();
    return c.json({
      mode,
      modeLocked: access.modeLocked,
      local,
      user: user ?? null,
      hasOwner: !!owner,
      // Without an owner, the person at this computer can claim directly; anyone else needs the claim code.
      canClaimHere: !owner && local,
      blocked: mode === 'local' && !local,
    });
  });

  app.post('/claim', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, string>;
    const local = isFromThisComputer(peerOf(c), hostOf(c));
    const user = await access.claim(body, local);
    await signIn(c, access, user);
    return c.json({ user });
  });

  app.post('/login', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, string>;
    const user = await access.login(body.email ?? '', body.password ?? '', peerOf(c) ?? 'local');
    await signIn(c, access, user);
    return c.json({ user });
  });

  app.post('/logout', async (c) => {
    await access.endSession(getCookie(c, SESSION_COOKIE));
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  app.get('/invite-info', async (c) => c.json(await access.inviteInfo(c.req.query('token') ?? '')));

  app.post('/join', async (c) => {
    if ((await access.mode()) === 'local') return c.json({ error: 'This workspace is set to Just me. Ask the owner to switch it to Team.' }, 403);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, string>;
    const user = await access.acceptInvite(body.token ?? '', body);
    await signIn(c, access, user);
    return c.json({ user });
  });

  // Everything below runs behind accessGuard.
  app.get('/members', async (c) => c.json({ users: await access.listUsers(), invites: requireOwner(c) ? await access.listInvites() : [] }));

  app.post('/mode', async (c) => {
    if (!requireOwner(c)) return c.json({ error: 'Only the owner can change who can open this workspace' }, 403);
    const { mode } = (await c.req.json().catch(() => ({}))) as { mode?: 'local' | 'team' | 'public' };
    if (mode !== 'local' && mode !== 'team' && mode !== 'public') return c.json({ error: 'Unknown mode' }, 400);
    await access.setMode(mode);
    await onModeChange(mode);
    if (mode === 'local') await share.stopAll();
    return c.json({ mode });
  });

  app.post('/invites', async (c) => {
    const owner = requireOwner(c);
    if (!owner || owner.id === 'local') return c.json({ error: 'Only the owner can invite people' }, 403);
    const { role, email, base } = (await c.req.json().catch(() => ({}))) as { role?: 'member' | 'owner'; email?: string; base?: string };
    // With an email address the server sends the link itself. `base` is the address the owner
    // picked in Share (Wi-Fi, Tailscale or a tunnel), since only the browser knows which one.
    if (email !== undefined) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return c.json({ error: 'Enter a valid email address' }, 400);
      if (!/^https?:\/\/[^\s/]+\/?$/.test(base ?? '')) return c.json({ error: 'Choose the address people should open' }, 400);
      if (!mail || !(await mailSettings(mail))) return c.json({ error: 'Set up email first' }, 409);
    }
    const invite = await access.createInvite(owner.id, role ?? 'member');
    let sent = false;
    let sendError: string | undefined;
    if (email && mail) {
      try {
        await sendMail(mail, inviteMail(email, owner.name, `${base!.replace(/\/$/, '')}/invite/${invite.token}`));
        sent = true;
      } catch (e) {
        sendError = (e as Error).message;
      }
    }
    return c.json({ ...invite, sent, sendError, invites: await access.listInvites() });
  });

  app.delete('/invites/:id', async (c) => {
    if (!requireOwner(c)) return c.json({ error: 'Only the owner can revoke invites' }, 403);
    await access.revokeInvite(c.req.param('id'));
    return c.json({ invites: await access.listInvites() });
  });

  app.delete('/users/:id', async (c) => {
    const owner = requireOwner(c);
    if (!owner || owner.id === 'local') return c.json({ error: 'Only the owner can remove people' }, 403);
    await access.removeUser(c.req.param('id'), owner);
    return c.json({ users: await access.listUsers() });
  });

  app.get('/share', async (c) => c.json({ ...(await share.status()), installHints: shareInstallHints }));

  app.post('/share/:route/:action', async (c) => {
    if (!requireOwner(c)) return c.json({ error: 'Only the owner can share this workspace' }, 403);
    const route = c.req.param('route');
    const action = c.req.param('action');
    if (action === 'start' && (await access.mode()) === 'local') return c.json({ error: 'Switch to Team before sharing' }, 409);
    try {
      if (action === 'start') {
        await share.ensureWebBuild();
        if (route === 'lan') await share.startLan();
        else if (route === 'tailscale') await share.startTailscale();
        else if (route === 'cloudflare') await share.startCloudflare();
        else return c.json({ error: 'Unknown share route' }, 400);
      } else if (action === 'stop') {
        if (route === 'lan') share.stopLan();
        else if (route === 'tailscale') await share.stopTailscale();
        else if (route === 'cloudflare') share.stopCloudflare();
        else return c.json({ error: 'Unknown share route' }, 400);
      } else return c.json({ error: 'Unknown action' }, 400);
    } catch (e) {
      return c.json({ error: (e as Error).message, ...(await share.status()) }, 502);
    }
    return c.json({ ...(await share.status()), installHints: shareInstallHints });
  });

  return app;
}

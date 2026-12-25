import { z } from 'zod';
import { inviteEmail, PRESETS, type MailService } from './mail';
import { actingMember } from '../runners/accounts';
import type { IncomingMessage } from 'node:http';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { AccessError, SESSION_COOKIE, type AccessService, type Role, type UserView } from './service';
import { recordAudit } from '../audit';
import { shareInstallHints, type ShareService } from './share';
import type { AddressService, Reach } from './address';
import type { Store } from '../db/store';
import type { Hub } from '../events';
import { checkSecretsReadable } from '../crypto';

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
  // Until someone creates the owner account, only this computer may open Strata, to create it.
  if (!(await access.owner())) {
    if (!local) return { ok: false, status: 403, code: 'setup', error: 'This Strata is not set up yet. Open it on the computer it runs on to create the first account.' };
    return { ok: true, who: { local, user, mode } };
  }
  // After that everyone signs in, solo or team.
  if (!user) return { ok: false, status: 401, code: 'signin', error: 'Sign in to continue' };
  return { ok: true, who: { local, user, mode } };
}

export const peerOf = (c: Context): string | undefined => (c.env as { incoming?: IncomingMessage } | undefined)?.incoming?.socket?.remoteAddress;
/** Host header, or the URL host for in-process requests that carry none. */
export const hostOf = (c: Context): string => c.req.header('host') ?? new URL(c.req.url).host;
export const peerOfReq = (req: IncomingMessage) => req.socket?.remoteAddress;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const OPEN = [/^\/api\/health$/, /^\/api\/access\/(session|login|logout|claim|join|signup)$/, /^\/api\/access\/invite-info$/, /^\/v2\//];

/** Guard for /api and /floorplans. The access routes themselves are open so people can sign in. */
export function accessGuard(access: AccessService): MiddlewareHandler {
  return async (c, next) => {
    if (OPEN.some((r) => r.test(c.req.path))) return next();
    const res = await authorize(access, { peer: peerOf(c), host: hostOf(c), cookie: c.req.header('cookie') });
    if (!res.ok) return c.json({ error: res.error, code: res.code }, res.status);
    c.set('who' as never, res.who as never);
    // Viewers and guests are read-only except for logout, their own inbox prefs, and their own inbox read-state.
    if (res.who.user && (res.who.user.role === 'viewer' || res.who.user.role === 'guest')) {
      const method = c.req.method.toUpperCase();
      if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && c.req.path.startsWith('/api/')) {
        const reqPath = c.req.path;
        let allowed = reqPath === '/api/inbox/prefs' || reqPath === '/api/access/logout';
        if (!allowed && method === 'PUT' && /^\/api\/collections\/inbox\/[^/]+$/.test(reqPath)) {
          const body = (await c.req.raw.clone().json().catch(() => null)) as { recipientId?: string } | null;
          if (body && body.recipientId === res.who.user.memberId) {
            allowed = true;
          }
        }
        if (!allowed) {
          return c.json({ error: 'View-only access. You cannot make changes.' }, 403);
        }
      }
    }
    // Runs started by this request use this person's own AI accounts first.
    return actingMember.run(res.who.user?.memberId, () => next());
  };
}

const who = (c: Context) => c.get('who' as never) as Who;

export function requireOwner(c: Context): UserView | null {
  const w = who(c);
  if (w.user?.role === 'owner') return w.user;
  // Before anyone has an account, the person at this computer sets things up.
  if (!w.user && w.local) return { id: 'local', role: 'owner' } as UserView;
  return null;
}

const secureRequest = (c: Context) => c.req.header('x-forwarded-proto') === 'https' || new URL(c.req.url).protocol === 'https:';

async function signIn(c: Context, access: AccessService, user: UserView) {
  const { token, maxAge } = await access.startSession(user.id);
  setCookie(c, SESSION_COOKIE, token, { httpOnly: true, sameSite: 'Lax', path: '/', maxAge, secure: secureRequest(c) });
}

export function accessRoutes(
  access: AccessService,
  share: ShareService,
  onModeChange: (mode: string) => Promise<void> = async () => undefined,
  address?: AddressService,
  store?: Store,
  mail?: MailService,
  hub?: Hub,
  secretCheck?: { dataDir: string; envSecret?: string }
) {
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
    const setupDone = (await store?.getSetting<boolean>('setupDone')) ?? false;
    const addr = address ? await address.info() : null;
    const isOwnerOrLocal = user?.role === 'owner' || (!owner && local);
    const secretsUnreadable =
      store && secretCheck && isOwnerOrLocal
        ? !(await checkSecretsReadable(store, secretCheck.dataDir, secretCheck.envSecret))
        : false;
    return c.json({
      mode,
      modeLocked: access.modeLocked,
      local,
      user: user ?? null,
      hasOwner: !!owner,
      openSignup: await access.openSignup(),
      // Without an owner, the person at this computer can claim directly; anyone else needs the claim code.
      canClaimHere: !owner && local,
      blocked: false,
      // The owner has not finished onboarding yet.
      needsSetup: !!owner && !setupDone,
      workspaceName: (await store?.getSetting<string>('workspaceName')) ?? '',
      address: addr ? { url: addr.url, isLocal: addr.isLocal, locked: addr.locked, reach: addr.reach } : null,
      ...(secretsUnreadable ? { secretsUnreadable: true } : {}),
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
    if (store) await recordAudit(store, { actorId: user.memberId, actorName: user.name, action: 'auth.login', entityId: user.id }).catch(() => undefined);
    return c.json({ user });
  });

  app.post('/logout', async (c) => {
    const cookie = getCookie(c, SESSION_COOKIE);
    const user = await access.userForSession(cookie);
    await access.endSession(cookie);
    if (user) {
      hub?.disconnectUser(user.id);
      if (store) await recordAudit(store, { actorId: user.memberId, actorName: user.name, action: 'auth.logout', entityId: user.id }).catch(() => undefined);
    }
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  app.get('/invite-info', async (c) => c.json(await access.inviteInfo(c.req.query('token') ?? '')));

  app.post('/join', async (c) => {
    if ((await access.mode()) === 'local') return c.json({ error: 'This workspace is set to Solo. Ask the owner to switch it to Team in Settings.' }, 403);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, string>;
    const user = await access.acceptInvite(body.token ?? '', body);
    await signIn(c, access, user);
    if (store) await recordAudit(store, { actorId: user.memberId, actorName: user.name, action: 'auth.invite.accepted', entityId: user.id, detail: `role:${user.role}` }).catch(() => undefined);
    return c.json({ user });
  });

  app.post('/signup', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, string>;
    const user = await access.signup(body);
    await signIn(c, access, user);
    return c.json({ user });
  });

  // Everything below runs behind accessGuard.
  app.post('/signup-setting', async (c) => {
    const owner = requireOwner(c);
    if (!owner || owner.id === 'local') return c.json({ error: 'Only the owner can change sign-up' }, 403);
    const { open } = (await c.req.json().catch(() => ({}))) as { open?: unknown };
    await store?.setSetting('openSignup', open === true);
    return c.json({ openSignup: await access.openSignup() });
  });
  app.get('/members', async (c) => c.json({ users: await access.listUsers(), invites: requireOwner(c) ? await access.listInvites() : [] }));

  app.post('/mode', async (c) => {
    const owner = requireOwner(c);
    if (!owner) return c.json({ error: 'Only the owner can change who can open this workspace' }, 403);
    const { mode } = (await c.req.json().catch(() => ({}))) as { mode?: 'local' | 'team' | 'public' };
    if (mode !== 'local' && mode !== 'team' && mode !== 'public') return c.json({ error: 'Unknown mode' }, 400);
    await access.setMode(mode);
    await onModeChange(mode);
    if (mode === 'local') await share.stopAll();
    if (store) await recordAudit(store, { actorId: owner.memberId ?? owner.id, actorName: owner.name ?? 'Owner', action: 'auth.mode.changed', detail: `mode:${mode}` }).catch(() => undefined);
    return c.json({ mode });
  });

  app.post('/invites', async (c) => {
    const owner = requireOwner(c);
    if (!owner || owner.id === 'local') return c.json({ error: 'Only the owner can invite people' }, 403);
    if ((await access.mode()) === 'local') return c.json({ error: 'Switch to Team in Settings to invite people', code: 'solo' }, 409);
    const addr = address ? await address.info() : null;
    // A localhost link opens nothing on anyone else's computer, so say so instead of failing quietly.
    if (addr?.isLocal) {
      return c.json({ error: `Invite links would point at ${addr.url}, which only opens on this computer. Set where your team opens Strata in Settings first.`, code: 'address-local' }, 409);
    }
    const { role, email } = (await c.req.json().catch(() => ({}))) as { role?: Role; email?: string };
    if (email !== undefined && !EMAIL_RE.test(email)) return c.json({ error: 'That email address does not look right' }, 400);
    const invite = await access.createInvite(owner.id, role ?? 'member');
    if (store) await recordAudit(store, { actorId: owner.memberId, actorName: owner.name, action: 'auth.invite.created', detail: `role:${role ?? 'member'}` }).catch(() => undefined);
    const link = `${addr?.url ?? ''}/invite/${invite.token}`;
    let emailed = false;
    let emailError: string | undefined;
    if (email && mail) {
      try {
        const workspace = (await store?.getSetting<string>('workspaceName')) || 'Strata';
        await mail.send({ to: email, ...inviteEmail({ workspace, inviter: owner.name ?? 'Your teammate', link }) });
        emailed = true;
      } catch (e) {
        emailError = `The invite was created but the email did not send: ${(e as Error).message.slice(0, 200)}`;
      }
    }
    return c.json({ ...invite, link, emailed, ...(emailError ? { emailError } : {}), invites: await access.listInvites() });
  });

  /** Email for invites. Owner only; the password never comes back. */
  app.get('/mail', async (c) => {
    if (!requireOwner(c) || !mail) return c.json({ error: 'Only the owner can see email settings' }, 403);
    return c.json({ mail: await mail.view(), presets: PRESETS });
  });

  app.put('/mail', async (c) => {
    if (!requireOwner(c) || !mail) return c.json({ error: 'Only the owner can change email settings' }, 403);
    const body = z
      .object({
        preset: z.enum(['gmail', 'outlook', 'resend', 'custom']).optional(),
        host: z.string().max(200).optional(),
        port: z.number().int().min(1).max(65535).optional(),
        secure: z.boolean().optional(),
        user: z.string().max(200).optional(),
        pass: z.string().max(500).optional(),
        from: z.string().max(200).optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid email settings' }, 400);
    try {
      return c.json({ mail: await mail.save(body.data) });
    } catch (e) {
      return c.json({ error: (e as Error).message }, 409);
    }
  });

  app.post('/mail/verify', async (c) => {
    if (!requireOwner(c) || !mail) return c.json({ error: 'Only the owner can check email settings' }, 403);
    try {
      await mail.verify();
      return c.json({ ok: true });
    } catch (e) {
      return c.json({ ok: false, error: `The mail server said: ${(e as Error).message.slice(0, 200)}` }, 400);
    }
  });

  app.post('/mail/test', async (c) => {
    const owner = requireOwner(c);
    if (!owner || !mail) return c.json({ error: 'Only the owner can send a test email' }, 403);
    const { to } = (await c.req.json().catch(() => ({}))) as { to?: string };
    if (!to || !EMAIL_RE.test(to)) return c.json({ error: 'Enter an email address' }, 400);
    try {
      await mail.send({ to, subject: 'Strata test email', text: 'Email from Strata works. Invites will arrive like this.' });
      return c.json({ ok: true });
    } catch (e) {
      return c.json({ ok: false, error: `The mail server said: ${(e as Error).message.slice(0, 200)}` }, 400);
    }
  });

  /** Where the team opens Strata, plus what Tailscale this computer has. */
  app.get('/address', async (c) => {
    if (!address) return c.json({ error: 'Not available' }, 404);
    const info = await address.info();
    const tailscale = requireOwner(c) ? await address.tailscale().catch(() => ({ found: false, running: false })) : undefined;
    return c.json({ ...info, tailscale });
  });

  app.post('/address', async (c) => {
    if (!requireOwner(c)) return c.json({ error: 'Only the owner can change the address' }, 403);
    if (!address) return c.json({ error: 'Not available' }, 404);
    const body = (await c.req.json().catch(() => ({}))) as {
      reach?: Reach;
      url?: string;
      autoEnable?: boolean;
      tailscaleMode?: 'https' | 'direct';
    };
    if (body.reach !== 'local' && body.reach !== 'tailscale' && body.reach !== 'server') return c.json({ error: 'Pick where your team opens Strata' }, 400);
    try {
      if (body.reach === 'local') {
        share.stopLan();
        await share.stopTailscale().catch(() => undefined);
        return c.json(await address.set('local'));
      }

      if (body.reach === 'tailscale' && body.autoEnable) {
        const ts = await address.tailscale().catch(() => ({ found: false, running: false, dnsName: undefined, ip: undefined, httpsUrl: undefined, directUrl: undefined, suggested: undefined }));
        const rawUrl = body.url?.trim();
        const wantDirect =
          body.tailscaleMode === 'direct' ||
          (!ts.httpsUrl && Boolean(ts.directUrl)) ||
          Boolean(rawUrl && rawUrl.startsWith('http://') && ts.directUrl && rawUrl.replace(/\/+$/, '') === ts.directUrl);

        // If the user's entered address already reaches this instance, save it directly.
        if (rawUrl && !body.tailscaleMode) {
          try {
            return c.json(await address.set('tailscale', rawUrl));
          } catch {
            // Fall through to auto-enable Tailscale Serve or the direct forwarder.
          }
        }

        if (wantDirect) {
          const target = rawUrl && rawUrl.startsWith('http://') ? rawUrl : ts.directUrl;
          if (!target) return c.json({ error: 'Tailscale was not found on this computer. Open Tailscale and sign in, or enter your address manually.' }, 422);
          await share.ensureWebBuild();
          if (!share.serverDeployment) await share.startLan();
          return c.json(await address.set('tailscale', target));
        }

        if (!ts.found || !ts.running || !ts.dnsName) {
          return c.json(
            {
              error: ts.found
                ? 'Tailscale is installed but not running. Open Tailscale and sign in first.'
                : 'Tailscale was not found on this computer. Install Tailscale or enter your address manually.',
            },
            422
          );
        }

        await share.ensureWebBuild();
        let httpsUrl: string;
        try {
          httpsUrl = await share.startTailscale();
        } catch (e) {
          const err = e as Error & { enableServeUrl?: string };
          return c.json(
            {
              error: err.message,
              ...(err.enableServeUrl ? { enableServeUrl: err.enableServeUrl } : {}),
              canFallbackDirect: Boolean(ts.directUrl),
              directUrl: ts.directUrl,
            },
            422
          );
        }

        // First-time `tailscale serve` can take a couple seconds to provision the TLS cert; retry briefly.
        let lastErr: Error | null = null;
        for (let attempt = 0; attempt < 6; attempt++) {
          try {
            return c.json(await address.set('tailscale', httpsUrl));
          } catch (e) {
            lastErr = e as Error;
            if (attempt < 5) await new Promise((r) => setTimeout(r, 800));
          }
        }
        return c.json(
          {
            error: lastErr?.message || `Could not reach ${httpsUrl} after enabling Tailscale Serve.`,
            canFallbackDirect: Boolean(ts.directUrl),
            directUrl: ts.directUrl,
          },
          422
        );
      }

      return c.json(await address.set(body.reach, body.url));
    } catch (e) {
      return c.json({ error: (e as Error).message }, ((e as { status?: number }).status ?? 400) as 400);
    }
  });

  /** Onboarding choices: solo or team, and the workspace name. */
  app.post('/workspace', async (c) => {
    const owner = requireOwner(c);
    if (!owner) return c.json({ error: 'Only the owner can change this' }, 403);
    const body = (await c.req.json().catch(() => ({}))) as { name?: string; mode?: 'local' | 'team'; setupDone?: boolean };
    if (typeof body.name === 'string') await store?.setSetting('workspaceName', body.name.trim().slice(0, 60));
    if (body.mode === 'local' || body.mode === 'team') {
      await access.setMode(body.mode);
      await onModeChange(body.mode);
      if (body.mode === 'local') await share.stopAll();
      if (store) await recordAudit(store, { actorId: owner.memberId ?? owner.id, actorName: owner.name ?? 'Owner', action: 'auth.mode.changed', detail: `mode:${body.mode}` }).catch(() => undefined);
    }
    if (body.setupDone) await store?.setSetting('setupDone', true);
    return c.json({ ok: true, mode: await access.mode(), workspaceName: (await store?.getSetting<string>('workspaceName')) ?? '' });
  });

  app.delete('/invites/:id', async (c) => {
    if (!requireOwner(c)) return c.json({ error: 'Only the owner can revoke invites' }, 403);
    await access.revokeInvite(c.req.param('id'));
    return c.json({ invites: await access.listInvites() });
  });

  app.delete('/users/:id', async (c) => {
    const owner = requireOwner(c);
    if (!owner || owner.id === 'local') return c.json({ error: 'Only the owner can remove people' }, 403);
    const targetId = c.req.param('id');
    await access.removeUser(targetId, owner);
    hub?.disconnectUser(targetId);
    if (store) await recordAudit(store, { actorId: owner.memberId, actorName: owner.name, action: 'auth.user.removed', entityId: targetId }).catch(() => undefined);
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

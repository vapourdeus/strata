import fs from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppContext } from '../context';
import { actorId, memberName, ownerMemberId } from '../inbox';
import { spawnInPty } from '../runners/pty';

/** Active CLI sign-ins (Codex device-auth & Claude setup-token), by account id. */
const logins = new Map<string, { state: 'waiting' | 'done' | 'failed'; url?: string; code?: string; needsCode?: boolean; error?: string }>();
const claudePtys = new Map<string, { child: ChildProcess; timer: ReturnType<typeof setTimeout> }>();

function killClaudePty(id: string) {
  const entry = claudePtys.get(id);
  if (!entry) return;
  clearTimeout(entry.timer);
  claudePtys.delete(id);
  try {
    entry.child.stdin?.end();
  } catch {
    /* ignore */
  }
  try {
    entry.child.kill();
  } catch {
    /* ignore */
  }
}

function stripAnsi(text: string): string {
  return text
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/\r/g, '');
}

/** Pull the sign-in page and one-time code out of `codex login --device-auth` or `claude setup-token` output. */
export function parseDeviceAuth(text: string): { url?: string; code?: string } {
  const clean = stripAnsi(text);
  const url = clean.match(/https:\/\/\S+/)?.[0]?.replace(/[).,]+$/, '');
  const code = clean.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/)?.[1];
  return { url, code };
}

export function parseClaudeSetup(text: string): { url?: string; code?: string; token?: string; needsCode?: boolean; oauthError?: string } {
  const clean = stripAnsi(text);
  const url = clean.match(/https:\/\/(?:claude\.ai|claude\.com|console\.anthropic\.com|platform\.claude\.com)\/[^\s"'<>]+/)?.[0]?.replace(/[).,]+$/, '');
  const code = clean.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/)?.[1];
  const token = clean.match(/\b(sk-ant-oat[A-Za-z0-9_-]{16,})\b/)?.[1];
  const needsCode = /paste code here/i.test(clean);
  const oauthError = clean.match(/OAuth error:\s*([^\n]+)/i)?.[1]?.trim();
  return { url, code, token, needsCode, oauthError };
}

export function accountRoutes(
  ctx: AppContext,
  opts: {
    spawnCodex?: (home: string) => ReturnType<typeof spawn>;
    spawnClaude?: () => ReturnType<typeof spawn>;
  } = {}
) {
  const app = new Hono();
  const isOwner = async (me: string) => me === (await ownerMemberId(ctx));

  app.get('/ai-accounts', async (c) => {
    const me = await actorId(ctx, c);
    return c.json({ accounts: await ctx.accounts.visible(me, await isOwner(me)), me });
  });

  /** Add an account. Personal accounts are used for your own runs first; shared ones serve everyone. */
  app.post('/ai-accounts', async (c) => {
    const body = z
      .object({
        provider: z.enum(['claude', 'codex', 'gemini']),
        kind: z.enum(['api-key', 'claude-token', 'codex-home']),
        label: z.string().max(60).optional(),
        secret: z.string().max(4000).optional(),
        personal: z.boolean().default(false),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid account' }, 400);
    const { provider, kind, secret, personal, label } = body.data;
    if (kind === 'claude-token' && provider !== 'claude') return c.json({ error: 'Subscription tokens are for Claude' }, 400);
    if (kind === 'codex-home' && provider !== 'codex') return c.json({ error: 'Device sign-in is for ChatGPT' }, 400);
    if (kind === 'api-key' && !secret?.trim()) return c.json({ error: 'Paste the API key' }, 400);
    const me = await actorId(ctx, c);
    const team = (await ctx.access.mode()) !== 'local';
    if (!personal && team && !(await isOwner(me))) return c.json({ error: 'Only the owner can add shared accounts. Add it as your own instead.' }, 403);
    let finalLabel = label?.trim();
    if (!finalLabel) {
      const provName = provider === 'codex' ? 'ChatGPT' : provider === 'gemini' ? 'Gemini' : 'Claude';
      const who = personal ? (await memberName(ctx, me).catch(() => '')).split(/\s+/)[0] : '';
      finalLabel = who ? `${who}'s ${provName}` : team ? `Team ${provName}` : provName;
    }
    const account = await ctx.accounts.add({ provider, kind, label: finalLabel, secret, memberId: personal ? me : undefined });
    return c.json({ account: ctx.accounts.view(account) });
  });

  /** Update an account's display name or sharing scope (Just me vs Team shared). */
  app.patch('/ai-accounts/:id', async (c) => {
    const a = await ctx.accounts.get(c.req.param('id'));
    if (!a) return c.json({ error: 'Account not found' }, 404);
    const me = await actorId(ctx, c);
    const owner = await isOwner(me);
    if (a.memberId !== me && !owner) return c.json({ error: 'Only its owner can edit this account' }, 403);
    const body = z
      .object({ label: z.string().trim().min(1).max(60).optional(), personal: z.boolean().optional() })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid update' }, 400);
    if (body.data.personal === false && !owner) {
      return c.json({ error: 'Only the workspace owner can share an account with the team' }, 403);
    }
    const updated = await ctx.accounts.update(a.id, {
      ...(body.data.label ? { label: body.data.label } : {}),
      ...(body.data.personal !== undefined ? { memberId: body.data.personal ? a.memberId ?? me : null } : {}),
    });
    return c.json({ account: updated ? ctx.accounts.view(updated) : null });
  });

  app.delete('/ai-accounts/:id', async (c) => {
    const a = await ctx.accounts.get(c.req.param('id'));
    if (!a) return c.json({ error: 'Account not found' }, 404);
    const me = await actorId(ctx, c);
    if (a.memberId !== me && !(await isOwner(me))) return c.json({ error: 'Only its owner can remove this account' }, 403);
    await ctx.accounts.remove(a.id);
    if (a.home) fs.rmSync(a.home, { recursive: true, force: true });
    killClaudePty(a.id);
    logins.delete(a.id);
    return c.json({ ok: true });
  });

  /** Start `codex login --device-auth` in the account's own folder and hand back the page and verification code. */
  app.post('/ai-accounts/:id/codex-login', async (c) => {
    const a = await ctx.accounts.get(c.req.param('id'));
    if (!a || a.kind !== 'codex-home' || !a.home) return c.json({ error: 'Account not found' }, 404);
    const me = await actorId(ctx, c);
    if (a.memberId !== me && !(await isOwner(me))) return c.json({ error: 'Only its owner can sign this account in' }, 403);
    fs.mkdirSync(a.home, { recursive: true });
    const state: { state: 'waiting' | 'done' | 'failed'; url?: string; code?: string; error?: string } = { state: 'waiting' };
    logins.set(a.id, state);
    let out = '';
    const child = opts.spawnCodex
      ? opts.spawnCodex(a.home)
      : spawn('codex', ['login', '--device-auth'], { env: { ...process.env, CODEX_HOME: a.home }, windowsHide: true, shell: process.platform === 'win32' });
    const onData = (d: Buffer | string) => {
      out += d.toString();
      Object.assign(state, Object.fromEntries(Object.entries(parseDeviceAuth(out)).filter(([, v]) => v)));
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('error', (e) => Object.assign(state, { state: 'failed', error: `Codex CLI not found: ${e.message}` }));
    child.on('close', (code) => {
      if (state.state !== 'waiting') return;
      Object.assign(state, code === 0 ? { state: 'done' } : { state: 'failed', error: out.trim().split('\n').pop()?.slice(0, 200) || `codex exited with ${code}` });
    });
    for (let i = 0; i < 40 && state.state === 'waiting' && !state.code; i++) await new Promise((r) => setTimeout(r, 100));
    return c.json(state);
  });

  app.get('/ai-accounts/:id/codex-login', async (c) => {
    const a = await ctx.accounts.get(c.req.param('id'));
    if (!a) return c.json({ error: 'Account not found' }, 404);
    const me = await actorId(ctx, c);
    if (a.memberId !== me && !(await isOwner(me))) return c.json({ error: 'Only its owner can view this sign-in' }, 403);
    if (ctx.accounts.view(a).ready) return c.json({ state: 'done' });
    const s = logins.get(c.req.param('id'));
    return c.json(s ?? { state: 'idle' });
  });

  /** Official Claude CLI route: run `claude setup-token` in a PTY on the host, show its sign-in link, accept the auth code, and save the resulting token. */
  app.post('/ai-accounts/:id/claude-login', async (c) => {
    const a = await ctx.accounts.get(c.req.param('id'));
    if (!a || a.kind !== 'claude-token') return c.json({ error: 'Account not found' }, 404);
    const me = await actorId(ctx, c);
    if (a.memberId !== me && !(await isOwner(me))) return c.json({ error: 'Only its owner can sign this account in' }, 403);
    killClaudePty(a.id);
    const state: { state: 'waiting' | 'done' | 'failed'; url?: string; code?: string; needsCode?: boolean; error?: string } = { state: 'waiting' };
    logins.set(a.id, state);
    let out = '';
    const child = opts.spawnClaude
      ? opts.spawnClaude()
      : spawnInPty('claude', ['setup-token'], {
          ...process.env,
          BROWSER: 'echo',
          NO_BROWSER: '1',
        });
    const timer = setTimeout(() => {
      if (state.state === 'waiting') {
        Object.assign(state, { state: 'failed', error: 'Sign-in timed out. Click Start sign-in again.' });
      }
      killClaudePty(a.id);
    }, 10 * 60_000);
    timer.unref();
    claudePtys.set(a.id, { child, timer });

    const onData = (d: Buffer | string) => {
      out += d.toString();
      const parsed = parseClaudeSetup(out);
      if (parsed.url) state.url = parsed.url;
      if (parsed.code) state.code = parsed.code;
      if (parsed.needsCode) state.needsCode = true;
      if (parsed.token && state.state === 'waiting') {
        void ctx.accounts.setSecret(a.id, parsed.token).then(() => {
          Object.assign(state, { state: 'done' });
          killClaudePty(a.id);
        });
      } else if (parsed.oauthError && state.state === 'waiting') {
        Object.assign(state, {
          state: 'failed',
          error: `Claude rejected the code (${parsed.oauthError}). Click Start sign-in again for a fresh link.`,
        });
        killClaudePty(a.id);
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('error', (e) => {
      killClaudePty(a.id);
      Object.assign(state, { state: 'failed', error: `Claude CLI not found: ${e.message}` });
    });
    child.on('close', (code) => {
      const entry = claudePtys.get(a.id);
      if (entry?.child === child) {
        clearTimeout(entry.timer);
        claudePtys.delete(a.id);
      }
      if (state.state !== 'waiting') return;
      const parsed = parseClaudeSetup(out);
      if (parsed.token) {
        void ctx.accounts.setSecret(a.id, parsed.token).then(() => Object.assign(state, { state: 'done' }));
        return;
      }
      const lastLine = stripAnsi(out).trim().split('\n').filter(Boolean).pop()?.slice(0, 220);
      Object.assign(state, {
        state: 'failed',
        error: lastLine || `claude setup-token exited with ${code}. Run claude setup-token in a terminal and paste the token below.`,
      });
    });
    // Wait up to 10 seconds for `claude setup-token` to print its sign-in link, code, or token.
    for (let i = 0; i < 100 && state.state === 'waiting' && !state.url && !state.code; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    if (state.state === 'waiting' && !state.url && !state.code) {
      killClaudePty(a.id);
      Object.assign(state, {
        state: 'failed',
        error: 'Could not start interactive Claude sign-in on this machine. Run "claude setup-token" in a terminal and paste the token below.',
      });
    }
    return c.json(state);
  });

  /** Submit the authorization code (from claude.com after approving access) into the active `claude setup-token` PTY. */
  app.post('/ai-accounts/:id/claude-code', async (c) => {
    const a = await ctx.accounts.get(c.req.param('id'));
    if (!a || a.kind !== 'claude-token') return c.json({ error: 'Account not found' }, 404);
    const me = await actorId(ctx, c);
    if (a.memberId !== me && !(await isOwner(me))) return c.json({ error: 'Only its owner can update this account' }, 403);
    const body = z.object({ code: z.string().trim().min(6).max(4000) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Paste the authorization code from Claude' }, 400);
    const code = body.data.code;

    // If the user pasted a full `sk-ant-oat...` setup token directly, save it right away.
    if (/^sk-ant-oat/i.test(code)) {
      killClaudePty(a.id);
      await ctx.accounts.setSecret(a.id, code);
      logins.set(a.id, { state: 'done' });
      const updated = (await ctx.accounts.get(a.id))!;
      return c.json({ state: 'done', account: ctx.accounts.view(updated) });
    }

    const pty = claudePtys.get(a.id);
    const state = logins.get(a.id);
    if (!pty || !state || state.state !== 'waiting') {
      return c.json({ error: 'Sign-in session is no longer active. Click Start sign-in again.' }, 409);
    }

    try {
      // Ink treats a single chunk containing `\r` as a multi-char paste without submitting.
      // Write the code first, pause 250ms, then send `\r` (Enter) as its own keystroke!
      pty.child.stdin?.write(code);
      await new Promise((r) => setTimeout(r, 250));
      pty.child.stdin?.write('\r');
    } catch (e) {
      return c.json({ error: `Could not send code to Claude CLI: ${(e as Error).message}` }, 500);
    }

    // Wait up to 20 seconds for `claude setup-token` to exchange the code and emit the long-lived token.
    for (let i = 0; i < 200 && logins.get(a.id)?.state === 'waiting'; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    const finalState = logins.get(a.id);
    if (finalState?.state === 'done') {
      const updated = (await ctx.accounts.get(a.id))!;
      return c.json({ state: 'done', account: ctx.accounts.view(updated) });
    }
    if (finalState?.state === 'failed') {
      return c.json({ error: finalState.error || 'Claude rejected that authorization code. Try starting sign-in again.' }, 400);
    }
    return c.json({ error: 'Claude did not finish exchanging the code in time. Check the code and try again.' }, 408);
  });

  app.get('/ai-accounts/:id/claude-login', async (c) => {
    const a = await ctx.accounts.get(c.req.param('id'));
    if (!a) return c.json({ error: 'Account not found' }, 404);
    const me = await actorId(ctx, c);
    if (a.memberId !== me && !(await isOwner(me))) return c.json({ error: 'Only its owner can view this sign-in' }, 403);
    if (ctx.accounts.view(a).ready) return c.json({ state: 'done' });
    const s = logins.get(c.req.param('id'));
    return c.json(s ?? { state: 'idle' });
  });

  /** Save a pasted token from `claude setup-token` onto an existing claude-token account. */
  app.post('/ai-accounts/:id/token', async (c) => {
    const a = await ctx.accounts.get(c.req.param('id'));
    if (!a || a.kind !== 'claude-token') return c.json({ error: 'Account not found' }, 404);
    const me = await actorId(ctx, c);
    if (a.memberId !== me && !(await isOwner(me))) return c.json({ error: 'Only its owner can update this account' }, 403);
    const body = z.object({ secret: z.string().trim().min(10).max(4000) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Paste the token from claude setup-token' }, 400);
    killClaudePty(a.id);
    await ctx.accounts.setSecret(a.id, body.data.secret);
    logins.set(a.id, { state: 'done' });
    const updated = (await ctx.accounts.get(a.id))!;
    return c.json({ state: 'done', account: ctx.accounts.view(updated) });
  });

  return app;
}

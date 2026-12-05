import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Check, Copy, Globe, Laptop, Network, Server, Users, Wifi, X } from 'lucide-react';
import { accessApi, type AccessSession, type AccessUser, type InviteSummary, type ShareStatus } from '../lib/access';
import { api, ApiError } from '../lib/api';
import { EmailSetup, type EmailStatus } from './EmailSetup';

interface Props {
  open: boolean;
  session: AccessSession;
  onClose: () => void;
  onChanged: () => Promise<void>;
}

const errText = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Try again.');

function ago(ms: number) {
  const m = Math.max(1, Math.round((Date.now() - ms) / 60_000));
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}

function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <div className="flex-1 min-w-0 h-8 px-3 rounded-[8px] bg-canvas border border-hairline font-mono text-[12px] text-primary flex items-center overflow-hidden">
        <span className="truncate">{value}</span>
      </div>
      <button
        onClick={() => {
          void navigator.clipboard?.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
        className="h-8 px-2.5 rounded-[8px] border border-hairline text-[12px] text-secondary hover:text-primary flex items-center gap-1.5 cursor-pointer shrink-0"
      >
        {copied ? <Check className="w-3.5 h-3.5" strokeWidth={1.5} /> : <Copy className="w-3.5 h-3.5" strokeWidth={1.5} />}
        <span>{copied ? 'Copied' : 'Copy'}</span>
      </button>
    </div>
  );
}

function Section({ title, children, hint }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-[13px] font-medium text-primary">{title}</h3>
        {hint && <p className="text-[12px] text-muted mt-0.5 leading-relaxed">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

const inputCls = 'w-full h-8 px-3 rounded-[8px] bg-canvas border border-hairline text-[12.5px] text-primary placeholder:text-muted outline-none focus:border-strong';
const ghostBtn = 'h-8 px-3 rounded-[8px] border border-hairline text-[12px] text-secondary hover:text-primary cursor-pointer disabled:opacity-40 shrink-0';
const primaryBtn = 'h-8 px-3 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40 shrink-0';

export function ShareModal({ open, session, onClose, onChanged }: Props) {
  const [share, setShare] = useState<ShareStatus | null>(null);
  const [people, setPeople] = useState<{ users: AccessUser[]; invites: InviteSummary[] }>({ users: [], invites: [] });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [ownerForm, setOwnerForm] = useState<{ name: string; email: string; password: string } | null>(null);
  const [inviteBase, setInviteBase] = useState('');
  const [newInvite, setNewInvite] = useState<string | null>(null);
  const [emailStatus, setEmailStatus] = useState<EmailStatus | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [emailNote, setEmailNote] = useState<string | null>(null);

  const isOwner = session.mode === 'local' ? session.local : session.user?.role === 'owner';
  const shared = session.mode !== 'local';

  const load = useCallback(async () => {
    const [s, p, e] = await Promise.all([
      accessApi.share().catch(() => null),
      accessApi.members().catch(() => ({ users: [], invites: [] })),
      api<EmailStatus>('/api/settings/email').catch(() => ({ configured: false })),
    ]);
    setShare(s);
    setPeople(p);
    setEmailStatus(e);
  }, []);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setNewInvite(null);
    setEmailNote(null);
    void load();
  }, [open, load, session.mode]);

  // Keep an eye on builds and tunnels that are still starting.
  useEffect(() => {
    if (!open || !share || (share.web.state !== 'building' && !share.cloudflare.starting)) return;
    const t = setTimeout(() => void load(), 2500);
    return () => clearTimeout(t);
  }, [open, share, load]);

  const bases = share
    ? [
        ...(share.serverDeployment ? [share.publicUrl] : []),
        ...(share.lan.active ? share.lan.urls.slice(0, 1) : []),
        ...(share.tailscale.url ? [share.tailscale.url] : []),
        ...(share.cloudflare.url ? [share.cloudflare.url] : []),
      ]
    : [];

  useEffect(() => {
    if (!bases.includes(inviteBase)) setInviteBase(bases[0] ?? '');
  }, [bases.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
      await load();
    }
  };

  const switchMode = (mode: 'local' | 'team') =>
    run(`mode-${mode}`, async () => {
      if (mode === 'team' && !session.hasOwner) {
        setOwnerForm({ name: '', email: '', password: '' });
        return;
      }
      await accessApi.setMode(mode);
      await onChanged();
    });

  const createOwnerAndSwitch = () =>
    run('owner', async () => {
      if (!ownerForm) return;
      await accessApi.claim(ownerForm);
      await accessApi.setMode('team');
      setOwnerForm(null);
      await onChanged();
    });

  const shareAction = (route: 'lan' | 'tailscale' | 'cloudflare', action: 'start' | 'stop') =>
    run(`${route}-${action}`, async () => {
      setShare(await accessApi.shareAction(route, action));
    });

  return (
    <div data-guide="share-modal" className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="w-full max-w-[640px] max-h-[90vh] rounded-[16px] bg-elevated border border-strong overflow-hidden flex flex-col">
        <div className="px-6 py-4 border-b border-hairline flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <Users className="w-4 h-4 text-secondary" strokeWidth={1.5} />
            <span className="text-[14px] font-semibold text-primary">Share and invite</span>
          </div>
          <button onClick={onClose} className="text-muted hover:text-primary cursor-pointer" aria-label="Close">
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="p-6 space-y-7 overflow-y-auto">
          {error && <p className="text-[12.5px] text-secondary border-l-2 border-strong pl-2.5">{error}</p>}

          <Section title="Who can open this workspace">
            {session.mode === 'public' || session.modeLocked ? (
              <div className="rounded-[12px] bg-surface border border-hairline p-4 flex gap-3">
                <Server className="w-4 h-4 text-muted mt-0.5 shrink-0" strokeWidth={1.5} />
                <div className="text-[12.5px] text-secondary leading-relaxed">
                  <span className="text-primary">{session.mode === 'public' ? 'Public server' : session.mode === 'team' ? 'Team' : 'Just me'}.</span> The server sets this with
                  <span className="font-mono text-[12px]"> STRATA_MODE</span>. Everyone signs in with an invite.
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5">
                {(
                  [
                    ['local', Laptop, 'Just me', 'Only this computer. No sign-in.'],
                    ['team', Users, 'Team', 'People you invite sign in with email and password.'],
                  ] as const
                ).map(([mode, Icon, label, desc]) => {
                  const active = session.mode === mode;
                  return (
                    <button
                      key={mode}
                      disabled={!isOwner || active || !!busy}
                      onClick={() => void switchMode(mode)}
                      className={`text-left flex flex-col justify-start rounded-[12px] border p-3.5 transition-colors ${active ? 'border-strong bg-surface' : 'border-hairline hover-surface cursor-pointer'} disabled:cursor-default`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="flex items-center gap-2 text-[13px] text-primary">
                          <Icon className="w-4 h-4 text-muted" strokeWidth={1.5} />
                          {label}
                        </span>
                        {active && <span className="w-1.5 h-1.5 rounded-full bg-accent" />}
                      </div>
                      <p className="text-[12px] text-muted mt-1.5 leading-relaxed">{desc}</p>
                    </button>
                  );
                })}
              </div>
            )}

            {ownerForm && (
              <div className="rounded-[12px] bg-surface border border-hairline p-4 space-y-3">
                <div>
                  <div className="text-[13px] text-primary">Create your owner account first</div>
                  <p className="text-[12px] text-muted mt-0.5">You will sign in with this when Team is on. You manage invites and who can open the workspace.</p>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input className={inputCls} placeholder="Your name" autoComplete="name" value={ownerForm.name} onChange={(e) => setOwnerForm({ ...ownerForm, name: e.target.value })} />
                  <input className={inputCls} placeholder="Email" type="email" autoComplete="email" value={ownerForm.email} onChange={(e) => setOwnerForm({ ...ownerForm, email: e.target.value })} />
                </div>
                <input className={inputCls} placeholder="Password, at least 8 characters" type="password" autoComplete="new-password" value={ownerForm.password} onChange={(e) => setOwnerForm({ ...ownerForm, password: e.target.value })} />
                <div className="flex justify-end gap-2">
                  <button className={ghostBtn} onClick={() => setOwnerForm(null)}>
                    Cancel
                  </button>
                  <button className={primaryBtn} disabled={busy === 'owner'} onClick={() => void createOwnerAndSwitch()}>
                    {busy === 'owner' ? 'One moment' : 'Create account and switch to Team'}
                  </button>
                </div>
              </div>
            )}
            {!isOwner && <p className="text-[12px] text-muted">Only the owner can change this.</p>}
          </Section>

          {shared && share && (
            <Section
              title="How people reach it"
              hint={
                share.serverDeployment
                  ? undefined
                  : 'Strata runs on this computer, so the workspace is only reachable while it is on and Strata is running. Agents use the AI accounts connected here.'
              }
            >
              {share.web.state === 'building' && <p className="text-[12px] text-secondary">Preparing the shared version of the app. This takes about 30 seconds the first time.</p>}
              {share.web.state === 'error' && <p className="text-[12px] text-secondary">{share.web.detail}</p>}

              {share.serverDeployment ? (
                <RouteRow icon={Server} title="This server" desc="Teammates open this address and sign in.">
                  <CopyField value={share.publicUrl} />
                </RouteRow>
              ) : (
                <div className="divide-y divide-hairline rounded-[12px] bg-surface border border-hairline overflow-hidden">
                  <RouteRow
                    icon={Wifi}
                    title="Same Wi-Fi"
                    desc="For people on your network, like an office or home."
                    action={
                      isOwner && (
                        <button className={share.lan.active ? ghostBtn : primaryBtn} disabled={!!busy} onClick={() => void shareAction('lan', share.lan.active ? 'stop' : 'start')}>
                          {busy === 'lan-start' ? 'Starting' : share.lan.active ? 'Stop' : 'Start'}
                        </button>
                      )
                    }
                  >
                    {share.lan.active && share.lan.urls[0] && <CopyField value={share.lan.urls[0]} />}
                    {share.lan.active && share.lan.urls.length > 1 && (
                      <p className="text-[12px] text-muted">Not opening for someone? This computer also answers at {share.lan.urls.slice(1).join(', ')}.</p>
                    )}
                    {share.lan.active && !share.lan.urls.length && <p className="text-[12px] text-muted">No network found. Connect to Wi-Fi first.</p>}
                    {share.lan.error && <p className="text-[12px] text-secondary">{share.lan.error}</p>}
                  </RouteRow>

                  <RouteRow
                    icon={Network}
                    title="Tailscale"
                    desc="A private network for your team, anywhere, with HTTPS. Each teammate installs Tailscale and joins your tailnet."
                    action={
                      isOwner &&
                      share.tailscale.running && (
                        <button className={share.tailscale.active ? ghostBtn : primaryBtn} disabled={!!busy} onClick={() => void shareAction('tailscale', share.tailscale.active ? 'stop' : 'start')}>
                          {busy === 'tailscale-start' ? 'Starting' : share.tailscale.active ? 'Stop' : 'Start'}
                        </button>
                      )
                    }
                  >
                    {!share.tailscale.installed && <InstallHint text="Install Tailscale on this computer, then sign in:" command={share.installHints.tailscale} />}
                    {share.tailscale.installed && !share.tailscale.running && <p className="text-[12px] text-muted">Tailscale is installed but not running. Open it and sign in.</p>}
                    {share.tailscale.url && <CopyField value={share.tailscale.url} />}
                    {share.tailscale.error && <p className="text-[12px] text-secondary">{share.tailscale.error}</p>}
                  </RouteRow>

                  <RouteRow
                    icon={Globe}
                    title="Public link"
                    desc="A temporary https link through Cloudflare. Nothing to install for your teammates. The link changes each time you start it."
                    action={
                      isOwner &&
                      share.cloudflare.installed && (
                        <button
                          className={share.cloudflare.active ? ghostBtn : primaryBtn}
                          disabled={!!busy || share.cloudflare.starting}
                          onClick={() => void shareAction('cloudflare', share.cloudflare.active ? 'stop' : 'start')}
                        >
                          {busy === 'cloudflare-start' || share.cloudflare.starting ? 'Starting' : share.cloudflare.active ? 'Stop' : 'Start'}
                        </button>
                      )
                    }
                  >
                    {!share.cloudflare.installed && <InstallHint text="Install cloudflared on this computer:" command={share.installHints.cloudflare} />}
                    {share.cloudflare.url && <CopyField value={share.cloudflare.url} />}
                    {share.cloudflare.error && <p className="text-[12px] text-secondary">{share.cloudflare.error}</p>}
                  </RouteRow>
                </div>
              )}
            </Section>
          )}

          {shared && isOwner && (
            <Section title="Invite people" hint="Each link works once and expires after 7 days. Copy it now; for security it is not shown again.">
              {bases.length ? (
                <div className="space-y-2.5">
                  <div className="flex gap-2">
                    {bases.length > 1 && (
                      <select value={inviteBase} onChange={(e) => setInviteBase(e.target.value)} className={`${inputCls} flex-1`}>
                        {bases.map((b) => (
                          <option key={b} value={b}>
                            {b}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      className={primaryBtn}
                      disabled={busy === 'invite'}
                      onClick={() =>
                        void run('invite', async () => {
                          const res = await accessApi.invite('member');
                          setNewInvite(`${inviteBase.replace(/\/$/, '')}/invite/${res.token}`);
                        })
                      }
                    >
                      Create invite link
                    </button>
                  </div>
                  {newInvite && <CopyField value={newInvite} />}
                  {emailStatus?.configured ? (
                    <form
                      className="flex gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const to = inviteEmail.trim();
                        if (!to) return;
                        void run('email-invite', async () => {
                          const res = await accessApi.emailInvite(to, inviteBase);
                          setEmailNote(res.sent ? `Invite emailed to ${to}.` : `Could not email ${to}: ${res.sendError}. Create a link and send it yourself.`);
                          setInviteEmail('');
                          await load();
                        });
                      }}
                    >
                      <input type="email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="name@company.com" aria-label="Email address to invite" className={inputCls} />
                      <button type="submit" className={primaryBtn} disabled={busy === 'email-invite' || !inviteEmail.trim()}>
                        Email invite
                      </button>
                    </form>
                  ) : (
                    <p className="text-[12px] text-muted">Set up email below to send invites straight to people's inboxes.</p>
                  )}
                  {emailNote && <p className="text-[12px] text-secondary">{emailNote}</p>}
                </div>
              ) : (
                <p className="text-[12px] text-muted">Start one of the options above to get a link your team can open.</p>
              )}

              {people.invites.length > 0 && (
                <div className="divide-y divide-hairline rounded-[12px] border border-hairline">
                  {people.invites.map((inv) => (
                    <div key={inv.id} className="px-3.5 h-10 flex items-center justify-between text-[12.5px]">
                      <span className="text-secondary">
                        Unused invite <span className="text-muted">· created {ago(inv.createdAt)}</span>
                      </span>
                      <button className="text-[12px] text-muted hover:text-primary cursor-pointer" onClick={() => void run('revoke', () => accessApi.revokeInvite(inv.id))}>
                        Revoke
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </Section>
          )}

          {shared && isOwner && (
            <EmailSetup isOwner status={emailStatus} onChanged={() => void load()} />
          )}

          {people.users.length > 0 && (
            <Section title="People">
              <div className="divide-y divide-hairline rounded-[12px] border border-hairline">
                {people.users.map((u) => (
                  <div key={u.id} className="px-3.5 h-11 flex items-center justify-between">
                    <div className="min-w-0">
                      <span className="text-[13px] text-primary">{u.name}</span>
                      <span className="text-[12px] text-muted ml-2">{u.email}</span>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="text-[12px] text-muted">{u.role === 'owner' ? 'Owner' : 'Member'}</span>
                      {isOwner && u.id !== session.user?.id && (
                        <button className="text-[12px] text-muted hover:text-primary cursor-pointer" onClick={() => void run('remove', () => accessApi.removeUser(u.id))}>
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </Section>
          )}
        </div>
      </div>
    </div>
  );
}

function RouteRow({ icon: Icon, title, desc, action, children }: { icon: typeof Wifi; title: string; desc: string; action?: ReactNode; children?: ReactNode }) {
  return (
    <div className="p-4 space-y-2.5">
      <div className="flex items-start justify-between gap-4">
        <div className="flex gap-3 min-w-0">
          <Icon className="w-4 h-4 text-muted mt-0.5 shrink-0" strokeWidth={1.5} />
          <div>
            <div className="text-[13px] text-primary">{title}</div>
            <p className="text-[12px] text-muted mt-0.5 leading-relaxed">{desc}</p>
          </div>
        </div>
        {action}
      </div>
      {children && <div className="pl-7 space-y-2">{children}</div>}
    </div>
  );
}

function InstallHint({ text, command }: { text: string; command: string }) {
  return (
    <div className="space-y-1.5">
      <p className="text-[12px] text-muted">{text}</p>
      <CopyField value={command} />
    </div>
  );
}

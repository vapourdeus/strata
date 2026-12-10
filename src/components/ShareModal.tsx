import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy, User, Users, X } from 'lucide-react';
import { accessApi, type AccessRole, type AccessSession, type AccessUser, type AddressStatus, type InviteSummary } from '../lib/access';
import { ApiError } from '../lib/api';
import { AddressPicker } from './access/AddressPicker';
import { UsagePanel } from './UsagePanel';
import { BackupPanel } from './BackupPanel';
import { AuditPanel } from './AuditPanel';

export type SettingsTab = 'workspace' | 'project' | 'team' | 'accounts' | 'agents' | 'usage' | 'backup' | 'email' | 'audit';

interface Props {
  open: boolean;
  session: AccessSession;
  onClose: () => void;
  onChanged: () => Promise<void>;
  tab?: SettingsTab;
  /** Extra tabs that live elsewhere: project repo/env/preview, email setup and agent preferences. */
  projectPanel?: ReactNode;
  emailPanel?: ReactNode;
  agentsPanel?: ReactNode;
  accountsPanel?: ReactNode;
  onOpenAiSetup?: () => void;
}

const errText = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Try again.');

function ago(ms: number) {
  const m = Math.max(1, Math.round((Date.now() - ms) / 60_000));
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}

export function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <div className={`flex-1 min-w-0 h-8 px-3 rounded-[8px] bg-canvas border font-mono text-[12px] text-primary flex items-center overflow-hidden transition-colors ${copied ? 'border-emerald-500/60' : 'border-hairline'}`}>
        <span className="truncate">{value}</span>
      </div>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard?.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 2500);
        }}
        className={`h-8 px-2.5 rounded-[8px] border text-[12px] flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors ${
          copied
            ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-400 font-medium'
            : 'border-hairline text-secondary hover:text-primary'
        }`}
      >
        {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" strokeWidth={2.2} /> : <Copy className="w-3.5 h-3.5" strokeWidth={1.5} />}
        <span>{copied ? 'Copied' : 'Copy'}</span>
      </button>
    </div>
  );
}

export function Section({ title, children, hint }: { title: string; hint?: ReactNode; children: ReactNode }) {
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

/** Settings: solo or team, where the team opens Strata, invites and people, plus email and agents. */
export function ShareModal({ open, session, onClose, onChanged, tab: initialTab = 'workspace', projectPanel, emailPanel, agentsPanel, accountsPanel, onOpenAiSetup }: Props) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const wasOpenRef = useRef(false);
  const [people, setPeople] = useState<{ users: AccessUser[]; invites: InviteSummary[] }>({ users: [], invites: [] });
  const [address, setAddress] = useState<AddressStatus | null>(null);
  const [name, setName] = useState(session.workspaceName ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [newInvite, setNewInvite] = useState<string | null>(null);
  const [inviteCopied, setInviteCopied] = useState(false);
  const [showEmailInvite, setShowEmailInvite] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<AccessRole>('member');
  const [inviteNote, setInviteNote] = useState<string | null>(null);
  const [silencePopups, setSilencePopups] = useState(() => typeof window !== 'undefined' && localStorage.getItem('strata.silencePopups') === 'true');

  const isOwner = session.user?.role === 'owner';
  const team = session.mode !== 'local';

  const load = useCallback(async () => {
    const [p, a] = await Promise.all([accessApi.members().catch(() => ({ users: [], invites: [] })), accessApi.address().catch(() => null)]);
    setPeople(p);
    setAddress(a);
  }, []);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      setTab(initialTab);
      setError(null);
      setNewInvite(null);
      setInviteNote(null);
      setName(session.workspaceName ?? '');
      void load();
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, load, initialTab, session.workspaceName, onClose]);

  if (!open) return null;

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      await onChanged();
      await load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const tabs: { id: SettingsTab; label: string }[] = [
    { id: 'workspace', label: 'Workspace' },
    { id: 'project', label: 'Project' },
    { id: 'team', label: 'Team and invites' },
    { id: 'accounts', label: 'AI accounts' },
    { id: 'agents', label: 'Agents' },
    { id: 'usage', label: 'Usage' },
    { id: 'backup', label: 'Backup' },
    { id: 'email', label: 'Email (optional)' },
    ...(isOwner ? [{ id: 'audit' as const, label: 'Audit' }] : []),
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} data-guide="share-modal" className="w-full max-w-[720px] h-[min(640px,88vh)] rounded-[14px] bg-elevated border border-strong flex max-md:flex-col overflow-hidden">
        <nav className="w-[180px] shrink-0 border-r border-hairline p-3 space-y-0.5 max-md:w-full max-md:border-r-0 max-md:border-b max-md:flex max-md:gap-1 max-md:space-y-0 max-md:overflow-x-auto">
          <div className="px-2.5 pb-2 text-[14px] font-medium text-primary max-md:hidden">Settings</div>
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`w-full max-md:w-auto max-md:shrink-0 h-8 px-2.5 rounded-[6px] text-left text-[12.5px] cursor-pointer ${tab === t.id ? 'bg-selected text-primary font-medium' : 'text-secondary hover:text-primary hover-surface'}`}
            >
              {t.label}
            </button>
          ))}
        </nav>

        <div className="flex-1 min-w-0 flex flex-col">
          <div className="h-12 px-5 border-b border-hairline flex items-center justify-between shrink-0">
            <span className="text-[13.5px] font-medium text-primary">{tabs.find((t) => t.id === tab)?.label}</span>
            <button onClick={onClose} className="text-muted hover:text-primary cursor-pointer" aria-label="Close">
              <X className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-7">
            {error && <p className="text-[12.5px] text-primary border-l-2 border-strong pl-2.5">{error}</p>}

            {tab === 'workspace' && (
              <>
                <Section title="Workspace name">
                  <div className="flex gap-2">
                    <input className={inputCls} value={name} disabled={!isOwner} onChange={(e) => setName(e.target.value)} placeholder="For example, Northwind studio" />
                    <button className={ghostBtn} disabled={!isOwner || busy === 'name' || name === (session.workspaceName ?? '')} onClick={() => void run('name', () => accessApi.workspace({ name }))}>
                      Save
                    </button>
                  </div>
                </Section>

                <Section title="Who uses this Strata" hint={session.modeLocked ? 'Set by STRATA_MODE on the server.' : 'Switch any time. Your projects stay as they are.'}>
                  <div className="grid grid-cols-2 gap-2.5">
                    {[
                      { id: 'local' as const, title: 'Just me', desc: 'Only you sign in. No invites.', icon: <User className="w-4 h-4" strokeWidth={1.5} /> },
                      { id: 'team' as const, title: 'Team', desc: 'Invite people to work with you.', icon: <Users className="w-4 h-4" strokeWidth={1.5} /> },
                    ].map((o) => {
                      const active = o.id === 'team' ? team : !team;
                      return (
                        <button
                          key={o.id}
                          disabled={!isOwner || session.modeLocked || busy === 'mode'}
                          onClick={() => !active && void run('mode', () => accessApi.workspace({ mode: o.id }))}
                          className={`text-left p-3.5 rounded-[10px] border flex items-start gap-3 cursor-pointer disabled:cursor-default ${active ? 'bg-selected border-strong' : 'bg-surface border-hairline hover:border-strong'}`}
                        >
                          <span className="w-7 h-7 rounded-[7px] bg-subtle border border-hairline flex items-center justify-center text-secondary shrink-0">{o.icon}</span>
                          <span className="flex-1">
                            <span className="block text-[13px] font-medium text-primary">{o.title}</span>
                            <span className="block text-[12px] text-secondary mt-0.5">{o.desc}</span>
                          </span>
                          {active && <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] mt-2" />}
                        </button>
                      );
                    })}
                  </div>
                </Section>

                <Section title="Notifications" hint="Show a popup toast when a new mention, agent question, or review lands in your Inbox.">
                  <label className="flex items-center justify-between gap-3 p-3 rounded-[10px] bg-surface border border-hairline cursor-pointer">
                    <div>
                      <div className="text-[13px] font-medium text-primary">Silence popup notifications</div>
                      <div className="text-[12px] text-muted">Inbox badge still updates silently in the sidebar.</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={silencePopups}
                      onChange={(e) => {
                        const next = e.target.checked;
                        setSilencePopups(next);
                        localStorage.setItem('strata.silencePopups', next ? 'true' : 'false');
                      }}
                      className="w-4 h-4 accent-[var(--accent)] cursor-pointer"
                    />
                  </label>
                </Section>

                <Section title="AI on this computer" hint="The Claude, Codex and Gemini sign-ins this computer already has. Add more accounts, or your own, under AI accounts.">
                  <div className="flex gap-2">
                    <button className={ghostBtn} onClick={onOpenAiSetup}>
                      Open Setup guide
                    </button>
                    <button className={ghostBtn} onClick={() => setTab('accounts')}>
                      AI accounts
                    </button>
                  </div>
                </Section>
              </>
            )}

            {tab === 'team' && (
              <>
                {!team && (
                  <div className="p-3.5 rounded-[10px] bg-surface border border-hairline text-[12.5px] text-secondary leading-relaxed">
                    This Strata is set to Just me. Switch to Team under Workspace to invite people.
                  </div>
                )}

                {team && isOwner && !address?.isLocal && (
                  <Section
                    title="Invite by link"
                    hint="No email setup needed. Generate a link, paste it to your teammate, and they create their account right away (each link works once and expires in 7 days)."
                  >
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <select
                        aria-label="Invite role"
                        value={inviteRole}
                        onChange={(e) => setInviteRole(e.target.value as AccessRole)}
                        className="h-8 px-2.5 rounded-[8px] bg-canvas border border-hairline text-[12px] text-primary outline-none focus:border-strong cursor-pointer"
                      >
                        <option value="member">Member</option>
                        <option value="viewer">Viewer</option>
                        <option value="guest">Guest</option>
                      </select>
                      <button
                        type="button"
                        className={
                          inviteCopied
                            ? 'h-8 px-3 rounded-[8px] border border-emerald-500/60 bg-emerald-500/15 text-emerald-400 text-[12px] font-medium flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors'
                            : primaryBtn
                        }
                        disabled={busy === 'invite'}
                        onClick={() =>
                          void run('invite', async () => {
                            const r = await accessApi.invite(inviteRole);
                            setNewInvite(r.link);
                            setInviteNote(null);
                            try {
                              await navigator.clipboard?.writeText(r.link);
                              setInviteCopied(true);
                              setTimeout(() => setInviteCopied(false), 2500);
                            } catch {
                              // User can still click Copy on the field below
                            }
                          })
                        }
                      >
                        {inviteCopied && <Check className="w-3.5 h-3.5 text-emerald-400" strokeWidth={2.2} />}
                        {busy === 'invite' ? 'Creating link...' : inviteCopied ? 'Copied to clipboard' : 'Create & copy invite link'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowEmailInvite((v) => !v)}
                        className="text-[12px] text-muted hover:text-primary cursor-pointer"
                      >
                        {showEmailInvite ? 'Hide email option' : 'Or send by email'}
                      </button>
                    </div>
                    {newInvite && <CopyField value={newInvite} />}
                    {showEmailInvite && (
                      <div className="flex gap-2 pt-1">
                        <input
                          className={inputCls}
                          type="email"
                          value={inviteEmail}
                          onChange={(e) => setInviteEmail(e.target.value)}
                          placeholder="teammate@example.com"
                        />
                        <button
                          type="button"
                          className={ghostBtn}
                          disabled={busy === 'invite-email' || !inviteEmail.trim()}
                          onClick={() =>
                            void run('invite-email', async () => {
                              const r = await accessApi.invite(inviteRole, inviteEmail.trim());
                              setNewInvite(r.link);
                              setInviteNote(r.emailed ? `Sent to ${inviteEmail.trim()}. You can also copy the link.` : r.emailError ?? null);
                              if (r.emailed) setInviteEmail('');
                            })
                          }
                        >
                          Send email
                        </button>
                      </div>
                    )}
                    {inviteNote && <p className="text-[12px] text-secondary">{inviteNote}</p>}
                    {people.invites.length > 0 && (
                      <div className="space-y-1 pt-1">
                        {people.invites.map((inv) => (
                          <div key={inv.id} className="h-8 flex items-center justify-between text-[12px]">
                            <span className="text-secondary">
                              Invite created {ago(inv.createdAt)}, {inv.role}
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

                {team && isOwner && (
                  <Section title="Open sign-up" hint="Let anyone who can reach this server create a member account from the sign-in page, without an invite link.">
                    <label className="flex items-center gap-2 text-[12.5px] text-secondary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={!!session.openSignup}
                        disabled={busy === 'signup'}
                        onChange={(e) => void run('signup', () => accessApi.setOpenSignup(e.target.checked))}
                      />
                      Anyone with the address can sign up
                    </label>
                  </Section>
                )}

                <Section
                  title="Where your team opens Strata"
                  hint="Strata uses this address in every invite link. Pick Over Tailscale or your server address so teammates can open the link."
                >
                  {isOwner ? <AddressPicker compact onSaved={(a) => setAddress(a)} /> : <CopyField value={address?.url ?? ''} />}
                </Section>

                {team && isOwner && address?.isLocal && (
                  <p className="text-[12.5px] text-primary border-l-2 border-strong pl-2.5 leading-relaxed">
                    Choose Over Tailscale or a server address above first so your invite links work from your teammates’ devices.
                  </p>
                )}

                {people.users.length > 0 && (
                  <Section title="People">
                    <div className="rounded-[10px] border border-hairline divide-y divide-[var(--border-hairline)]">
                      {people.users.map((u) => (
                        <div key={u.id} className="h-11 px-3 flex items-center justify-between text-[12.5px]">
                          <span className="min-w-0">
                            <span className="text-primary">{u.name}</span>
                            <span className="text-muted ml-2">{u.email}</span>
                          </span>
                          <span className="flex items-center gap-3 shrink-0">
                            <span className="text-muted capitalize">{u.role}</span>
                            {isOwner && u.id !== session.user?.id && (
                              <button className="text-[12px] text-muted hover:text-primary cursor-pointer" onClick={() => void run('remove', () => accessApi.removeUser(u.id))}>
                                Remove
                              </button>
                            )}
                          </span>
                        </div>
                      ))}
                    </div>
                  </Section>
                )}
              </>
            )}

            {tab === 'email' && (
              <div className="space-y-4">
                <div className="p-3 rounded-[10px] bg-surface border border-hairline flex items-center justify-between gap-3">
                  <span className="text-[12.5px] text-secondary">
                    Email is optional. You can invite teammates with a one-click link right now without configuring SMTP.
                  </span>
                  <button type="button" className={ghostBtn} onClick={() => setTab('team')}>
                    Get invite link
                  </button>
                </div>
                {emailPanel ?? <p className="text-[12.5px] text-secondary">Email setup is not available.</p>}
              </div>
            )}
            {tab === 'project' && (projectPanel ?? <p className="text-[12.5px] text-secondary">Project settings are not available.</p>)}
            {tab === 'accounts' && (accountsPanel ?? <p className="text-[12.5px] text-secondary">AI accounts are not available.</p>)}
            {tab === 'agents' && (agentsPanel ?? <p className="text-[12.5px] text-secondary">Agent settings are not available.</p>)}
            {tab === 'usage' && <UsagePanel />}
            {tab === 'backup' && <BackupPanel isOwner={!session.user || isOwner} />}
            {tab === 'audit' && isOwner && <AuditPanel />}
          </div>
        </div>
      </div>
    </div>
  );
}

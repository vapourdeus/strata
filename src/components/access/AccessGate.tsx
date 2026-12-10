import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowRight } from 'lucide-react';
import { accessApi, type AccessSession } from '../../lib/access';
import { ApiError } from '../../lib/api';
import { LogoMark } from '../LogoMark';
import { AccountsPanel } from '../AccountsPanel';

type Route = { kind: 'app' } | { kind: 'invite'; token: string } | { kind: 'claim'; code: string };

function currentRoute(): Route {
  const { pathname, search } = window.location;
  const invite = pathname.match(/^\/invite\/([A-Za-z0-9_-]+)\/?$/);
  if (invite) return { kind: 'invite', token: invite[1]! };
  if (pathname.replace(/\/$/, '') === '/claim') return { kind: 'claim', code: new URLSearchParams(search).get('code') ?? '' };
  return { kind: 'app' };
}

const goHome = () => window.history.replaceState(null, '', '/');

/**
 * Decides what this browser sees before the workspace: the app itself, a sign-in page, the owner
 * claim, an invite, or a note that this workspace only opens on its own computer.
 */
export function AccessGate({ children }: { children: (session: AccessSession, refresh: () => Promise<void>) => ReactNode }) {
  const [session, setSession] = useState<AccessSession | null>(null);
  const [offline, setOffline] = useState(false);
  const [route, setRoute] = useState<Route>(currentRoute);

  const refresh = useCallback(async () => {
    try {
      setSession(await accessApi.session());
      setOffline(false);
    } catch {
      // API unreachable: the app falls back to sample data, as before.
      setOffline(true);
    }
  }, []);

  useEffect(() => {
    const saved = localStorage.getItem('strata.theme');
    if (saved === 'light') document.documentElement.classList.remove('dark');
    else document.documentElement.classList.add('dark');
    void refresh();
  }, [refresh]);

  // Leave invite and claim URLs once they no longer apply.
  useEffect(() => {
    if (!session) return;
    const stale = (route.kind === 'invite' && session.user) || (route.kind === 'claim' && session.hasOwner);
    if (stale) {
      goHome();
      setRoute({ kind: 'app' });
    }
  }, [session, route]);

  const done = async () => {
    goHome();
    setRoute({ kind: 'app' });
    await refresh();
  };

  if (offline) return <>{children(OFFLINE_SESSION, refresh)}</>;
  if (!session) return <div className="h-screen bg-canvas" />;

  if (route.kind === 'invite' && !session.user) return <JoinPage token={route.token} onDone={done} />;
  // A new install asks for an account first; after that everyone signs in, solo or team.
  if (!session.hasOwner) return <ClaimPage session={session} code={route.kind === 'claim' ? route.code : ''} onDone={done} />;
  if (!session.user) return <SignInPage onDone={done} openSignup={!!session.openSignup} />;
  return <>{children(session, refresh)}</>;
}

const OFFLINE_SESSION: AccessSession = { mode: 'local', modeLocked: false, local: true, user: null, hasOwner: false, canClaimHere: false, blocked: false };

function Shell({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-h-screen bg-canvas flex items-center justify-center p-4">
      <div className="w-full max-w-[400px]">
        <div className="flex items-center gap-2.5 mb-8">
          <LogoMark />
          <span className="text-[14px] font-medium text-primary">Strata</span>
        </div>
        <h1 className="text-[20px] font-medium text-primary">{title}</h1>
        {subtitle && <p className="text-[13px] text-secondary mt-1.5 leading-relaxed">{subtitle}</p>}
        <div className="mt-6">{children}</div>
      </div>
    </div>
  );
}

const inputCls =
  'w-full h-9 px-3 rounded-[8px] bg-surface border border-hairline text-[13px] text-primary placeholder:text-muted outline-none focus:border-strong';

function Field(props: {
  label: string;
  type?: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete?: string;
  autoFocus?: boolean;
  placeholder?: string;
  required?: boolean;
  minLength?: number;
}) {
  return (
    <label className="block">
      <span className="block text-[12px] text-secondary mb-1.5">{props.label}</span>
      <input
        type={props.type ?? 'text'}
        value={props.value}
        required={props.required ?? true}
        minLength={props.minLength ?? (props.type === 'password' ? 8 : undefined)}
        autoFocus={props.autoFocus}
        autoComplete={props.autoComplete}
        placeholder={props.placeholder}
        onChange={(e) => props.onChange(e.target.value)}
        className={inputCls}
      />
    </label>
  );
}

function useSubmit(action: () => Promise<unknown>, onDone: () => Promise<void> | void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await action();
      await onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, submit };
}

function Submit({ busy, label }: { busy: boolean; label: string }) {
  return (
    <button type="submit" disabled={busy} className="w-full h-9 rounded-[8px] btn-primary text-[13px] font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50">
      <span>{busy ? 'One moment' : label}</span>
      {!busy && <ArrowRight className="w-3.5 h-3.5" strokeWidth={1.5} />}
    </button>
  );
}

const ErrorLine = ({ error }: { error: string | null }) =>
  error ? (
    <p role="alert" className="text-[12.5px] font-medium text-red-400 bg-red-500/10 border border-red-500/30 rounded-[8px] px-3 py-2">
      {error}
    </p>
  ) : null;

export function SignInPage({ onDone, openSignup = false }: { onDone: () => Promise<void>; openSignup?: boolean }) {
  const [signingUp, setSigningUp] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, submit } = useSubmit(() => (signingUp ? accessApi.signup({ name, email, password }) : accessApi.login({ email, password })), onDone);
  const switchLink = (label: string, to: boolean) => (
    <button type="button" onClick={() => setSigningUp(to)} className="text-secondary hover:text-primary underline underline-offset-2 cursor-pointer">
      {label}
    </button>
  );
  return (
    <Shell
      title={signingUp ? 'Create your account' : 'Sign in to Strata'}
      subtitle={signingUp ? 'Pick a name, email and password. You join as a member.' : 'Use the email and password you created your account with.'}
    >
      <form onSubmit={submit} className="space-y-3.5">
        {signingUp && <Field label="Name" value={name} onChange={setName} autoComplete="name" autoFocus />}
        <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" autoFocus={!signingUp} />
        <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete={signingUp ? 'new-password' : 'current-password'} />
        <ErrorLine error={error} />
        <Submit busy={busy} label={signingUp ? 'Create account' : 'Sign in'} />
      </form>
      {signingUp ? (
        <p className="text-[12px] text-muted mt-6 leading-relaxed">Already have an account? {switchLink('Sign in', false)}</p>
      ) : openSignup ? (
        <p className="text-[12px] text-muted mt-6 leading-relaxed">No account yet? {switchLink('Create one', true)}. Forgot your password? The owner can remove you so you can sign up again.</p>
      ) : (
        <p className="text-[12px] text-muted mt-6 leading-relaxed">No account yet? Ask the workspace owner for an invite link. Forgot your password? The owner can remove you and send a new invite.</p>
      )}
    </Shell>
  );
}

export function ClaimPage({ session, code: initialCode, onDone }: { session: AccessSession; code: string; onDone: () => Promise<void> }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState(initialCode);
  const needsCode = !session.canClaimHere;
  const { busy, error, submit } = useSubmit(() => accessApi.claim({ name, email, password, code: needsCode ? code : undefined }), onDone);
  return (
    <Shell
      title="Create your account"
      subtitle={
        needsCode
          ? 'This Strata has no owner yet. The claim link with its code is printed in the server log when Strata starts.'
          : 'Your work stays on this computer. You are the owner, so you decide later whether to bring a team in.'
      }
    >
      <form onSubmit={submit} className="space-y-3.5">
        {needsCode && <Field label="Claim code" value={code} onChange={setCode} placeholder="From the server log" autoFocus={!initialCode} />}
        <Field label="Your name" value={name} onChange={setName} autoComplete="name" autoFocus={!needsCode || !!initialCode} />
        <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" />
        <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="new-password" placeholder="At least 8 characters" />
        <ErrorLine error={error} />
        <Submit busy={busy} label="Create account" />
      </form>
    </Shell>
  );
}

export function JoinPage({ token, onDone }: { token: string; onDone: () => Promise<void> }) {
  const [info, setInfo] = useState<{ valid: boolean; invitedBy?: string } | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [joined, setJoined] = useState(false);
  const { busy, error, submit } = useSubmit(
    () => accessApi.join({ token, name, email, password }),
    () => setJoined(true)
  );

  useEffect(() => {
    accessApi.inviteInfo(token).then(setInfo, () => setInfo({ valid: false }));
  }, [token]);

  if (joined) {
    const first = name.trim().split(/\s+/)[0] || 'You';
    return (
      <div className="min-h-screen bg-canvas flex items-center justify-center p-4">
        <div className="w-full max-w-[540px] space-y-6">
          <div className="flex items-center gap-2.5">
            <LogoMark />
            <span className="text-[14px] font-medium text-primary">Strata</span>
          </div>
          <div>
            <h1 className="text-[20px] font-medium text-primary">Connect your AI accounts (optional)</h1>
            <p className="text-[13px] text-secondary mt-1.5 leading-relaxed">
              Welcome, {first}. You can sign in with your own ChatGPT, Claude, or Gemini account so your runs use your login (and switch between logins anytime on Canvas), or skip and use the team’s shared AI.
            </p>
          </div>
          <div className="p-4 rounded-[12px] bg-surface border border-hairline max-h-[55vh] overflow-y-auto">
            <AccountsPanel isTeam isOwner={false} memberNames={{}} defaultName={first} />
          </div>
          <div className="flex items-center justify-between gap-3 pt-1">
            <button
              type="button"
              onClick={() => void onDone()}
              className="h-9 px-4 rounded-[8px] border border-hairline text-[13px] text-secondary hover:text-primary cursor-pointer"
            >
              Skip for now
            </button>
            <button
              type="button"
              onClick={() => void onDone()}
              className="h-9 px-4 rounded-[8px] btn-primary text-[13px] font-medium flex items-center gap-1.5 cursor-pointer"
            >
              <span>Enter workspace</span>
              <ArrowRight className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!info) return <div className="h-screen bg-canvas" />;
  if (!info.valid) {
    return (
      <Shell title="This invite link no longer works" subtitle="Invite links work once and expire after 7 days. Ask the person who invited you for a new one.">
        <button onClick={() => void onDone()} className="h-9 px-4 rounded-[8px] border border-hairline text-[13px] text-secondary hover:text-primary cursor-pointer">
          Go to sign in
        </button>
      </Shell>
    );
  }
  return (
    <Shell title="Join the workspace" subtitle={`${info.invitedBy ?? 'The owner'} invited you to design and build together in Strata.`}>
      <form onSubmit={submit} className="space-y-3.5">
        <Field label="Your name" value={name} onChange={setName} autoComplete="name" autoFocus />
        <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" />
        <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="new-password" placeholder="At least 8 characters" />
        <ErrorLine error={error} />
        <Submit busy={busy} label="Join workspace" />
      </form>
    </Shell>
  );
}


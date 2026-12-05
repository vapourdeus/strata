import React, { useEffect, useState } from 'react';
import { api, post } from '../lib/api';

const inputClass =
  'w-full h-9 px-3 rounded-[8px] bg-canvas border border-hairline text-[13px] text-primary placeholder:text-muted outline-none focus:border-strong';

export interface EmailStatus {
  configured: boolean;
  source?: 'env' | 'app';
  host?: string;
  port?: number;
  user?: string;
  from?: string;
  hasPassword?: boolean;
}

const PRESETS: Record<string, { host: string; port: number; hint: string }> = {
  gmail: { host: 'smtp.gmail.com', port: 587, hint: 'Use your Gmail address and an app password (Google Account, Security, App passwords).' },
  outlook: { host: 'smtp.office365.com', port: 587, hint: 'Use your Microsoft 365 address and password. Your admin may need to allow SMTP sign-in.' },
  resend: { host: 'smtp.resend.com', port: 465, hint: 'Username is resend and the password is a Resend API key. Send from a domain you verified in Resend.' },
};

/** SMTP settings so invites go out from Strata. Only the owner can change them. */
export const EmailSetup: React.FC<{ isOwner: boolean; status: EmailStatus | null; onChanged: () => void }> = ({ isOwner, status, onChanged }) => {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ host: '', port: '587', user: '', pass: '', from: '' });
  const [hint, setHint] = useState('');
  const [testTo, setTestTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (status?.configured) setForm({ host: status.host ?? '', port: String(status.port ?? 587), user: status.user ?? '', pass: '', from: status.from ?? '' });
  }, [status]);

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    setMessage(null);
    try {
      setMessage(await fn());
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const summary = !status
    ? 'Checking'
    : !status.configured
      ? 'Not set up. Create invite links and send them yourself, or set up an SMTP server so Strata emails them.'
      : `Sending from ${status.from || status.user} through ${status.host}${status.source === 'env' ? ' (set in the server .env file)' : ''}`;

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[13px] font-medium text-primary">Email</h3>
        {isOwner && status?.source !== 'env' && (
          <button onClick={() => setEditing((v) => !v)} className="text-[12px] text-muted hover:text-primary cursor-pointer">
            {editing ? 'Cancel' : status?.configured ? 'Edit' : 'Set up'}
          </button>
        )}
      </div>
      <p className="text-[12.5px] text-secondary leading-relaxed">{summary}</p>

      {editing && (
        <form
          className="space-y-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await api('/api/settings/email', { method: 'PUT', json: { ...form, port: Number(form.port), pass: form.pass || undefined } });
              setEditing(false);
              onChanged();
              return 'Connected to the mail server and saved';
            });
          }}
        >
          <select
            aria-label="Email provider"
            defaultValue=""
            onChange={(e) => {
              const p = PRESETS[e.target.value];
              if (!p) return setHint('');
              setForm((f) => ({ ...f, host: p.host, port: String(p.port), user: e.target.value === 'resend' ? 'resend' : f.user }));
              setHint(p.hint);
            }}
            className={inputClass}
          >
            <option value="">Choose a provider or enter your own server</option>
            <option value="gmail">Gmail or Google Workspace</option>
            <option value="outlook">Outlook or Microsoft 365</option>
            <option value="resend">Resend</option>
          </select>
          {hint && <p className="text-[12px] text-muted leading-relaxed">{hint}</p>}
          <div className="flex gap-2">
            <input required value={form.host} onChange={set('host')} placeholder="SMTP server, e.g. smtp.example.com" aria-label="SMTP server" className={`${inputClass} flex-1 min-w-0`} />
            <input required value={form.port} onChange={set('port')} inputMode="numeric" placeholder="587" aria-label="Port" className={`${inputClass.replace('w-full', 'w-[88px]')} shrink-0 tabular-nums`} />
          </div>
          <input value={form.user} onChange={set('user')} autoComplete="off" placeholder="Username" aria-label="Username" className={inputClass} />
          <input
            type="password"
            value={form.pass}
            onChange={set('pass')}
            autoComplete="new-password"
            placeholder={status?.hasPassword ? 'Password (leave blank to keep the saved one)' : 'Password or app password'}
            aria-label="Password"
            className={inputClass}
          />
          <input value={form.from} onChange={set('from')} placeholder="From, e.g. Strata <team@example.com>" aria-label="From address" className={inputClass} />
          <button type="submit" disabled={busy || !form.host.trim()} className="h-9 px-4 rounded-[8px] btn-primary text-[13px] font-medium cursor-pointer disabled:opacity-40">
            {busy ? 'Checking connection' : 'Save'}
          </button>
        </form>
      )}

      {isOwner && status?.configured && !editing && (
        <div className="space-y-2">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await post('/api/settings/email/test', { to: testTo.trim() });
                return `Test email sent to ${testTo.trim()}`;
              });
            }}
          >
            <input type="email" required value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="Send a test to..." aria-label="Test email address" className={inputClass} />
            <button type="submit" disabled={busy || !testTo.trim()} className="h-9 px-3 rounded-[8px] bg-surface border border-hairline hover:border-strong text-[12.5px] text-primary shrink-0 cursor-pointer disabled:opacity-40">
              Send test
            </button>
          </form>
          {status.source === 'app' && (
            <button
              onClick={() => {
                if (!window.confirm('Stop sending email from Strata? You can still create invite links and send them yourself.')) return;
                void run(async () => {
                  await api('/api/settings/email', { method: 'DELETE' });
                  onChanged();
                  return 'Email settings removed';
                });
              }}
              className="text-[12px] text-muted hover:text-primary cursor-pointer"
            >
              Remove email settings
            </button>
          )}
        </div>
      )}
      {message && (
        <div role="status" className="text-[12px] text-secondary">
          {message}
        </div>
      )}
    </section>
  );
};

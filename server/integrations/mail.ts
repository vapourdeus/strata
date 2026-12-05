/* Outgoing email over SMTP (Gmail, Outlook, Resend, SendGrid, Postmark or your own server). */
import nodemailer from 'nodemailer';
import type { AppContext } from '../context';

/** Mail only needs settings and the database, so the access routes can use it too. */
export type MailContext = Pick<AppContext, 'config' | 'store'>;

export interface MailSettings {
  host: string;
  port: number;
  user: string;
  pass: string;
  /** Sender shown to recipients, for example `Strata <team@example.com>`. */
  from: string;
}

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

interface Transport {
  verify(): Promise<unknown>;
  sendMail(mail: Mail & { from: string }): Promise<unknown>;
}

const SETTING_KEY = 'mail';

// Port 465 speaks TLS from the first byte; 587 and 25 upgrade with STARTTLS.
let factory = (s: MailSettings): Transport =>
  nodemailer.createTransport({ host: s.host, port: s.port, secure: s.port === 465, auth: s.user ? { user: s.user, pass: s.pass } : undefined });

/** Tests swap in a transport that records mail instead of opening a connection. */
export function setMailTransportFactory(f: (s: MailSettings) => Transport) {
  factory = f;
}

/** `.env` wins over settings saved in the app, so a server admin can lock the setup. */
export async function mailSettings(ctx: MailContext): Promise<(MailSettings & { source: 'env' | 'app' }) | null> {
  const env = ctx.config.env;
  if (env.SMTP_HOST) {
    return {
      source: 'env',
      host: env.SMTP_HOST,
      port: Number(env.SMTP_PORT) || 587,
      user: env.SMTP_USER ?? '',
      pass: env.SMTP_PASS ?? '',
      from: env.SMTP_FROM || env.SMTP_USER || '',
    };
  }
  const saved = await ctx.store.getSetting<MailSettings>(SETTING_KEY);
  return saved ? { ...saved, source: 'app' } : null;
}

/** Check the server accepts these settings, then keep them. */
export async function saveMailSettings(ctx: MailContext, s: MailSettings): Promise<void> {
  await factory(s).verify();
  await ctx.store.setSetting(SETTING_KEY, s);
}

export async function clearMailSettings(ctx: MailContext): Promise<void> {
  await ctx.store.setSetting(SETTING_KEY, null);
}

export async function sendMail(ctx: MailContext, mail: Mail): Promise<void> {
  const s = await mailSettings(ctx);
  if (!s) throw new Error('Email is not set up');
  await factory(s).sendMail({ ...mail, from: s.from || s.user });
}

const escapeHtml = (v: string) => v.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

export function inviteMail(to: string, inviterName: string, url: string): Mail {
  const subject = `${inviterName} invited you to Strata`;
  const text = `${inviterName} invited you to their Strata workspace.\n\nJoin here: ${url}\n\nThe link works once and expires in 7 days.`;
  const html = `<p>${escapeHtml(inviterName)} invited you to their Strata workspace.</p>
<p><a href="${escapeHtml(url)}">Join the workspace</a></p>
<p style="color:#6b6b72;font-size:13px">The link works once and expires in 7 days. If the button does not work, open ${escapeHtml(url)}</p>`;
  return { to, subject, text, html };
}

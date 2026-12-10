/* Invite emails over SMTP. Settings live in the database unless SMTP_* env vars set them; the password is never sent back. */
import nodemailer from 'nodemailer';
import type { Store } from '../db/store';
import { decryptSecret, encryptSecret } from '../crypto';

export type MailPreset = 'gmail' | 'outlook' | 'resend' | 'custom';

export interface MailSettings {
  preset: MailPreset;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass?: string;
  from: string;
}

export interface MailView extends Omit<MailSettings, 'pass'> {
  configured: boolean;
  locked: boolean;
  hasPassword: boolean;
}

export const PRESETS: Record<Exclude<MailPreset, 'custom'>, { host: string; port: number; secure: boolean; user?: string; help: string }> = {
  gmail: { host: 'smtp.gmail.com', port: 465, secure: true, help: 'Use your Gmail address and an app password from myaccount.google.com/apppasswords.' },
  outlook: { host: 'smtp.office365.com', port: 587, secure: false, help: 'Use your Outlook or Microsoft 365 address and password. Your admin may need to allow SMTP sign-in.' },
  resend: { host: 'smtp.resend.com', port: 465, secure: true, user: 'resend', help: 'Use an API key from resend.com as the password, and a from address on a domain you verified there.' },
};

type Transport = { verify: () => Promise<unknown>; sendMail: (m: Record<string, unknown>) => Promise<unknown> };
export type TransportFactory = (s: MailSettings) => Transport;

const KEY = 'smtp';
const empty: MailSettings = { preset: 'gmail', host: PRESETS.gmail.host, port: PRESETS.gmail.port, secure: true, user: '', from: '' };

export class MailService {
  constructor(
    private store: Store,
    private env: Record<string, string | undefined>,
    private transport: TransportFactory = (s) =>
      nodemailer.createTransport({ host: s.host, port: s.port, secure: s.secure, auth: s.user ? { user: s.user, pass: s.pass } : undefined }) as unknown as Transport,
    private dataDir = env.STRATA_DATA_DIR || './data'
  ) {}

  /** SMTP_HOST in the environment means the server decides, and Settings shows it read only. */
  get locked(): boolean {
    return !!this.env.SMTP_HOST;
  }

  async settings(): Promise<MailSettings> {
    if (this.locked) {
      const port = Number(this.env.SMTP_PORT ?? 587);
      return {
        preset: 'custom',
        host: this.env.SMTP_HOST!,
        port,
        secure: this.env.SMTP_SECURE ? this.env.SMTP_SECURE === 'true' : port === 465,
        user: this.env.SMTP_USER ?? '',
        pass: this.env.SMTP_PASS,
        from: this.env.SMTP_FROM ?? this.env.SMTP_USER ?? '',
      };
    }
    const stored = await this.store.getSetting<MailSettings>(KEY);
    const merged = { ...empty, ...stored };
    if (merged.pass) merged.pass = decryptSecret(merged.pass, this.dataDir, this.env.STRATA_SECRET_KEY);
    return merged;
  }

  async view(): Promise<MailView> {
    const { pass, ...rest } = await this.settings();
    return { ...rest, configured: !!(rest.host && rest.from && (pass || !rest.user)), locked: this.locked, hasPassword: !!pass };
  }

  /** Save settings. An empty password keeps the one already saved. */
  async save(input: Partial<MailSettings>): Promise<MailView> {
    if (this.locked) throw new Error('Email is set by SMTP_HOST on the server, so it is changed there');
    const current = await this.settings();
    const preset = input.preset ?? current.preset;
    const base = preset !== 'custom' ? PRESETS[preset] : undefined;
    const next: MailSettings = {
      preset,
      host: (base?.host ?? input.host ?? current.host).trim(),
      port: base?.port ?? input.port ?? current.port,
      secure: base?.secure ?? input.secure ?? current.secure,
      user: (base?.user ?? input.user ?? current.user).trim(),
      from: (input.from ?? current.from).trim(),
      ...(input.pass ? { pass: input.pass } : current.pass ? { pass: current.pass } : {}),
    };
    const toSave: MailSettings = {
      ...next,
      ...(next.pass ? { pass: encryptSecret(next.pass, this.dataDir, this.env.STRATA_SECRET_KEY) } : {}),
    };
    await this.store.setSetting(KEY, toSave);
    return this.view();
  }

  async verify(): Promise<void> {
    const s = await this.settings();
    if (!s.host || !s.from) throw new Error('Fill in the server and the from address first');
    await this.transport(s).verify();
  }

  async send(msg: { to: string; subject: string; text: string; html?: string }): Promise<void> {
    const s = await this.settings();
    if (!(await this.view()).configured) throw new Error('Set up email in Settings first');
    await this.transport(s).sendMail({ from: s.from, ...msg });
  }
}

/** The invite email, in plain words. */
export function inviteEmail(opts: { workspace: string; inviter: string; link: string }) {
  const subject = `${opts.inviter} invited you to ${opts.workspace} on Strata`;
  const text = `${opts.inviter} invited you to work together in ${opts.workspace} on Strata.\n\nOpen this link to create your account:\n${opts.link}\n\nThe link works once and expires in 7 days.`;
  const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);
  const html = `<p>${esc(opts.inviter)} invited you to work together in ${esc(opts.workspace)} on Strata.</p><p><a href="${esc(opts.link)}">Create your account</a></p><p style="color:#777">The link works once and expires in 7 days.</p>`;
  return { subject, text, html };
}

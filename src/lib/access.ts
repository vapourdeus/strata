import { api, post } from './api';

export type AccessMode = 'local' | 'team' | 'public';
export type AccessRole = 'owner' | 'member' | 'viewer' | 'guest';

export interface AccessUser {
  id: string;
  memberId: string;
  name: string;
  email: string;
  role: AccessRole;
  createdAt: string;
}

export interface AccessSession {
  mode: AccessMode;
  modeLocked: boolean;
  /** This browser is on the computer Strata runs on. */
  local: boolean;
  user: AccessUser | null;
  hasOwner: boolean;
  /** Anyone who can reach the server may create a member account. The owner turns this on. */
  openSignup?: boolean;
  canClaimHere: boolean;
  /** Just me mode, opened from another device. */
  blocked: boolean;
  /** The owner has not finished onboarding. */
  needsSetup?: boolean;
  workspaceName?: string;
  address?: { url: string; isLocal: boolean; locked: boolean; reach: Reach } | null;
  /** True for the owner when stored secrets cannot be decrypted with the current encryption key. */
  secretsUnreadable?: boolean;
}

export type Reach = 'local' | 'tailscale' | 'server';

export interface AddressStatus {
  url: string;
  locked: boolean;
  reach: Reach;
  isLocal: boolean;
  insecure: boolean;
  tailscale?: { found: boolean; running: boolean; dnsName?: string; ip?: string; httpsUrl?: string; directUrl?: string; suggested?: string };
}

export interface InviteSummary {
  id: string;
  role: AccessRole;
  createdAt: number;
  expiresAt: number;
}

export interface ShareStatus {
  serverDeployment: boolean;
  publicUrl: string;
  web: { state: 'ready' | 'building' | 'missing' | 'error'; detail?: string };
  lan: { active: boolean; port: number; urls: string[]; error?: string };
  tailscale: { installed: boolean; running: boolean; active: boolean; url?: string; error?: string };
  cloudflare: { installed: boolean; active: boolean; starting: boolean; url?: string; error?: string };
  installHints: { tailscale: string; cloudflare: string };
}

export type Credentials = { name?: string; email: string; password: string };

export interface MailView {
  preset: 'gmail' | 'outlook' | 'resend' | 'custom';
  host: string;
  port: number;
  secure: boolean;
  user: string;
  from: string;
  configured: boolean;
  locked: boolean;
  hasPassword: boolean;
}

export const accessApi = {
  session: () => api<AccessSession>('/api/access/session'),
  claim: (body: Credentials & { code?: string }) => post<{ user: AccessUser }>('/api/access/claim', body),
  login: (body: Credentials) => post<{ user: AccessUser }>('/api/access/login', body),
  logout: () => post('/api/access/logout'),
  inviteInfo: (token: string) => api<{ valid: boolean; role?: string; invitedBy?: string }>(`/api/access/invite-info?token=${encodeURIComponent(token)}`),
  join: (body: Credentials & { token: string }) => post<{ user: AccessUser }>('/api/access/join', body),
  signup: (body: Credentials) => post<{ user: AccessUser }>('/api/access/signup', body),
  setOpenSignup: (open: boolean) => post<{ openSignup: boolean }>('/api/access/signup-setting', { open }),
  members: () => api<{ users: AccessUser[]; invites: InviteSummary[] }>('/api/access/members'),
  setMode: (mode: AccessMode) => post<{ mode: AccessMode }>('/api/access/mode', { mode }),
  invite: (role: AccessRole = 'member', email?: string) =>
    post<{ token: string; link: string; expiresAt: number; emailed?: boolean; emailError?: string; invites: InviteSummary[] }>('/api/access/invites', { role, ...(email ? { email } : {}) }),
  mail: () => api<{ mail: MailView; presets: Record<string, { host: string; port: number; secure: boolean; user?: string; help: string }> }>('/api/access/mail'),
  saveMail: (body: Partial<MailView> & { pass?: string }) => api<{ mail: MailView }>('/api/access/mail', { method: 'PUT', json: body }),
  verifyMail: () => post<{ ok: boolean; error?: string }>('/api/access/mail/verify'),
  testMail: (to: string) => post<{ ok: boolean; error?: string }>('/api/access/mail/test', { to }),
  address: () => api<AddressStatus>('/api/access/address'),
  setAddress: (reach: Reach, url?: string, opts?: { autoEnable?: boolean; tailscaleMode?: 'https' | 'direct' }) =>
    post<AddressStatus>('/api/access/address', { reach, url, ...(opts ?? {}) }),
  workspace: (body: { name?: string; mode?: 'local' | 'team'; setupDone?: boolean }) => post<{ ok: boolean; mode: AccessMode; workspaceName: string }>('/api/access/workspace', body),
  revokeInvite: (id: string) => api<{ invites: InviteSummary[] }>(`/api/access/invites/${id}`, { method: 'DELETE' }),
  removeUser: (id: string) => api<{ users: AccessUser[] }>(`/api/access/users/${id}`, { method: 'DELETE' }),
  share: () => api<ShareStatus>('/api/access/share'),
  shareAction: (route: 'lan' | 'tailscale' | 'cloudflare', action: 'start' | 'stop') => post<ShareStatus>(`/api/access/share/${route}/${action}`),
};

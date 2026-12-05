import { api, post } from './api';

export type AccessMode = 'local' | 'team' | 'public';

export interface AccessUser {
  id: string;
  memberId: string;
  name: string;
  email: string;
  role: 'owner' | 'member';
  createdAt: string;
}

export interface AccessSession {
  mode: AccessMode;
  modeLocked: boolean;
  /** This browser is on the computer Strata runs on. */
  local: boolean;
  user: AccessUser | null;
  hasOwner: boolean;
  canClaimHere: boolean;
  /** Just me mode, opened from another device. */
  blocked: boolean;
}

export interface InviteSummary {
  id: string;
  role: 'owner' | 'member';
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

export const accessApi = {
  session: () => api<AccessSession>('/api/access/session'),
  claim: (body: Credentials & { code?: string }) => post<{ user: AccessUser }>('/api/access/claim', body),
  login: (body: Credentials) => post<{ user: AccessUser }>('/api/access/login', body),
  logout: () => post('/api/access/logout'),
  inviteInfo: (token: string) => api<{ valid: boolean; role?: string; invitedBy?: string }>(`/api/access/invite-info?token=${encodeURIComponent(token)}`),
  join: (body: Credentials & { token: string }) => post<{ user: AccessUser }>('/api/access/join', body),
  members: () => api<{ users: AccessUser[]; invites: InviteSummary[] }>('/api/access/members'),
  setMode: (mode: AccessMode) => post<{ mode: AccessMode }>('/api/access/mode', { mode }),
  invite: (role: 'member' | 'owner' = 'member') => post<{ token: string; expiresAt: number; invites: InviteSummary[] }>('/api/access/invites', { role }),
  /** Create an invite and have the server email the link, built on the address `base`. */
  emailInvite: (email: string, base: string) =>
    post<{ token: string; sent: boolean; sendError?: string; invites: InviteSummary[] }>('/api/access/invites', { role: 'member', email, base }),
  revokeInvite: (id: string) => api<{ invites: InviteSummary[] }>(`/api/access/invites/${id}`, { method: 'DELETE' }),
  removeUser: (id: string) => api<{ users: AccessUser[] }>(`/api/access/users/${id}`, { method: 'DELETE' }),
  share: () => api<ShareStatus>('/api/access/share'),
  shareAction: (route: 'lan' | 'tailscale' | 'cloudflare', action: 'start' | 'stop') => post<ShareStatus>(`/api/access/share/${route}/${action}`),
};

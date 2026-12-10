import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { and, eq, gt, isNull, lt } from 'drizzle-orm';
import type { Project } from '../../src/types/strata';
import type { Config } from '../config';
import type { Store } from '../db/store';
import { invites, members, sessions, users } from '../db/schema';
import { uid } from '../util';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

/**
 * Who can open this workspace.
 *   local   Just me: no sign-in, only this computer.
 *   team    Team: sign-in required, reachable over Wi-Fi, Tailscale or a tunnel.
 *   public  Public server: sign-in required, served on its own domain over HTTPS.
 */
export type AccessMode = 'local' | 'team' | 'public';
export type Role = 'owner' | 'member' | 'viewer' | 'guest';

const VALID_ROLES = new Set<Role>(['owner', 'member', 'viewer', 'guest']);
const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner',
  member: 'Member',
  viewer: 'Viewer',
  guest: 'Guest',
};

/**
 * Determine whether a signed-in user can view a project.
 * Owners (and local unauthenticated setup) see every project.
 * If project.access is set and non-empty, only listed members may see it.
 * Guests only see projects where they are explicitly listed in project.access.
 */
export function canAccessProject(
  user: Pick<UserView, 'role' | 'memberId'> | undefined,
  project: Pick<Project, 'id' | 'access'>
): boolean {
  if (!user || user.role === 'owner') return true;
  if (project.access && project.access.length > 0) {
    return project.access.some((entry) => entry.memberId === user.memberId);
  }
  if (user.role === 'guest') return false;
  return true;
}

export interface UserView {
  id: string;
  memberId: string;
  name: string;
  email: string;
  role: Role;
  createdAt: string;
}

export const SESSION_COOKIE = 'strata_session';
const SESSION_DAYS = 30;
const INVITE_DAYS = 7;

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(24).toString('base64url');

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 32);
  return `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, saltB64, hashB64] = stored.split('$');
  if (kind !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64url');
  const actual = await scrypt(password, Buffer.from(saltB64, 'base64url'), expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('') || 'U';

export class AccessError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 429 = 400
  ) {
    super(message);
  }
}

export class AccessService {
  /** One-time code that lets someone claim ownership of a server they cannot reach from localhost. */
  claimCode: string | null = null;
  private attempts = new Map<string, { count: number; at: number }>();

  constructor(
    private store: Store,
    private config: Config
  ) {}

  /** A mode fixed by STRATA_MODE cannot be changed from the app. */
  get modeLocked(): boolean {
    return !!this.envMode;
  }

  private get envMode(): AccessMode | undefined {
    const m = this.config.env.STRATA_MODE;
    return m === 'local' || m === 'team' || m === 'public' ? m : undefined;
  }

  async mode(): Promise<AccessMode> {
    return this.envMode ?? (await this.store.getSetting<AccessMode>('accessMode')) ?? 'local';
  }

  async setMode(mode: AccessMode): Promise<void> {
    const current = await this.mode();
    if (this.modeLocked) {
      if (mode === current) return;
      throw new AccessError('The server sets this mode with STRATA_MODE', 409);
    }
    if (mode === 'public') throw new AccessError('Public mode is for servers. Set STRATA_MODE=public where you deploy.', 400);
    if (mode !== 'local' && !(await this.owner())) throw new AccessError('Create the owner account first', 409);
    await this.store.setSetting('accessMode', mode);
  }

  async owner(): Promise<UserView | undefined> {
    const [row] = await this.store.db.select().from(users).where(eq(users.role, 'owner'));
    return row ? this.view(row) : undefined;
  }

  /** Make sure a claim code exists while the workspace has no owner; returns it for the startup log. */
  async ensureClaimCode(): Promise<string | null> {
    if (await this.owner()) {
      this.claimCode = null;
      return null;
    }
    this.claimCode ??= randomBytes(9).toString('base64url');
    return this.claimCode;
  }

  private view(row: typeof users.$inferSelect): UserView {
    return { id: row.id, memberId: row.memberId, name: row.name, email: row.email, role: row.role as Role, createdAt: row.createdAt };
  }

  async listUsers(): Promise<UserView[]> {
    const rows = await this.store.db.select().from(users);
    return rows.map((r) => this.view(r)).sort((a, b) => (a.role === b.role ? a.createdAt.localeCompare(b.createdAt) : a.role === 'owner' ? -1 : 1));
  }

  private validate(input: { name?: string; email?: string; password?: string }) {
    const name = (input.name ?? '').trim();
    const email = (input.email ?? '').trim().toLowerCase();
    const password = input.password ?? '';
    if (!name || name.length > 60) throw new AccessError('Enter your name');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AccessError('Enter a valid email address');
    if (password.length < 8) throw new AccessError('Use a password of at least 8 characters');
    return { name, email, password };
  }

  private async createUser(input: { name?: string; email?: string; password?: string }, role: Role): Promise<UserView> {
    const { name, email, password } = this.validate(input);
    const [taken] = await this.store.db.select({ id: users.id }).from(users).where(eq(users.email, email));
    if (taken) throw new AccessError('An account with this email already exists. Sign in instead.', 409);
    const memberId = uid('m');
    const handle = `@${name.split(/\s+/)[0]!.toLowerCase().replace(/[^a-z0-9]/g, '') || 'member'}`;
    await this.store.db.insert(members).values({ id: memberId, name, handle, role: ROLE_LABELS[role] ?? 'Member', initials: initialsOf(name) });
    const row = { id: uid('u'), memberId, name, email, passwordHash: await hashPassword(password), role, createdAt: new Date().toISOString() };
    await this.store.db.insert(users).values(row);
    return this.view(row);
  }

  private claimLock: Promise<unknown> = Promise.resolve();

  /** Create the owner. Allowed from this computer, or anywhere with the claim code from the server log. */
  async claim(input: { name?: string; email?: string; password?: string; code?: string }, fromThisComputer: boolean): Promise<UserView> {
    const runClaim = async () => {
      if (await this.owner()) throw new AccessError('This workspace already has an owner. Sign in instead.', 409);
      if (!fromThisComputer) {
        const code = (input.code ?? '').trim();
        const expected = this.claimCode;
        if (!expected || code.length !== expected.length || !timingSafeEqual(Buffer.from(code), Buffer.from(expected))) {
          throw new AccessError('That claim code is not valid. Copy the claim link from the server log.', 403);
        }
      }
      const user = await this.createUser(input, 'owner');
      this.claimCode = null;
      return user;
    };
    const next = this.claimLock.catch(() => undefined).then(runClaim);
    this.claimLock = next;
    return next;
  }

  /** Very small rate limit for password guesses: 10 attempts per key per 10 minutes. */
  private throttle(key: string) {
    const now = Date.now();
    if (this.attempts.size > 500) {
      for (const [k, v] of this.attempts) if (now - v.at > 10 * 60_000) this.attempts.delete(k);
    }
    const a = this.attempts.get(key);
    if (!a || now - a.at > 10 * 60_000) {
      this.attempts.set(key, { count: 1, at: now });
      return;
    }
    a.count += 1;
    if (a.count > 10) throw new AccessError('Too many attempts. Wait a few minutes and try again.', 429);
  }

  async login(emailRaw: string, password: string, clientKey: string): Promise<UserView> {
    const email = (emailRaw ?? '').trim().toLowerCase();
    this.throttle(`${clientKey}|${email}`);
    const [row] = await this.store.db.select().from(users).where(eq(users.email, email));
    if (!row || !(await verifyPassword(password ?? '', row.passwordHash))) throw new AccessError('Email or password is incorrect', 401);
    return this.view(row);
  }

  async startSession(userId: string): Promise<{ token: string; maxAge: number }> {
    const t = token();
    const now = Date.now();
    const maxAge = SESSION_DAYS * 86_400;
    await this.store.db.insert(sessions).values({ id: sha256(t), userId, createdAt: now, expiresAt: now + maxAge * 1000 });
    await this.store.db.delete(sessions).where(lt(sessions.expiresAt, now));
    return { token: t, maxAge };
  }

  async userForSession(t: string | undefined): Promise<UserView | undefined> {
    if (!t) return undefined;
    const [s] = await this.store.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.id, sha256(t)), gt(sessions.expiresAt, Date.now())));
    if (!s) return undefined;
    const [row] = await this.store.db.select().from(users).where(eq(users.id, s.userId));
    return row ? this.view(row) : undefined;
  }

  async endSession(t: string | undefined): Promise<void> {
    if (t) await this.store.db.delete(sessions).where(eq(sessions.id, sha256(t)));
  }

  async createInvite(createdBy: string, role: Role = 'member'): Promise<{ token: string; expiresAt: number }> {
    if (!VALID_ROLES.has(role)) throw new AccessError('Unknown role');
    const t = token();
    const now = Date.now();
    const expiresAt = now + INVITE_DAYS * 86_400_000;
    await this.store.db.insert(invites).values({ id: sha256(t), role, createdBy, createdAt: now, expiresAt, usedAt: null, usedBy: null });
    return { token: t, expiresAt };
  }

  async listInvites() {
    const rows = await this.store.db
      .select()
      .from(invites)
      .where(and(isNull(invites.usedAt), gt(invites.expiresAt, Date.now())));
    return rows.map((r) => ({ id: r.id.slice(0, 12), role: r.role as Role, createdAt: r.createdAt, expiresAt: r.expiresAt }));
  }

  async revokeInvite(shortId: string): Promise<void> {
    const rows = await this.store.db.select({ id: invites.id }).from(invites);
    const hit = rows.find((r) => r.id.startsWith(shortId) && shortId.length >= 12);
    if (!hit) throw new AccessError('Invite not found', 404);
    await this.store.db.delete(invites).where(eq(invites.id, hit.id));
  }

  async inviteInfo(t: string): Promise<{ valid: boolean; role?: Role; invitedBy?: string }> {
    const [row] = await this.store.db.select().from(invites).where(eq(invites.id, sha256(t)));
    if (!row || row.usedAt || row.expiresAt < Date.now()) return { valid: false };
    const [by] = await this.store.db.select().from(users).where(eq(users.id, row.createdBy));
    return { valid: true, role: row.role as Role, invitedBy: by?.name };
  }

  async acceptInvite(t: string, input: { name?: string; email?: string; password?: string }): Promise<UserView> {
    const inviteId = sha256(t);
    const now = Date.now();
    const [row] = await this.store.db.select().from(invites).where(eq(invites.id, inviteId));
    if (!row || row.usedAt || row.expiresAt < now) throw new AccessError('This invite link has expired or was already used. Ask for a new one.', 410);
    // Validate input and atomically claim the single-use invite before creating the user so concurrent calls cannot reuse it.
    const name = (input.name ?? '').trim();
    const email = (input.email ?? '').trim().toLowerCase();
    const password = input.password ?? '';
    if (!name || name.length > 80) throw new AccessError('Enter your name');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AccessError('Enter a valid email address');
    if (password.length < 8) throw new AccessError('Use a password of at least 8 characters');
    const [existing] = await this.store.db.select({ id: users.id }).from(users).where(eq(users.email, email));
    if (existing) throw new AccessError('An account with that email already exists', 409);

    const claimed = await this.store.db
      .update(invites)
      .set({ usedAt: now })
      .where(and(eq(invites.id, row.id), isNull(invites.usedAt), gt(invites.expiresAt, now)))
      .returning({ id: invites.id });
    if (!claimed.length) throw new AccessError('This invite link has expired or was already used. Ask for a new one.', 410);
    try {
      const targetRole: Role = VALID_ROLES.has(row.role as Role) ? (row.role as Role) : 'member';
      const user = await this.createUser(input, targetRole);
      await this.store.db.update(invites).set({ usedBy: user.id }).where(eq(invites.id, row.id));
      return user;
    } catch (err) {
      await this.store.db.update(invites).set({ usedAt: null }).where(eq(invites.id, row.id)).catch(() => undefined);
      throw err;
    }
  }

  /** Off unless the owner turns it on, so a server open to the internet does not let strangers in. */
  async openSignup(): Promise<boolean> {
    return (await this.mode()) !== 'local' && ((await this.store.getSetting<boolean>('openSignup')) ?? false);
  }

  async signup(input: { name?: string; email?: string; password?: string }): Promise<UserView> {
    if (!(await this.owner())) throw new AccessError('This Strata is not set up yet.', 403);
    if (!(await this.openSignup())) throw new AccessError('Sign-up is off. Ask the workspace owner for an invite link.', 403);
    return this.createUser(input, 'member');
  }

  async removeUser(id: string, by: UserView): Promise<void> {
    if (id === by.id) throw new AccessError('You cannot remove yourself');
    const [row] = await this.store.db.select().from(users).where(eq(users.id, id));
    if (!row) throw new AccessError('Member not found', 404);
    await this.store.db.delete(sessions).where(eq(sessions.userId, id));
    await this.store.db.delete(users).where(eq(users.id, id));
  }
}

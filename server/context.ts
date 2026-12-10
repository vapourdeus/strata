import type { Change } from '../src/types/strata';
import type { AccessService } from './access/service';
import type { ShareService } from './access/share';
import type { AddressService } from './access/address';
import type { AuthService } from './auth/oauth';
import type { Config } from './config';
import type { Store } from './db/store';
import type { Hub } from './events';
import type { Orchestrator } from './runners/orchestrator';
import type { AccountPool } from './runners/accounts';
import type { MailService } from './access/mail';
import type { GitHubClient } from './integrations/github';
import type { PreviewManager } from './preview/manager';
import { recordAudit } from './audit';
import { actingMember } from './runners/accounts';

export interface AppContext {
  config: Config;
  store: Store;
  hub: Hub;
  auth: AuthService;
  access: AccessService;
  share: ShareService;
  address: AddressService;
  runners: Orchestrator;
  accounts: AccountPool;
  mail: MailService;
  previews?: PreviewManager;
  /** Optional override for tests to inject a mocked GitHubClient. */
  githubClient?: (token: string) => GitHubClient;
  fetch: typeof fetch;
  /** Background jobs (generation, agent runs, syncs) so tests can await them. */
  jobs: Set<Promise<unknown>>;
}

/** Persist changes and broadcast them to every connected browser. */
export async function commit(ctx: AppContext, changes: Change[], origin?: string): Promise<Change[]> {
  const out = await ctx.store.apply(changes);
  ctx.hub.broadcast(out, origin);
  const actorId = actingMember.getStore() ?? null;
  for (const ch of out) {
    const entityId = ch.op === 'upsert' ? ch.item.id : ch.id;
    const projectId =
      ch.collection === 'projects'
        ? entityId
        : ch.op === 'upsert'
          ? ((ch.item as { projectId?: string }).projectId ?? null)
          : null;
    await recordAudit(ctx.store, {
      actorId,
      action: `entity.${ch.op}`,
      collection: ch.collection,
      entityId,
      projectId,
    }).catch(() => undefined);
  }
  return out;
}

/** Track a background job; errors are logged instead of crashing the server. */
export function background(ctx: AppContext, label: string, fn: () => Promise<unknown>): Promise<unknown> {
  const p = fn().catch((e) => {
    console.error(`[strata] ${label} failed:`, e);
    ctx.hub.notice(`${label} failed: ${(e as Error).message}`.slice(0, 200));
  });
  ctx.jobs.add(p);
  void p.finally(() => ctx.jobs.delete(p));
  return p;
}

export async function settle(ctx: AppContext): Promise<void> {
  while (ctx.jobs.size) await Promise.all([...ctx.jobs]);
}

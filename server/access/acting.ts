import { AsyncLocalStorage } from 'node:async_hooks';

/** Who a request acts for: a member id, and whether they own the workspace. */
export interface Actor {
  id: string;
  isOwner: boolean;
}

/**
 * Set once per request by the access guard. Background work the request starts (chat replies,
 * canvas drafts, agent runs) inherits it, so runs use that person's own AI accounts.
 */
export const actingMember = new AsyncLocalStorage<Actor>();

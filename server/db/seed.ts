import { MEMBERS } from '../../src/lib/members';
import type { ConnectorItem } from '../../src/types/strata';
import { members } from './schema';
import type { Store } from './store';

const CONNECTORS: ConnectorItem[] = [
  { id: 'conn-github', name: 'GitHub', category: 'Core', status: 'available', kind: 'native', detail: 'Syncs branches, pull requests, CI checks and direct merges (native adapter)' },
  { id: 'conn-gdrive', name: 'Google Drive', category: 'Storage', status: 'available', kind: 'native', detail: 'Two-way folder mirror for Files via Drive API v3 delta sync' },
  { id: 'conn-sharepoint', name: 'SharePoint / OneDrive', category: 'Storage', status: 'available', kind: 'native', detail: 'Two-way document library mirror via Microsoft Graph delta' },
  { id: 'conn-composio', name: 'Composio', category: 'Bridge', status: 'available', kind: 'composio', detail: 'Optional bridge to other SaaS tools. Set COMPOSIO_API_KEY to enable.' },
];

/** Native connectors and the placeholder team exist on every install. Nothing else is premade. */
export async function ensureConnectors(store: Store): Promise<void> {
  const have = new Set((await store.all('connectors')).map((c) => c.id));
  for (const c of CONNECTORS) if (!have.has(c.id)) await store.save('connectors', c);
  for (const m of Object.values(MEMBERS)) await store.db.insert(members).values(m).onConflictDoNothing();
}

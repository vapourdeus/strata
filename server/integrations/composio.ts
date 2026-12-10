/* Optional Composio bridge: active when a key is set in .env (COMPOSIO_API_KEY) or added in Connectors. */

const API = 'https://backend.composio.dev/api/v3.1';

/** Connections belong to this one Composio user, so the whole workspace shares them. */
export const COMPOSIO_USER = 'strata-workspace';

/** Apps offered in Connectors once Composio is connected (Composio toolkit slugs). */
export const COMPOSIO_APPS: { slug: string; name: string }[] = [
  { slug: 'github', name: 'GitHub' },
  { slug: 'gitlab', name: 'GitLab' },
  { slug: 'slack', name: 'Slack' },
  { slug: 'googledrive', name: 'Google Drive' },
  { slug: 'notion', name: 'Notion' },
  { slug: 'linear', name: 'Linear' },
  { slug: 'jira', name: 'Jira' },
  { slug: 'gmail', name: 'Gmail' },
  { slug: 'googlecalendar', name: 'Google Calendar' },
  { slug: 'figma', name: 'Figma' },
  { slug: 'discord', name: 'Discord' },
  { slug: 'asana', name: 'Asana' },
];

export interface ComposioToolkit {
  slug: string;
  name: string;
}

export interface ComposioConnection {
  id: string;
  slug: string;
  status: string;
}

export class ComposioBridge {
  constructor(
    private apiKey: string | undefined,
    private fetchFn: typeof fetch = fetch
  ) {}

  get enabled(): boolean {
    return !!this.apiKey;
  }

  private async call<T>(path: string, init: RequestInit = {}): Promise<T> {
    if (!this.apiKey) throw new Error('Add a Composio API key in Connectors to enable the Composio bridge');
    const res = await this.fetchFn(`${API}${path}`, {
      ...init,
      headers: { 'x-api-key': this.apiKey, accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}) },
    });
    if (!res.ok) {
      const text = await res.text();
      let message = text.slice(0, 200);
      try {
        message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message;
      } catch {
        /* not JSON */
      }
      throw new Error(`Composio ${res.status}: ${message}`);
    }
    return (res.status === 204 ? {} : await res.json()) as T;
  }

  async toolkits(limit = 50): Promise<ComposioToolkit[]> {
    const body = await this.call<{ items?: { slug: string; name: string }[] }>(`/toolkits?limit=${limit}`);
    return (body.items ?? []).map((i) => ({ slug: i.slug, name: i.name }));
  }

  /** Every connection of the workspace user, any status. */
  async connections(): Promise<ComposioConnection[]> {
    const body = await this.call<{ items?: { id: string; status: string; toolkit?: { slug?: string } }[] }>(
      `/connected_accounts?user_ids=${encodeURIComponent(COMPOSIO_USER)}&limit=200`
    );
    return (body.items ?? []).map((i) => ({ id: i.id, slug: i.toolkit?.slug ?? '', status: i.status }));
  }

  /** Reuse the project's Composio-managed auth config for an app, or create one. */
  private async authConfig(slug: string): Promise<string> {
    const list = await this.call<{ items?: { id: string; status?: string; toolkit?: { slug?: string } }[] }>(
      `/auth_configs?toolkit_slug=${encodeURIComponent(slug)}&is_composio_managed=true`
    );
    const hit = (list.items ?? []).find((i) => i.toolkit?.slug === slug && i.status !== 'DISABLED');
    if (hit) return hit.id;
    const made = await this.call<{ auth_config: { id: string } }>('/auth_configs', {
      method: 'POST',
      body: JSON.stringify({ toolkit: { slug }, auth_config: { type: 'use_composio_managed_auth' } }),
    });
    return made.auth_config.id;
  }

  /** A Composio-hosted sign-in page for the app; the connection appears once the user finishes. */
  async connectLink(slug: string, callbackUrl: string): Promise<{ url: string; accountId: string }> {
    const link = await this.call<{ redirect_url?: string; redirectUrl?: string; connected_account_id?: string; connectedAccountId?: string }>(
      '/connected_accounts/link',
      {
        method: 'POST',
        body: JSON.stringify({ auth_config_id: await this.authConfig(slug), user_id: COMPOSIO_USER, callback_url: callbackUrl }),
      }
    );
    const url = link.redirect_url ?? link.redirectUrl;
    if (!url) throw new Error('Composio did not return a sign-in URL');
    return { url, accountId: link.connected_account_id ?? link.connectedAccountId ?? '' };
  }

  async disconnect(accountId: string): Promise<void> {
    await this.call(`/connected_accounts/${encodeURIComponent(accountId)}`, { method: 'DELETE' });
  }
}

import React, { useCallback, useEffect, useState } from 'react';
import { X, Check, Plug, Plus, RotateCcw, Trash2, ExternalLink, Copy } from 'lucide-react';
import { confirmDialog } from '../lib/confirm';
import { ConnectorItem } from '../types/strata';
import { api, post } from '../lib/api';

type ComposioApp = { slug: string; name: string; status: 'connected' | 'pending' | 'available' };

interface ConnectorsModalProps {
  open: boolean;
  onClose: () => void;
  connectors: ConnectorItem[];
  onToggleConnector: (id: string) => void;
  onAddMcpUrl: (url: string, token?: string) => void;
  onRefreshConnector?: (id: string) => void;
  onRemoveConnector?: (id: string) => void;
  /** Save or remove the Composio API key; resolves with an error message, or nothing on success. */
  onSaveComposioKey: (apiKey: string) => Promise<string | void>;
  onRemoveComposioKey: () => Promise<void>;
}

export const ConnectorsModal: React.FC<ConnectorsModalProps> = ({
  open,
  onClose,
  connectors,
  onToggleConnector,
  onAddMcpUrl,
  onRefreshConnector,
  onRemoveConnector,
  onSaveComposioKey,
  onRemoveComposioKey,
}) => {
  const [mcpUrl, setMcpUrl] = useState('');
  const [composioOpen, setComposioOpen] = useState(false);
  const [composioKey, setComposioKey] = useState('');
  const [composioBusy, setComposioBusy] = useState(false);
  const [composioError, setComposioError] = useState<string | null>(null);
  const [apps, setApps] = useState<ComposioApp[]>([]);
  const [appsError, setAppsError] = useState<string | null>(null);
  const [appBusy, setAppBusy] = useState<string | null>(null);
  const [pendingSignIn, setPendingSignIn] = useState<{ slug: string; name: string; url: string } | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const composioOn = connectors.some((c) => c.kind === 'composio' && c.status === 'connected');

  const loadApps = useCallback(() => {
    api<{ apps: ComposioApp[]; error?: string }>('/api/connectors/composio/apps')
      .then((r) => {
        setApps(r.apps);
        setAppsError(r.error ?? null);
        setPendingSignIn((cur) => (cur && r.apps.some((a) => a.slug === cur.slug && a.status === 'connected') ? null : cur));
      })
      .catch((e: Error) => setAppsError(e.message));
  }, []);

  // Load the apps when Composio is on, and again when you come back from a sign-in tab.
  useEffect(() => {
    if (!open || !composioOn) {
      setPendingSignIn(null);
      return;
    }
    loadApps();
    window.addEventListener('focus', loadApps);
    return () => window.removeEventListener('focus', loadApps);
  }, [open, composioOn, loadApps]);

  const appAction = async (app: ComposioApp) => {
    setAppBusy(app.slug);
    setAppsError(null);
    let popup: Window | null = null;
    try {
      if (app.status === 'connected') {
        if (!(await confirmDialog(`Disconnect ${app.name} from Composio?`, 'Disconnect'))) return;
        await api(`/api/connectors/composio/apps/${app.slug}`, { method: 'DELETE' });
        setPendingSignIn((cur) => (cur?.slug === app.slug ? null : cur));
      } else {
        // Open synchronously on the click gesture so web browsers do not block the sign-in tab.
        popup = window.open('', '_blank');
        const { url } = await post<{ url: string }>(`/api/connectors/composio/apps/${app.slug}/connect`);
        if (!url) throw new Error('Composio did not return a sign-in link');
        setPendingSignIn({ slug: app.slug, name: app.name, url });
        setCopiedLink(false);
        if (popup && !popup.closed) {
          popup.opener = null;
          popup.location.replace(url);
        } else {
          // Desktop webviews (e.g. Tauri) ignore blank popups and intercept http(s) new-window requests.
          window.open(url, '_blank', 'noopener');
        }
      }
      loadApps();
    } catch (e) {
      if (popup && !popup.closed) popup.close();
      setAppsError((e as Error).message);
    } finally {
      setAppBusy(null);
    }
  };
  const [mcpToken, setMcpToken] = useState('');

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleAddMcp = (e: React.FormEvent) => {
    e.preventDefault();
    if (!mcpUrl.trim()) return;
    onAddMcpUrl(mcpUrl.trim(), mcpToken.trim() || undefined);
    setMcpUrl('');
    setMcpToken('');
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[600px] max-h-[85vh] overflow-y-auto rounded-[14px] bg-elevated border border-strong p-6 space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-[17px] font-medium text-primary">Connectors</h2>
            <p className="text-[13px] text-secondary mt-1">
              Connect open MCP servers or an optional Composio bridge for third-party SaaS apps.
            </p>
          </div>
          <button type="button" aria-label="Close connectors modal" onClick={onClose} className="text-muted hover:text-primary cursor-pointer">
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="divide-y divide-hairline rounded-[12px] bg-surface border border-hairline overflow-hidden">
          {connectors.filter((c) => c.id !== 'conn-github' && c.id !== 'conn-gdrive' && c.id !== 'conn-sharepoint' && c.kind !== 'native').map((c) => {
            const connected = c.status === 'connected';
            const composio = c.kind === 'composio';
            // A key from .env is managed on the server, not here.
            const composioFromEnv = composio && c.detail.includes('COMPOSIO_API_KEY');
            return (
              <div key={c.id} className="p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-[13.5px] font-medium text-primary">{c.name}</span>
                    <span className="text-[11px] font-mono text-muted">{c.category}</span>
                  </div>
                  <div className="text-[12px] text-secondary mt-0.5">{c.detail}</div>
                  {c.kind === 'mcp' && c.tools && c.tools.length > 0 && (
                    <div className="text-[11px] font-mono text-muted mt-1 truncate">{c.tools.slice(0, 8).join(', ')}</div>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                {c.kind === 'mcp' && onRefreshConnector && (
                  <button
                    onClick={() => onRefreshConnector(c.id)}
                    title="Reconnect and list tools"
                    className="w-8 h-8 rounded-[8px] text-muted hover:text-primary hover-surface flex items-center justify-center cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.5} />
                  </button>
                )}
                {c.kind === 'mcp' && onRemoveConnector && (
                  <button
                    onClick={() => onRemoveConnector(c.id)}
                    title="Remove connector"
                    className="w-8 h-8 rounded-[8px] text-muted hover:text-primary hover-surface flex items-center justify-center cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                  </button>
                )}
                {composio && connected && !composioFromEnv && (
                  <button
                    onClick={() => void onRemoveComposioKey()}
                    title="Remove Composio key"
                    aria-label="Remove Composio key"
                    className="w-8 h-8 rounded-[8px] text-muted hover:text-primary hover-surface flex items-center justify-center cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                  </button>
                )}
                {composio && !connected ? (
                  <button
                    onClick={() => {
                      setComposioOpen((v) => !v);
                      setComposioError(null);
                    }}
                    className="h-8 px-3 rounded-[8px] text-[12px] font-medium shrink-0 flex items-center gap-1.5 cursor-pointer btn-primary"
                  >
                    <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>Add</span>
                  </button>
                ) : (
                <button
                  onClick={() => (composio ? undefined : onToggleConnector(c.id))}
                  className={`h-8 px-3 rounded-[8px] text-[12px] font-medium shrink-0 flex items-center gap-1.5 cursor-pointer transition-colors ${
                    connected
                      ? 'bg-subtle text-primary border border-hairline hover:border-strong'
                      : 'btn-primary'
                  }`}
                >
                  {connected && <Check className="w-3.5 h-3.5" strokeWidth={1.5} />}
                  <span>{connected ? 'Connected' : 'Connect'}</span>
                </button>
                )}
                </div>
              </div>
              {composio && composioOpen && !connected && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!composioKey.trim()) return;
                    setComposioBusy(true);
                    const err = await onSaveComposioKey(composioKey.trim());
                    setComposioBusy(false);
                    if (err) setComposioError(err);
                    else {
                      setComposioKey('');
                      setComposioOpen(false);
                    }
                  }}
                  className="space-y-1.5"
                >
                  <div className="flex gap-2">
                    <input
                      autoFocus
                      type="password"
                      autoComplete="off"
                      value={composioKey}
                      onChange={(e) => setComposioKey(e.target.value)}
                      placeholder="Composio API key"
                      aria-label="Composio API key"
                      className="flex-1 h-8 px-3 rounded-[8px] bg-canvas border border-hairline font-mono text-[12px] text-primary outline-none focus:border-strong"
                    />
                    <button type="submit" disabled={composioBusy || !composioKey.trim()} className="h-8 px-3 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40">
                      {composioBusy ? 'Checking' : 'Save'}
                    </button>
                  </div>
                  <p className="text-[11.5px] text-muted">
                    Find it in your Composio dashboard under Settings, API keys. Strata checks it with Composio before saving.
                  </p>
                  {composioError && <p className="text-[12px] text-secondary">{composioError}</p>}
                </form>
              )}
              </div>
            );
          })}
        </div>

        {composioOn && (
          <div className="p-4 rounded-[12px] bg-surface border border-hairline space-y-3">
            <div>
              <div className="text-[13px] font-medium text-primary">Apps through Composio</div>
              <p className="text-[12px] text-secondary mt-0.5">Connect each app with its own sign-in page. Connections are shared by this workspace.</p>
            </div>
            {apps.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {apps.map((a) => (
                  <div key={a.slug} className="h-11 px-3 rounded-[8px] bg-canvas border border-hairline flex items-center justify-between gap-2">
                    <span className="text-[12.5px] text-primary truncate">{a.name}</span>
                    <button
                      onClick={() => void appAction(a)}
                      disabled={appBusy === a.slug}
                      className={`h-7 px-2.5 rounded-[6px] text-[11.5px] font-medium shrink-0 flex items-center gap-1 cursor-pointer disabled:opacity-40 ${
                        a.status === 'connected' ? 'bg-subtle text-primary border border-hairline hover:border-strong' : 'btn-primary'
                      }`}
                    >
                      {a.status === 'connected' && <Check className="w-3 h-3" strokeWidth={1.5} />}
                      <span>{a.status === 'connected' ? 'Connected' : a.status === 'pending' ? 'Finish sign-in' : 'Connect'}</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
            {pendingSignIn && (
              <div className="p-3 rounded-[8px] bg-canvas border border-strong space-y-2">
                <div className="text-[12px] text-primary">
                  Finish signing in to <span className="font-medium">{pendingSignIn.name}</span>. If the sign-in page did not open automatically:
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={pendingSignIn.url}
                    target="_blank"
                    rel="noopener"
                    onClick={(e) => {
                      const win = window.open(pendingSignIn.url, '_blank', 'noopener');
                      if (win) e.preventDefault();
                    }}
                    className="h-7 px-2.5 rounded-[6px] btn-primary text-[11.5px] font-medium inline-flex items-center gap-1.5"
                  >
                    <ExternalLink className="w-3 h-3" strokeWidth={1.5} />
                    <span>Open sign-in page</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      window.location.assign(pendingSignIn.url);
                    }}
                    className="h-7 px-2.5 rounded-[6px] bg-subtle text-primary border border-hairline hover:border-strong text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <span>Open here</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const url = pendingSignIn.url;
                      const done = () => {
                        setCopiedLink(true);
                        setTimeout(() => setCopiedLink(false), 2000);
                      };
                      if (navigator.clipboard?.writeText) {
                        void navigator.clipboard.writeText(url).then(done).catch(() => {
                          const ta = document.createElement('textarea');
                          ta.value = url;
                          ta.style.position = 'fixed';
                          ta.style.opacity = '0';
                          document.body.appendChild(ta);
                          ta.select();
                          document.execCommand('copy');
                          document.body.removeChild(ta);
                          done();
                        });
                      } else {
                        const ta = document.createElement('textarea');
                        ta.value = url;
                        ta.style.position = 'fixed';
                        ta.style.opacity = '0';
                        document.body.appendChild(ta);
                        ta.select();
                        document.execCommand('copy');
                        document.body.removeChild(ta);
                        done();
                      }
                    }}
                    className="h-7 px-2.5 rounded-[6px] bg-subtle text-primary border border-hairline hover:border-strong text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {copiedLink ? <Check className="w-3 h-3" strokeWidth={1.5} /> : <Copy className="w-3 h-3" strokeWidth={1.5} />}
                    <span>{copiedLink ? 'Copied' : 'Copy link'}</span>
                  </button>
                </div>
              </div>
            )}
            {apps.length === 0 && !appsError && <p className="text-[12px] text-muted">Loading apps</p>}
            {appsError && <p className="text-[12px] text-secondary">{appsError}</p>}
          </div>
        )}

        <form onSubmit={handleAddMcp} className="p-4 rounded-[12px] bg-surface border border-hairline space-y-2.5">
          <div className="flex items-center gap-2 text-[13px] font-medium text-primary">
            <Plug className="w-4 h-4 text-secondary" strokeWidth={1.5} />
            <span>Add custom MCP connector</span>
          </div>
          <div className="flex gap-2">
            <input
              value={mcpUrl}
              onChange={(e) => setMcpUrl(e.target.value)}
              placeholder="https://mcp.example.com/mcp"
              className="flex-1 h-8 px-3 rounded-[8px] bg-canvas border border-hairline font-mono text-[12px] text-primary outline-none focus:border-strong"
            />
            <button
              type="submit"
              disabled={!mcpUrl.trim()}
              className="h-8 px-3 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40"
            >
              Add
            </button>
          </div>
          <input
            value={mcpToken}
            onChange={(e) => setMcpToken(e.target.value)}
            type="password"
            autoComplete="off"
            placeholder="Bearer token (optional)"
            className="w-full h-8 px-3 rounded-[8px] bg-canvas border border-hairline font-mono text-[12px] text-primary outline-none focus:border-strong"
          />
          <p className="text-[11.5px] text-muted">Streamable HTTP MCP servers. Strata runs the handshake and lists the tools agents can call.</p>
        </form>
      </div>
    </div>
  );
};

import React, { useState } from 'react';
import { X, Check, Plug, RotateCcw, Trash2 } from 'lucide-react';
import { ConnectorItem } from '../types/strata';

interface ConnectorsModalProps {
  open: boolean;
  onClose: () => void;
  connectors: ConnectorItem[];
  onToggleConnector: (id: string) => void;
  onAddMcpUrl: (url: string, token?: string) => void;
  onRefreshConnector?: (id: string) => void;
  onRemoveConnector?: (id: string) => void;
}

export const ConnectorsModal: React.FC<ConnectorsModalProps> = ({
  open,
  onClose,
  connectors,
  onToggleConnector,
  onAddMcpUrl,
  onRefreshConnector,
  onRemoveConnector,
}) => {
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpToken, setMcpToken] = useState('');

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
              Native built-in adapters for GitHub, Google Drive and SharePoint, open MCP servers for anything else, plus an optional Composio bridge.
            </p>
          </div>
          <button onClick={onClose} className="text-muted hover:text-primary cursor-pointer">
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="divide-y divide-hairline rounded-[12px] bg-surface border border-hairline overflow-hidden">
          {connectors.map((c) => {
            const connected = c.status === 'connected';
            return (
              <div key={c.id} className="p-4 flex items-center justify-between gap-4">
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
                <button
                  onClick={() => onToggleConnector(c.id)}
                  className={`h-8 px-3 rounded-[8px] text-[12px] font-medium shrink-0 flex items-center gap-1.5 cursor-pointer transition-colors ${
                    connected
                      ? 'bg-subtle text-primary border border-hairline hover:border-strong'
                      : 'btn-primary'
                  }`}
                >
                  {connected && <Check className="w-3.5 h-3.5" strokeWidth={1.5} />}
                  <span>{connected ? 'Connected' : 'Connect'}</span>
                </button>
                </div>
              </div>
            );
          })}
        </div>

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

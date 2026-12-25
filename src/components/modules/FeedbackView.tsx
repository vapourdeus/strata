import React, { useEffect, useState } from 'react';
import { Copy, Check, Plus } from 'lucide-react';
import { FeedbackItem, FeedbackTheme, ModuleId } from '../../types/strata';
import { formatExactTime, formatRelativeTime } from '../../lib/time';

interface FeedbackViewProps {
  feedback: FeedbackItem[];
  themes: FeedbackTheme[];
  onUpdateStatus: (id: string, status: FeedbackItem['status']) => void;
  onCreateTaskFromFeedback: (item: FeedbackItem) => void;
  onAddFeedback: (reporter: string, content: string) => void;
  onNavigate: (mod: ModuleId, itemId?: string) => void;
  reportingKey?: string;
}

export const FeedbackView: React.FC<FeedbackViewProps> = ({
  feedback,
  themes,
  onUpdateStatus,
  onCreateTaskFromFeedback,
  onAddFeedback,
  onNavigate,
  reportingKey,
}) => {
  const [tab, setTab] = useState<'inbox' | 'themes' | 'connect'>('inbox');
  const [adding, setAdding] = useState(false);
  const [email, setEmail] = useState('');
  const [body, setBody] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!adding) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAdding(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [adding]);

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const endpointSnippet = [
    `curl -X POST ${origin}/v2/reporting-api/feedback \\`,
    `  -H "Authorization: Bearer ${reportingKey ?? '<reporting key>'}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{"reporter": "customer@example.com", "content": "Feedback text in Markdown"}'`,
  ].join('\n');

  const handleCopySnippet = () => {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(endpointSnippet).catch(() => undefined);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleLog = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !body.trim()) return;
    onAddFeedback(email.trim(), body.trim());
    setEmail('');
    setBody('');
    setAdding(false);
  };

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="h-11 px-6 border-b border-hairline flex items-center justify-between shrink-0">
        <div className="flex items-center gap-0.5 bg-subtle p-0.5 rounded-[7px]">
          {[
            { id: 'inbox', label: `Inbox (${feedback.length})` },
            { id: 'themes', label: `Themes (${themes.length})` },
            { id: 'connect', label: 'Connect' },
          ].map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id as typeof tab)}
              className={`px-3 py-1 rounded-[5px] text-[12px] cursor-pointer ${
                tab === t.id ? 'bg-surface text-primary font-medium' : 'text-muted hover:text-primary'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === 'inbox' && (
          <button
            onClick={() => setAdding(true)}
            className="h-8 px-3 rounded-[8px] btn-primary flex items-center gap-1.5 text-[12px] font-medium cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>Log feedback</span>
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-[840px] mx-auto">
          {tab === 'inbox' && (
            <div className="space-y-3">
              {feedback.length === 0 ? (
                <div className="py-12 text-center text-[13px] text-muted">No feedback reports yet</div>
              ) : (
                feedback.map((item) => (
                  <div
                    key={item.id}
                    className="p-4 rounded-[12px] bg-surface border border-hairline space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 text-[12px]">
                        <span className="font-mono text-muted">{item.id}</span>
                        <span className="text-primary font-medium">{item.reporter}</span>
                        <span className="text-muted" title={formatExactTime(item.createdAt)}>· {formatRelativeTime(item.createdAt)}</span>
                      </div>

                      <div className="flex items-center gap-2">
                        <select
                          value={item.status}
                          onChange={(e) =>
                            onUpdateStatus(item.id, e.target.value as FeedbackItem['status'])
                          }
                          className="h-7 px-2 rounded-[6px] bg-canvas border border-hairline text-[12px] text-secondary outline-none cursor-pointer"
                        >
                          <option value="To process">To process</option>
                          <option value="Processed">Processed</option>
                          <option value="Ignored">Ignored</option>
                        </select>

                        {item.linkedTaskId ? (
                          <button
                            onClick={() => onNavigate('tasks', item.linkedTaskId)}
                            className="h-7 px-2.5 rounded-[6px] bg-subtle text-[12px] font-mono text-secondary hover:text-primary cursor-pointer"
                          >
                            {item.linkedTaskId}
                          </button>
                        ) : (
                          <button
                            onClick={() => onCreateTaskFromFeedback(item)}
                            className="h-7 px-2.5 rounded-[6px] bg-subtle hover-surface border border-hairline text-[12px] text-primary cursor-pointer"
                          >
                            Create task
                          </button>
                        )}
                      </div>
                    </div>

                    <p className="text-[13.5px] text-secondary leading-relaxed">{item.content}</p>
                  </div>
                ))
              )}
            </div>
          )}

          {tab === 'themes' && (
            <div className="space-y-3">
              {themes.length === 0 ? (
                <div className="py-12 text-center space-y-1">
                  <div className="text-[13px] text-primary">No feedback themes yet</div>
                  <div className="text-[12px] text-muted">As reports arrive, recurring user themes will appear here.</div>
                </div>
              ) : (
                themes.map((thm) => (
                  <div key={thm.id} className="p-5 rounded-[12px] bg-surface border border-hairline space-y-3">
                    <div className="flex items-center justify-between text-[12px] text-muted">
                      <span className="font-mono">{thm.id}</span>
                      <span>{thm.status}</span>
                    </div>
                    <div className="text-[15px] font-medium text-primary">{thm.title}</div>
                    <p className="text-[13px] text-secondary leading-relaxed">{thm.brief}</p>

                    <div className="space-y-2 pt-1">
                      {thm.quotes.map((q) => (
                        <div
                          key={q.id}
                          className="p-3 rounded-[8px] bg-canvas border border-hairline text-[12.5px] text-secondary"
                        >
                          <div>&ldquo;{q.text}&rdquo;</div>
                          <div className="text-[11px] text-muted font-mono mt-1">
                            {q.reporter} · {q.id}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {tab === 'connect' && (
            <div className="p-5 rounded-[12px] bg-surface border border-hairline space-y-3">
              <div className="text-[14px] font-medium text-primary">Feedback reporting endpoint</div>
              <p className="text-[13px] text-secondary">
                Send reports from your backend into the Feedback Inbox using an API key.
              </p>
              <div className="rounded-[8px] bg-canvas border border-hairline overflow-hidden">
                <div className="px-3.5 py-2 border-b border-hairline bg-surface/50 flex items-center justify-between">
                  <span className="text-[11.5px] font-mono text-muted">cURL</span>
                  <button
                    type="button"
                    onClick={handleCopySnippet}
                    className="h-7 px-2.5 rounded-[6px] bg-surface border border-hairline hover:border-strong flex items-center gap-1.5 text-[11.5px] text-secondary hover:text-primary cursor-pointer"
                  >
                    {copied ? <Check className="w-3.5 h-3.5" strokeWidth={1.5} /> : <Copy className="w-3.5 h-3.5" strokeWidth={1.5} />}
                    <span>{copied ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <pre className="p-4 font-mono text-[12px] text-secondary overflow-x-auto whitespace-pre leading-relaxed">{endpointSnippet}</pre>
              </div>
            </div>
          )}
        </div>
      </div>

      {adding && (
        <div
          className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
          onClick={() => setAdding(false)}
        >
          <form
            onSubmit={handleLog}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[420px] rounded-[12px] bg-elevated border border-strong p-5 space-y-4"
          >
            <div className="text-[15px] font-medium text-primary">Log external feedback</div>
            <input
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="End user email"
              className="w-full h-9 px-3 rounded-[8px] bg-canvas border border-hairline text-[13px] text-primary outline-none focus:border-strong"
            />
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Description"
              rows={3}
              className="w-full p-3 rounded-[8px] bg-canvas border border-hairline text-[13px] text-primary outline-none focus:border-strong resize-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAdding(false)}
                className="h-8 px-3 rounded-[8px] text-[12px] text-secondary hover:text-primary cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="h-8 px-3.5 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer"
              >
                Submit
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

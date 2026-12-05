import React, { useEffect, useState } from 'react';
import { Check, X, MessageSquare, Download } from 'lucide-react';
import { ContextDoc } from '../../types/strata';

interface ContextViewProps {
  docs: ContextDoc[];
  selectedId?: string;
  onResolveSuggestion: (docId: string, suggestionId: string, action: 'accepted' | 'rejected') => void;
  onAddComment: (docId: string, body: string) => void;
  exportHref?: (docId: string) => string;
}

export const ContextView: React.FC<ContextViewProps> = ({
  docs,
  selectedId,
  onResolveSuggestion,
  onAddComment,
  exportHref,
}) => {
  const [activeId, setActiveId] = useState(selectedId || docs[0]?.id || '');
  const [mode, setMode] = useState<'Editing' | 'Suggesting' | 'Viewing'>('Suggesting');
  const [navOrder, setNavOrder] = useState<'Tree' | 'A-Z' | 'Recent'>('Tree');
  const [filterText, setFilterText] = useState('');
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [newComment, setNewComment] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (selectedId && docs.some((r) => r.id === selectedId)) {
      setActiveId(selectedId);
    } else if (!docs.some((r) => r.id === activeId)) {
      setActiveId(docs[0]?.id || '');
    }
  }, [selectedId, docs, activeId]);

  const filtered = docs
    .filter((r) => r.title.toLowerCase().includes(filterText.toLowerCase()))
    .sort((a, b) => (navOrder === 'A-Z' ? a.title.localeCompare(b.title) : 0));

  const active = docs.find((r) => r.id === activeId) || filtered[0];
  const pendingSuggestions = active ? active.suggestions.filter((s) => s.status === 'pending') : [];

  const handleExport = () => {
    if (!active) return;
    if (exportHref) {
      window.location.href = exportHref(active.id);
      return;
    }
    const md = `# ${active.title}\n\n${active.summary}\n\n${active.blocks
      .map((b) => `## ${b.heading}\n${b.body}`)
      .join('\n\n')}`;
    navigator.clipboard?.writeText(md).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleComment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!active || !newComment.trim()) return;
    onAddComment(active.id, newComment.trim());
    setNewComment('');
  };

  return (
    <div className="h-full flex overflow-hidden">
      {/* Left navigator */}
      <div className="w-[256px] shrink-0 border-r border-hairline bg-surface/40 flex flex-col">
        <div className="p-3 border-b border-hairline space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[12px] text-muted">View</span>
            <div className="flex items-center gap-0.5 bg-subtle p-0.5 rounded-[6px]">
              {(['Tree', 'A-Z', 'Recent'] as const).map((v) => (
                <button
                  key={v}
                  onClick={() => setNavOrder(v)}
                  className={`px-2 py-0.5 rounded-[4px] text-[11.5px] cursor-pointer ${
                    navOrder === v ? 'bg-surface text-primary font-medium' : 'text-muted hover:text-primary'
                  }`}
                >
                  {v}
                </button>
              ))}
            </div>
          </div>
          <input
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Filter by title"
            className="w-full h-8 px-2.5 rounded-[6px] bg-canvas border border-hairline text-[12px] text-primary placeholder:text-muted outline-none focus:border-strong"
          />
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-5">
          {(['Product Overview', 'Feature Context'] as const).map((sec) => {
            const list = filtered.filter((r) => r.section === sec);
            if (list.length === 0) return null;
            return (
              <div key={sec}>
                <div className="px-2 pb-1.5 text-[12px] text-muted">{sec}</div>
                <div className="space-y-0.5">
                  {list.map((doc) => {
                    const selected = active?.id === doc.id;
                    const sugCount = doc.suggestions.filter((s) => s.status === 'pending').length;
                    return (
                      <button
                        key={doc.id}
                        onClick={() => setActiveId(doc.id)}
                        className={`w-full text-left px-2.5 py-2 rounded-[8px] flex items-center justify-between gap-2 text-[13px] transition-colors cursor-pointer ${
                          selected
                            ? 'bg-selected text-primary font-medium'
                            : 'text-secondary hover:text-primary hover-surface'
                        }`}
                      >
                        <span className="truncate">{doc.title}</span>
                        {sugCount > 0 && (
                          <span className="text-[11px] font-mono tabular-nums text-muted shrink-0">{sugCount}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Main document surface */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {!active ? (
          <div className="flex-1 flex items-center justify-center text-[13px] text-muted">
            No context documents yet. Finalize your Canvas to generate them.
          </div>
        ) : (
          <>
            <div className="h-11 px-6 border-b border-hairline flex items-center justify-between gap-3 shrink-0">
              <div className="text-[12px] text-muted">
                Updated {active.updatedAt} by {active.updatedBy}
              </div>

              <div className="flex items-center gap-2">
                <div className="flex items-center bg-subtle p-0.5 rounded-[6px]">
                  {(['Editing', 'Suggesting', 'Viewing'] as const).map((m) => (
                    <button
                      key={m}
                      onClick={() => setMode(m)}
                      className={`px-2.5 py-1 rounded-[5px] text-[12px] cursor-pointer ${
                        mode === m ? 'bg-surface text-primary font-medium' : 'text-muted hover:text-primary'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>

                <button
                  onClick={() => setCommentsOpen((v) => !v)}
                  className={`h-7 px-2.5 rounded-[6px] border flex items-center gap-1.5 text-[12px] cursor-pointer ${
                    commentsOpen
                      ? 'bg-selected border-strong text-primary'
                      : 'bg-surface border-hairline text-secondary hover:text-primary'
                  }`}
                >
                  <MessageSquare className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span className="tabular-nums">{active.comments.length}</span>
                </button>

                <button
                  onClick={handleExport}
                  title="Export Markdown"
                  className="h-7 px-2.5 rounded-[6px] bg-surface border border-hairline hover:border-strong flex items-center gap-1.5 text-[12px] text-secondary hover:text-primary cursor-pointer"
                >
                  {copied ? <Check className="w-3.5 h-3.5" strokeWidth={1.5} /> : <Download className="w-3.5 h-3.5" strokeWidth={1.5} />}
                  <span>{copied ? 'Copied' : exportHref ? 'Export' : 'Copy'}</span>
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-8 py-8">
              <div className="max-w-[680px] mx-auto space-y-6">
                <div>
                  <div className="text-[12px] font-mono text-muted mb-1">{active.id}</div>
                  <h1 className="text-[22px] font-medium text-primary">{active.title}</h1>
                  <p className="text-[14px] text-secondary mt-2 leading-relaxed">{active.summary}</p>
                </div>

                <div className="space-y-5 pt-2">
                  {active.blocks.map((b, i) => (
                    <section key={i} className="space-y-1.5">
                      <h2 className="text-[15px] font-medium text-primary">{b.heading}</h2>
                      <p
                        contentEditable={mode === 'Editing'}
                        suppressContentEditableWarning
                        className={`text-[14px] text-secondary leading-relaxed ${
                          mode === 'Editing'
                            ? 'p-3 rounded-[8px] bg-surface border border-hairline focus:border-strong outline-none'
                            : ''
                        }`}
                      >
                        {b.body}
                      </p>
                    </section>
                  ))}
                </div>

                {mode !== 'Viewing' && pendingSuggestions.length > 0 && (
                  <div className="space-y-3 pt-4 border-t border-hairline">
                    <div className="text-[12px] text-muted">Tracked suggestions</div>
                    {pendingSuggestions.map((sug) => (
                      <div key={sug.id} className="p-4 rounded-[10px] bg-surface border border-hairline space-y-3">
                        <div className="flex items-center justify-between">
                          <span className="text-[12px] text-secondary">
                            Suggested by <span className="text-primary font-medium">{sug.author}</span> · {sug.createdAt}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              onClick={() => onResolveSuggestion(active.id, sug.id, 'accepted')}
                              className="h-7 px-2.5 rounded-[6px] btn-primary text-[12px] font-medium flex items-center gap-1 cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
                              <span>Accept</span>
                            </button>
                            <button
                              onClick={() => onResolveSuggestion(active.id, sug.id, 'rejected')}
                              className="h-7 px-2.5 rounded-[6px] bg-subtle hover-surface text-[12px] text-secondary hover:text-primary flex items-center gap-1 cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                              <span>Reject</span>
                            </button>
                          </div>
                        </div>

                        {sug.beforeText && (
                          <div className="text-[12.5px] font-mono text-muted line-through px-3 py-1.5 rounded-[6px] bg-canvas">
                            {sug.beforeText}
                          </div>
                        )}
                        <div className="text-[12.5px] font-mono text-primary px-3 py-1.5 rounded-[6px] bg-canvas border border-hairline">
                          {sug.afterText}
                        </div>
                        <div className="text-[12px] text-muted">{sug.reason}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Collapsible comments panel */}
      {commentsOpen && active && (
        <div className="w-[296px] shrink-0 border-l border-hairline bg-surface/40 flex flex-col">
          <div className="h-11 px-4 border-b border-hairline flex items-center justify-between">
            <span className="text-[13px] font-medium text-primary">Comments</span>
            <button
              onClick={() => setCommentsOpen(false)}
              className="text-muted hover:text-primary cursor-pointer"
            >
              <X className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
            {active.comments.map((c) => (
              <div key={c.id} className="p-3 rounded-[8px] bg-surface border border-hairline space-y-1.5">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="font-medium text-primary">{c.author}</span>
                  <span className="text-muted">{c.timestamp}</span>
                </div>
                {c.quote && <div className="text-[12px] text-muted border-l-2 border-strong pl-2">{c.quote}</div>}
                <div className="text-[12.5px] text-secondary leading-relaxed">{c.body}</div>
              </div>
            ))}
          </div>
          <form onSubmit={handleComment} className="p-3 border-t border-hairline flex gap-1.5">
            <input
              value={newComment}
              onChange={(e) => setNewComment(e.target.value)}
              placeholder="Add comment"
              className="flex-1 h-8 px-2.5 rounded-[6px] bg-canvas border border-hairline text-[12px] text-primary outline-none focus:border-strong"
            />
            <button type="submit" className="h-8 px-3 rounded-[6px] btn-primary text-[12px] font-medium cursor-pointer">
              Send
            </button>
          </form>
        </div>
      )}
    </div>
  );
};

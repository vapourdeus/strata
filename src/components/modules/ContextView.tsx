import React, { useEffect, useState } from 'react';
import { ArrowLeft, Check, X, MessageSquare, Download, Save } from 'lucide-react';
import { ContextDoc, Member } from '../../types/strata';
import { MentionInput } from '../MentionInput';
import { formatExactTime, formatRelativeTime, parseIsoTimestamp } from '../../lib/time';

interface ContextViewProps {
  docs: ContextDoc[];
  selectedId?: string;
  members?: Record<string, Member>;
  currentUserId?: string;
  onUpdateDoc: (docId: string, patch: Partial<Pick<ContextDoc, 'title' | 'summary' | 'blocks'>>) => void;
  onResolveSuggestion: (docId: string, suggestionId: string, action: 'accepted' | 'rejected') => void;
  onAddComment: (docId: string, body: string) => void;
  exportHref?: (docId: string) => string;
  returnLink?: { label: string; onReturn: () => void } | null;
}

export const ContextView: React.FC<ContextViewProps> = ({
  docs,
  selectedId,
  members = {},
  currentUserId,
  onUpdateDoc,
  onResolveSuggestion,
  onAddComment,
  exportHref,
  returnLink,
}) => {
  const [activeId, setActiveId] = useState(selectedId || docs[0]?.id || '');
  const [mode, setMode] = useState<'Editing' | 'Suggesting' | 'Viewing'>('Suggesting');
  const [navOrder, setNavOrder] = useState<'Tree' | 'A-Z' | 'Recent'>('Tree');
  const [filterText, setFilterText] = useState('');
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [newComment, setNewComment] = useState('');
  const [copied, setCopied] = useState(false);

  // Local editable drafts so Editing mode reliably saves on blur or Save button without losing text.
  const [draftBlocks, setDraftBlocks] = useState<{ heading: string; body: string }[]>([]);
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saved'>('idle');

  useEffect(() => {
    if (selectedId && docs.some((r) => r.id === selectedId)) {
      setActiveId(selectedId);
    } else if (!docs.some((r) => r.id === activeId)) {
      setActiveId(docs[0]?.id || '');
    }
  }, [selectedId, docs, activeId]);

  const filtered = docs
    .filter((r) => r.title.toLowerCase().includes(filterText.toLowerCase()))
    .sort((a, b) => {
      if (navOrder === 'A-Z') return a.title.localeCompare(b.title);
      if (navOrder === 'Recent') {
        const aMs = parseIsoTimestamp(a.updatedAt) ?? (/just now/i.test(a.updatedAt) ? Date.now() : 0);
        const bMs = parseIsoTimestamp(b.updatedAt) ?? (/just now/i.test(b.updatedAt) ? Date.now() : 0);
        if (bMs !== aMs) return bMs - aMs;
        return b.updatedAt.localeCompare(a.updatedAt);
      }
      return 0;
    });

  const active = docs.find((r) => r.id === activeId) || filtered[0];
  const pendingSuggestions = active ? active.suggestions.filter((s) => s.status === 'pending') : [];

  useEffect(() => {
    if (!active) {
      setDraftBlocks([]);
      setDirty(false);
      return;
    }
    setDraftBlocks(active.blocks.map((b) => ({ ...b })));
    setDirty(false);
    setSaveState('idle');
  }, [active?.id, active?.blocks]);

  const saveDraft = (blocksToSave = draftBlocks) => {
    if (!active) return;
    onUpdateDoc(active.id, { blocks: blocksToSave });
    setDirty(false);
    setSaveState('saved');
    setTimeout(() => setSaveState((s) => (s === 'saved' ? 'idle' : s)), 1800);
  };

  const handleBlockChange = (index: number, nextBody: string) => {
    setDraftBlocks((prev) => {
      const next = prev.map((b, idx) => (idx === index ? { ...b, body: nextBody } : b));
      return next;
    });
    setDirty(true);
    setSaveState('idle');
  };

  const handleExport = () => {
    if (!active) return;
    if (dirty) saveDraft();
    if (exportHref) {
      window.location.href = exportHref(active.id);
      return;
    }
    const blocks = dirty ? draftBlocks : active.blocks;
    const md = `# ${active.title}\n\n${active.summary}\n\n${blocks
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
    <div className="h-full flex max-md:flex-col overflow-hidden">
      {/* Mobile document selector */}
      <div className="hidden max-md:flex items-center gap-2 px-3 py-2 border-b border-hairline bg-surface/40 shrink-0">
        <select
          aria-label="Select context document"
          value={active?.id ?? ''}
          onChange={(e) => {
            if (dirty) saveDraft();
            setActiveId(e.target.value);
          }}
          className="flex-1 min-w-0 h-8 px-2.5 rounded-[6px] bg-canvas border border-hairline text-[12.5px] text-primary outline-none"
        >
          {docs.length === 0 && <option value="">No documents</option>}
          {filtered.map((doc) => (
            <option key={doc.id} value={doc.id}>
              {doc.title}
            </option>
          ))}
        </select>
      </div>

      {/* Left navigator (desktop) */}
      <div className="w-[256px] max-md:hidden shrink-0 border-r border-hairline bg-surface/40 flex flex-col">
        <div className="p-3 border-b border-hairline space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[12px] text-muted">View</span>
            <div className="flex items-center gap-0.5 bg-subtle p-0.5 rounded-[6px]" role="group" aria-label="Document sort order">
              {(['Tree', 'A-Z', 'Recent'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={navOrder === v}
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
            aria-label="Filter context documents by title"
            className="w-full h-8 px-2.5 rounded-[6px] bg-canvas border border-hairline text-[12px] text-primary placeholder:text-muted outline-none focus:border-strong"
          />
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-5">
          {navOrder === 'Tree' ? (
            (['Product Overview', 'Feature Context'] as const).map((sec) => {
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
                          type="button"
                          onClick={() => {
                            if (dirty) saveDraft();
                            setActiveId(doc.id);
                          }}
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
            })
          ) : (
            <div className="space-y-0.5">
              {filtered.map((doc) => {
                const selected = active?.id === doc.id;
                const sugCount = doc.suggestions.filter((s) => s.status === 'pending').length;
                return (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={() => {
                      if (dirty) saveDraft();
                      setActiveId(doc.id);
                    }}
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
          )}
        </div>
      </div>

      {/* Main document surface */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
        {!active ? (
          <div className="flex-1 flex items-center justify-center p-6 text-center text-[13px] text-muted">
            No context documents yet. Finalize your Canvas to generate them.
          </div>
        ) : (
          <>
            <div className="min-h-11 px-6 max-md:px-3 py-1.5 border-b border-hairline flex items-center justify-between gap-2 flex-wrap shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                {returnLink && (
                  <button
                    type="button"
                    onClick={returnLink.onReturn}
                    className="h-7 px-2.5 rounded-[6px] bg-surface border border-hairline hover:border-strong text-[12px] text-primary flex items-center gap-1.5 cursor-pointer shrink-0"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>{returnLink.label}</span>
                  </button>
                )}
                <div className="text-[12px] text-muted truncate">
                  Updated {formatRelativeTime(active.updatedAt)} by {active.updatedBy}
                  {dirty && <span className="ml-2 text-primary font-medium">· Unsaved changes</span>}
                  {!dirty && saveState === 'saved' && <span className="ml-2 text-secondary">· Saved</span>}
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {mode === 'Editing' && (
                  <button
                    type="button"
                    disabled={!dirty}
                    onClick={() => saveDraft()}
                    className="h-7 px-2.5 rounded-[6px] btn-primary flex items-center gap-1.5 text-[12px] font-medium cursor-pointer disabled:opacity-40"
                  >
                    <Save className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>Save</span>
                  </button>
                )}

                <div className="flex items-center bg-subtle p-0.5 rounded-[6px]" role="group" aria-label="Document mode">
                  {(['Editing', 'Suggesting', 'Viewing'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      aria-pressed={mode === m}
                      onClick={() => {
                        if (mode === 'Editing' && dirty) saveDraft();
                        setMode(m);
                      }}
                      className={`px-2.5 py-1 rounded-[5px] text-[12px] cursor-pointer ${
                        mode === m ? 'bg-surface text-primary font-medium' : 'text-muted hover:text-primary'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  aria-label="Toggle comments"
                  aria-pressed={commentsOpen}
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
                  type="button"
                  onClick={handleExport}
                  title="Export Markdown"
                  className="h-7 px-2.5 rounded-[6px] bg-surface border border-hairline hover:border-strong flex items-center gap-1.5 text-[12px] text-secondary hover:text-primary cursor-pointer"
                >
                  {copied ? <Check className="w-3.5 h-3.5" strokeWidth={1.5} /> : <Download className="w-3.5 h-3.5" strokeWidth={1.5} />}
                  <span>{copied ? 'Copied' : exportHref ? 'Export' : 'Copy'}</span>
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-8 max-md:px-4 py-8 max-md:py-5">
              <div className="max-w-[680px] mx-auto space-y-6">
                <div>
                  <div className="text-[12px] font-mono text-muted mb-1">{active.id}</div>
                  <h1 className="text-[22px] font-medium text-primary">{active.title}</h1>
                  <p className="text-[14px] text-secondary mt-2 leading-relaxed">{active.summary}</p>
                </div>

                <div className="space-y-5 pt-2">
                  {draftBlocks.map((b, i) => (
                    <section key={i} className="space-y-1.5">
                      <h2 className="text-[15px] font-medium text-primary">{b.heading}</h2>
                      {mode === 'Editing' ? (
                        <textarea
                          aria-label={b.heading}
                          value={b.body}
                          rows={Math.max(3, Math.ceil(b.body.length / 72))}
                          onChange={(e) => handleBlockChange(i, e.target.value)}
                          onBlur={() => {
                            if (dirty) saveDraft();
                          }}
                          className="w-full p-3 rounded-[8px] bg-surface border border-hairline focus:border-strong outline-none text-[14px] text-primary leading-relaxed resize-y"
                        />
                      ) : (
                        <p className="text-[14px] text-secondary leading-relaxed whitespace-pre-wrap">{b.body}</p>
                      )}
                    </section>
                  ))}
                </div>

                {mode !== 'Viewing' && pendingSuggestions.length > 0 && (
                  <div className="space-y-3 pt-4 border-t border-hairline">
                    <div className="text-[12px] text-muted">Tracked suggestions</div>
                    {pendingSuggestions.map((sug) => (
                      <div key={sug.id} className="p-4 rounded-[10px] bg-surface border border-hairline space-y-3">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="text-[12px] text-secondary">
                            Suggested by <span className="text-primary font-medium">{sug.author}</span> · {sug.createdAt}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onResolveSuggestion(active.id, sug.id, 'accepted')}
                              className="h-7 px-2.5 rounded-[6px] btn-primary text-[12px] font-medium flex items-center gap-1 cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
                              <span>Accept</span>
                            </button>
                            <button
                              type="button"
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
        <div className="w-[296px] max-md:w-full max-md:h-[260px] shrink-0 border-l max-md:border-l-0 max-md:border-t border-hairline bg-surface/40 flex flex-col">
          <div className="h-11 px-4 border-b border-hairline flex items-center justify-between">
            <span className="text-[13px] font-medium text-primary">Comments</span>
            <button
              type="button"
              aria-label="Close comments"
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
                  <span className="text-muted" title={formatExactTime(c.timestamp)}>
                    {formatRelativeTime(c.timestamp)}
                  </span>
                </div>
                {c.quote && <div className="text-[12px] text-muted border-l-2 border-strong pl-2">{c.quote}</div>}
                <div className="text-[12.5px] text-secondary leading-relaxed">{c.body}</div>
              </div>
            ))}
          </div>
          <form onSubmit={handleComment} className="p-3 border-t border-hairline flex gap-1.5">
            <MentionInput
              value={newComment}
              onChange={setNewComment}
              members={members}
              currentUserId={currentUserId}
              placeholder="Add comment (@ to tag)"
              ariaLabel="Add comment"
              className="w-full h-8 px-2.5 rounded-[6px] bg-canvas border border-hairline text-[12px] text-primary outline-none focus:border-strong"
            />
            <button type="submit" className="h-8 px-3 rounded-[6px] btn-primary text-[12px] font-medium cursor-pointer shrink-0">
              Send
            </button>
          </form>
        </div>
      )}
    </div>
  );
};

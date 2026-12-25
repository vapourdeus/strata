import { useEffect, useMemo, useState } from 'react';
import { Check, MessageSquare, RotateCcw, Sparkles, X } from 'lucide-react';
import type { AgentThread, Change, InboxItem, Member, Project, TaskItem } from '../types/strata';
import { ApiError } from '../lib/api';
import { inboxApi, outcomeText, type Author } from '../lib/inbox';

interface Props {
  open: boolean;
  items: InboxItem[];
  tasks: TaskItem[];
  threads: AgentThread[];
  projects: Project[];
  members: Record<string, Member>;
  author: Author;
  onClose: () => void;
  onOpenTask: (projectId: string, taskId: string) => void;
  onOpenThread: (projectId: string, threadId: string) => void;
  onOpenChannel?: (projectId: string, channelId: string) => void;
  onOpenCanvas?: (projectId: string, boardId: string, targetId?: string) => void;
  onOpenContext?: (projectId: string, contextId: string) => void;
  onApplyChanges?: (changes: Change[]) => void;
  onUpdate: (ids: string[], patch: Partial<InboxItem>) => void;
  onNotice: (msg: string) => void;
}

const KIND_LABEL: Record<InboxItem['kind'], string> = {
  question: 'Agent question',
  held: 'Waiting to run',
  review: 'Review',
  mention: 'Mention',
  note: 'Update',
};

function ago(ms: number) {
  const m = Math.max(1, Math.round((Date.now() - ms) / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h` : `${Math.round(h / 24)}d`;
}

const errText = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Try again.');
const btn = 'h-7 px-2.5 rounded-[6px] border border-hairline text-[12px] text-secondary hover:text-primary hover:border-strong cursor-pointer disabled:opacity-40';
const btnPrimary = 'h-7 px-2.5 rounded-[6px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40';

/** Everything waiting on you: agent questions, teammate @mentions, held runs, reviews, and AI Delegate Briefings. */
export function InboxPanel({
  open,
  items,
  tasks,
  threads,
  projects,
  members,
  author,
  onClose,
  onOpenTask,
  onOpenThread,
  onOpenChannel,
  onOpenCanvas,
  onOpenContext,
  onApplyChanges,
  onUpdate,
  onNotice,
}: Props) {
  const [tab, setTab] = useState<'waiting' | 'briefing'>('waiting');
  const [showDone, setShowDone] = useState(false);

  const pending = useMemo(
    () => items.filter((i) => !i.doneAt && !i.aiAnswer).sort((a, b) => b.createdAt - a.createdAt),
    [items]
  );
  const briefing = useMemo(
    () => items.filter((i) => i.aiAnswer).sort((a, b) => b.createdAt - a.createdAt),
    [items]
  );
  const unreadBriefings = useMemo(() => briefing.filter((i) => !i.doneAt).length, [briefing]);
  const done = useMemo(
    () => items.filter((i) => i.doneAt && !i.aiAnswer).sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0)).slice(0, 20),
    [items]
  );

  // Opening the Inbox marks what you can see as read.
  useEffect(() => {
    if (!open) return;
    const unread = items.filter((i) => !i.doneAt && !i.readAt).map((i) => i.id);
    if (unread.length) onUpdate(unread, { readAt: Date.now() });
  }, [open, items, onUpdate]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  const projectName = (id: string) => projects.find((p) => p.id === id)?.name;

  return (
    <div className="fixed inset-0 z-40" onClick={onClose}>
      <aside
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="absolute top-0 bottom-0 left-[240px] w-[420px] max-w-[calc(100vw-240px)] max-md:left-0 max-md:w-full max-md:max-w-full bg-elevated border-r border-strong flex flex-col"
        aria-label="Inbox"
      >
        <div className="h-12 px-4 border-b border-hairline flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1 bg-subtle p-0.5 rounded-[7px]">
            <button
              type="button"
              onClick={() => setTab('waiting')}
              className={`h-7 px-2.5 rounded-[5px] text-[12px] cursor-pointer ${
                tab === 'waiting' ? 'bg-surface text-primary font-medium' : 'text-muted hover:text-primary'
              }`}
            >
              Waiting <span className="tabular-nums opacity-75">{pending.length}</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('briefing')}
              className={`h-7 px-2.5 rounded-[5px] text-[12px] flex items-center gap-1 cursor-pointer ${
                tab === 'briefing' ? 'bg-surface text-primary font-medium' : 'text-muted hover:text-primary'
              }`}
            >
              <Sparkles className="w-3 h-3" strokeWidth={1.5} />
              <span>AI Briefing</span>
              {unreadBriefings > 0 && <span className="tabular-nums opacity-75">{unreadBriefings}</span>}
            </button>
          </div>
          <button type="button" onClick={onClose} className="text-muted hover:text-primary cursor-pointer" aria-label="Close Inbox">
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {tab === 'waiting' ? (
            <>
              {pending.length === 0 && (
                <div className="px-3 py-10 text-center space-y-1">
                  <div className="text-[13px] text-primary">Nothing waiting on you</div>
                  <div className="text-[12px] text-muted">Agent questions, teammate @mentions, held runs, and reviews land here.</div>
                </div>
              )}
              {pending.map((item) => (
                <Row
                  key={item.id}
                  item={item}
                  task={tasks.find((t) => t.id === item.taskId)}
                  thread={threads.find((t) => t.id === item.threadId)}
                  projectName={projectName(item.projectId)}
                  members={members}
                  author={author}
                  onOpenTask={onOpenTask}
                  onOpenThread={onOpenThread}
                  onOpenChannel={onOpenChannel}
                  onOpenCanvas={onOpenCanvas}
                  onOpenContext={onOpenContext}
                  onApplyChanges={onApplyChanges}
                  onDone={() => onUpdate([item.id], { doneAt: Date.now(), doneBy: author.memberId })}
                  onNotice={onNotice}
                />
              ))}

              {done.length > 0 && (
                <div className="pt-2">
                  <button type="button" onClick={() => setShowDone((v) => !v)} className="h-7 px-1 text-[12px] text-muted hover:text-primary cursor-pointer">
                    {showDone ? 'Hide earlier' : `Earlier (${done.length})`}
                  </button>
                  {showDone && (
                    <div className="space-y-1 mt-1">
                      {done.map((i) => (
                        <div key={i.id} className="px-3 py-2 rounded-[8px] text-[12px] text-muted flex items-center justify-between gap-2">
                          <span className="truncate">{i.title}</span>
                          <span className="tabular-nums shrink-0">{ago(i.doneAt ?? i.createdAt)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              {briefing.length === 0 ? (
                <div className="px-3 py-10 text-center space-y-1">
                  <div className="text-[13px] text-primary">No AI delegate rulings yet</div>
                  <div className="text-[12px] text-muted leading-relaxed">
                    Turn on your AI delegate in Settings → Agents to auto-handle routine clarifications and review every decision here.
                  </div>
                </div>
              ) : (
                briefing.map((item) => (
                  <BriefingRow
                    key={item.id}
                    item={item}
                    projectName={projectName(item.projectId)}
                    author={author}
                    onOpenTask={onOpenTask}
                    onOpenThread={onOpenThread}
                    onOpenChannel={onOpenChannel}
                    onOpenCanvas={onOpenCanvas}
                    onApplyChanges={onApplyChanges}
                    onAck={() => onUpdate([item.id], { doneAt: Date.now(), doneBy: author.memberId })}
                    onNotice={onNotice}
                  />
                ))
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}

function BriefingRow({
  item,
  projectName,
  author,
  onOpenTask,
  onOpenThread,
  onOpenChannel,
  onOpenCanvas,
  onApplyChanges,
  onAck,
  onNotice,
}: {
  item: InboxItem;
  projectName?: string;
  author: Author;
  onOpenTask: Props['onOpenTask'];
  onOpenThread: Props['onOpenThread'];
  onOpenChannel?: Props['onOpenChannel'];
  onOpenCanvas?: Props['onOpenCanvas'];
  onApplyChanges?: Props['onApplyChanges'];
  onAck: () => void;
  onNotice: (msg: string) => void;
}) {
  const [overriding, setOverriding] = useState(false);
  const [overrideText, setOverrideText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submitOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!overrideText.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await inboxApi.override(item.id, overrideText.trim(), author);
      if (res.changes?.length) onApplyChanges?.(res.changes);
      setOverriding(false);
      setOverrideText('');
      onNotice(outcomeText(res.resume) ? `Overrode AI answer. ${outcomeText(res.resume)}` : 'Overrode AI answer');
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`p-3 rounded-[10px] border space-y-2 ${item.doneAt ? 'bg-surface/60 border-hairline' : 'bg-surface border-strong'}`}>
      <div className="flex items-center justify-between gap-2 text-[11.5px] text-muted">
        <span className="truncate flex items-center gap-1.5">
          <Sparkles className="w-3 h-3 shrink-0" strokeWidth={1.5} />
          <span>{item.aiMeta?.delegateModel || 'AI delegate'}</span>
          {projectName && <span>· {projectName}</span>}
        </span>
        <span className="tabular-nums shrink-0">{ago(item.createdAt)}</span>
      </div>

      <div className="space-y-1">
        <div className="text-[12.5px] font-medium text-primary">{item.title.replace(/^Your AI answered: /, '')}</div>
        {item.body && <div className="text-[12px] text-secondary leading-relaxed">Ruling: {item.body}</div>}
        {(item.aiMeta?.matchedRule || item.aiMeta?.rationale) && (
          <div className="text-[11.5px] text-muted leading-relaxed">
            {item.aiMeta.matchedRule && <span className="text-secondary">Boundary: {item.aiMeta.matchedRule}. </span>}
            {item.aiMeta.rationale}
          </div>
        )}
        {item.aiMeta?.overridden && (
          <div className="text-[11.5px] px-2 py-1 rounded-[6px] bg-canvas border border-strong text-primary">
            Overridden: {item.aiMeta.overrideText}
          </div>
        )}
      </div>

      {overriding && (
        <form onSubmit={(e) => void submitOverride(e)} className="space-y-1.5 pt-1">
          <textarea
            autoFocus
            rows={2}
            value={overrideText}
            onChange={(e) => setOverrideText(e.target.value)}
            placeholder="Write the corrected ruling. Updates thread, Context, and resumes agent."
            className="w-full px-2.5 py-1.5 rounded-[6px] bg-canvas border border-hairline text-[12px] text-primary outline-none focus:border-strong resize-y"
          />
          <div className="flex justify-end gap-1.5">
            <button type="button" onClick={() => setOverriding(false)} className={btn}>
              Cancel
            </button>
            <button type="submit" disabled={busy || !overrideText.trim()} className={btnPrimary}>
              Apply override
            </button>
          </div>
        </form>
      )}

      {error && <p className="text-[12px] text-primary border-l-2 border-strong pl-2">{error}</p>}

      <div className="flex items-center justify-between gap-2 pt-0.5">
        <div className="flex items-center gap-3 text-[12px]">
          {item.threadId && (
            <button type="button" className="text-secondary hover:text-primary cursor-pointer" onClick={() => onOpenThread(item.projectId, item.threadId!)}>
              Thread
            </button>
          )}
          {item.taskId && (
            <button type="button" className="text-secondary hover:text-primary cursor-pointer" onClick={() => onOpenTask(item.projectId, item.taskId!)}>
              Task
            </button>
          )}
          {item.channelId && onOpenChannel && (
            <button type="button" className="text-secondary hover:text-primary cursor-pointer" onClick={() => onOpenChannel(item.projectId, item.channelId!)}>
              Channel
            </button>
          )}
          {item.boardId && onOpenCanvas && (
            <button type="button" className="text-secondary hover:text-primary cursor-pointer" onClick={() => onOpenCanvas(item.projectId, item.boardId!, item.messageId)}>
              Canvas
            </button>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {!item.aiMeta?.overridden && !overriding && (
            <button type="button" onClick={() => setOverriding(true)} className={`${btn} flex items-center gap-1`}>
              <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
              Override
            </button>
          )}
          {!item.doneAt && (
            <button type="button" onClick={onAck} className={`${btn} flex items-center gap-1`}>
              <Check className="w-3 h-3" strokeWidth={1.5} />
              Ack
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Row({
  item,
  task,
  thread,
  projectName,
  members,
  author,
  onOpenTask,
  onOpenThread,
  onOpenChannel,
  onOpenCanvas,
  onOpenContext,
  onApplyChanges,
  onDone,
  onNotice,
}: {
  item: InboxItem;
  task?: TaskItem;
  thread?: AgentThread;
  projectName?: string;
  members: Record<string, Member>;
  author: Author;
  onOpenTask: Props['onOpenTask'];
  onOpenThread: Props['onOpenThread'];
  onOpenChannel?: Props['onOpenChannel'];
  onOpenCanvas?: Props['onOpenCanvas'];
  onOpenContext?: Props['onOpenContext'];
  onApplyChanges?: Props['onApplyChanges'];
  onDone: () => void;
  onNotice: (msg: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [replyOpen, setReplyOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const question = item.kind === 'question' ? thread?.messages.find((m) => m.id === item.messageId)?.question : undefined;
  const canInlineReply = (item.kind === 'mention' || item.kind === 'note') && !!(item.taskId || item.channelId || item.boardId);

  const act = async (fn: () => Promise<{ changes?: Change[]; resume?: Parameters<typeof outcomeText>[0]; agent?: Parameters<typeof outcomeText>[0] }>, done: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fn();
      if (res.changes?.length) onApplyChanges?.(res.changes);
      onNotice(outcomeText(res.resume ?? res.agent) ? `${done}. ${outcomeText(res.resume ?? res.agent)}` : done);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`p-3 rounded-[10px] border space-y-2.5 ${item.readAt ? 'bg-surface border-hairline' : 'bg-surface border-strong'}`}>
      <div className="flex items-center justify-between gap-2 text-[11.5px] text-muted">
        <span className="flex items-center gap-1.5 min-w-0">
          {!item.readAt && <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0" />}
          <span className="truncate">
            {KIND_LABEL[item.kind]}
            {projectName ? `, ${projectName}` : ''}
          </span>
        </span>
        <span className="tabular-nums shrink-0">{ago(item.createdAt)}</span>
      </div>
      <div className="space-y-0.5">
        <div className="text-[13px] text-primary leading-snug">{item.title}</div>
        {item.body && <div className="text-[12px] text-secondary leading-relaxed">{item.kind === 'held' && task?.heldRun ? task.heldRun.reason : item.body}</div>}
      </div>

      {question && thread && (
        <div className="space-y-2">
          {question.options.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {question.options.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  title={o.summary}
                  disabled={busy}
                  onClick={() => void act(() => inboxApi.answer(thread.id, item.messageId!, { optionId: o.id }, author), `Answered: ${o.label}`)}
                  className={btn}
                >
                  {o.label}
                </button>
              ))}
            </div>
          )}
          {question.free && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (text.trim()) void act(() => inboxApi.answer(thread.id, item.messageId!, { text: text.trim() }, author), 'Answered');
              }}
              className="flex gap-1.5"
            >
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Answer in your own words"
                className="flex-1 h-7 px-2.5 rounded-[6px] bg-canvas border border-hairline text-[12px] text-primary placeholder:text-muted outline-none focus:border-strong"
              />
              <button type="submit" disabled={busy || !text.trim()} className={btnPrimary}>
                Send
              </button>
            </form>
          )}
        </div>
      )}

      {replyOpen && canInlineReply && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.trim()) return;
            void act(async () => {
              const res = await inboxApi.reply(item.id, text.trim(), author);
              setText('');
              setReplyOpen(false);
              return res;
            }, 'Replied');
          }}
          className="flex gap-1.5"
        >
          <input
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={`Reply to ${item.senderName || 'teammate'}...`}
            className="flex-1 h-7 px-2.5 rounded-[6px] bg-canvas border border-hairline text-[12px] text-primary placeholder:text-muted outline-none focus:border-strong"
          />
          <button type="submit" disabled={busy || !text.trim()} className={btnPrimary}>
            Send
          </button>
        </form>
      )}

      {item.kind === 'held' && task?.heldRun && (
        <div className="space-y-2">
          {editing ? (
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={4}
              className="w-full px-2.5 py-2 rounded-[6px] bg-canvas border border-hairline text-[12px] text-primary outline-none focus:border-strong resize-y"
            />
          ) : (
            <div className="text-[12px] text-muted leading-relaxed line-clamp-3 whitespace-pre-wrap">{task.heldRun.prompt}</div>
          )}
          <div className="flex flex-wrap gap-1.5">
            <button type="button" disabled={busy} className={btnPrimary} onClick={() => void act(() => inboxApi.held(task.id, 'approve', author, editing ? text : undefined), 'Approved')}>
              {editing ? 'Run' : 'Approve and run'}
            </button>
            {!editing && (
              <button
                type="button"
                className={btn}
                onClick={() => {
                  setText(task.heldRun!.prompt);
                  setEditing(true);
                }}
              >
                Edit and run
              </button>
            )}
            <button type="button" disabled={busy} className={btn} onClick={() => void act(() => inboxApi.held(task.id, 'discard', author), 'Dropped the run')}>
              Drop
            </button>
          </div>
        </div>
      )}

      {error && <p className="text-[12px] text-primary border-l-2 border-strong pl-2">{error}</p>}

      <div className="flex items-center justify-between gap-2 pt-0.5 flex-wrap">
        <div className="flex items-center gap-3 text-[12px]">
          {item.threadId && (
            <button type="button" className="text-secondary hover:text-primary cursor-pointer" onClick={() => onOpenThread(item.projectId, item.threadId!)}>
              Open thread
            </button>
          )}
          {item.taskId && (
            <button type="button" className="text-secondary hover:text-primary cursor-pointer" onClick={() => onOpenTask(item.projectId, item.taskId!)}>
              Open task
            </button>
          )}
          {item.channelId && onOpenChannel && (
            <button type="button" className="text-secondary hover:text-primary cursor-pointer" onClick={() => onOpenChannel(item.projectId, item.channelId!)}>
              Open channel
            </button>
          )}
          {item.boardId && onOpenCanvas && (
            <button type="button" className="text-secondary hover:text-primary cursor-pointer" onClick={() => onOpenCanvas(item.projectId, item.boardId!, item.messageId)}>
              Open canvas
            </button>
          )}
          {item.contextId && onOpenContext && (
            <button type="button" className="text-secondary hover:text-primary cursor-pointer" onClick={() => onOpenContext(item.projectId, item.contextId!)}>
              Open context
            </button>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {canInlineReply && !replyOpen && (
            <button type="button" className={`${btn} flex items-center gap-1`} onClick={() => setReplyOpen(true)}>
              <MessageSquare className="w-3 h-3" strokeWidth={1.5} />
              Reply
            </button>
          )}
          {question && (
            <button
              type="button"
              disabled={busy}
              className={`${btn} flex items-center gap-1`}
              title="Your AI delegate picks an answer. It is shown as your AI's answer, not yours."
              onClick={() => void act(() => inboxApi.aiAnswer(item.id, author), 'Your AI answered')}
            >
              <Sparkles className="w-3 h-3" strokeWidth={1.5} />
              Let my AI answer
            </button>
          )}
          {(item.kind === 'note' || item.kind === 'review' || item.kind === 'mention') && (
            <button type="button" className={`${btn} flex items-center gap-1`} onClick={onDone}>
              <Check className="w-3 h-3" strokeWidth={1.5} />
              Done
            </button>
          )}
        </div>
      </div>
      {question?.to && question.to !== author.memberId && (
        <div className="text-[11.5px] text-muted">Asked {members[question.to]?.name ?? 'someone else'}</div>
      )}
    </div>
  );
}

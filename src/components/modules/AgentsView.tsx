import { ModelMenu, selectedModelFor } from '../ModelMenu';
import { modelLabel } from '../../lib/models';
import { MessageAttachments, PendingAttachments, uploadChatFiles } from '../ChatAttachments';
import { DiffDrawer } from '../DiffDrawer';
import { SurfacePanel } from '../SurfacePanel';
import { post } from '../../lib/api';
import React, { useEffect, useRef, useState } from 'react';
import {
  Plus,
  ArrowUp,
  GitBranch,
  FileCode,
  Kanban,
  Check,
  RefreshCw,
  Square,
  Paperclip,
  PanelRight,
} from 'lucide-react';
import {
  AgentModelId,
  AgentRunner,
  AgentThread,
  Change,
  ChatAttachment,
  ChatMessage,
  Member,
  ModuleId,
} from '../../types/strata';
import { RichText } from '../RichText';
import { formatExactTime, formatRelativeTime, useRelativeTimeTick } from '../../lib/time';

interface AgentChatPaneProps {
  thread: AgentThread;
  runners: Record<string, AgentRunner>;
  currentUser: Member;
  /** Names who an agent question was sent to. */
  members?: Record<string, Member>;
  compact?: boolean;
  onSendMessage: (
    threadId: string,
    text: string,
    runnerId: AgentModelId,
    dispatchTask: boolean,
    attachments?: ChatAttachment[]
  ) => Promise<boolean> | boolean | void;
  onChangeThreadRunner: (threadId: string, runnerId: AgentModelId) => void;
  onHandoffThread?: (threadId: string, runnerId: AgentModelId) => void;
  onCancelMessage?: (threadId: string, messageId: string) => Promise<void>;
  onApplyChanges?: (changes: Change[]) => void;
  onAnswerQuestion: (threadId: string, messageId: string, answer: { optionId?: string; text?: string }) => void;
  onNavigate: (mod: ModuleId, itemId?: string) => void;
}

export const AgentChatPane: React.FC<AgentChatPaneProps> = ({
  thread,
  runners,
  currentUser,
  members,
  compact = false,
  onSendMessage,
  onChangeThreadRunner,
  onHandoffThread,
  onCancelMessage,
  onApplyChanges,
  onAnswerQuestion,
  onNavigate,
}) => {
  const [input, setInput] = useState('');
  const [dispatchMode, setDispatchMode] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const [surfacesOpen, setSurfacesOpen] = useState(false);
  const [stoppingIds, setStoppingIds] = useState<Record<string, boolean>>({});
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const now = useRelativeTimeTick();

  const attachFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).filter((f) => f.size > 0);
    if (!files.length) return;
    setUploading(true);
    setAttachError(null);
    try {
      const res = await uploadChatFiles(thread.projectId, files, currentUser.name);
      if (res.changes?.length) onApplyChanges?.(res.changes);
      setPendingAttachments((prev) => [...prev, ...res.attachments]);
    } catch (e) {
      setAttachError((e as Error).message || 'Could not upload file');
    } finally {
      setUploading(false);
    }
  };

  const handleStopMessage = async (messageId: string) => {
    if (stoppingIds[messageId]) return;
    setStoppingIds((prev) => ({ ...prev, [messageId]: true }));
    try {
      if (onCancelMessage) {
        await onCancelMessage(thread.id, messageId);
      } else {
        await post(`/api/threads/${encodeURIComponent(thread.id)}/cancel`, { messageId });
      }
    } finally {
      setStoppingIds((prev) => {
        const next = { ...prev };
        delete next[messageId];
        return next;
      });
    }
  };

  const currentRunner = runners[thread.runnerId] || runners['claude-opus'];
  const currentModelId = selectedModelFor(thread.runnerId);
  const currentModelName = currentModelId ? modelLabel(currentModelId) : currentRunner.name;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [thread.id, thread.messages.length]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((!input.trim() && !pendingAttachments.length) || sending || uploading) return;
    setSending(true);
    try {
      const ok = await onSendMessage(
        thread.id,
        input.trim(),
        thread.runnerId,
        dispatchMode,
        pendingAttachments.length ? pendingAttachments : undefined
      );
      if (ok !== false) {
        setInput('');
        setPendingAttachments([]);
        setDispatchMode(false);
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <>
    <div
      className={`flex-1 flex flex-col min-w-0 h-full overflow-hidden bg-canvas relative ${
        dragOver ? 'ring-2 ring-inset ring-[var(--accent)]' : ''
      }`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (e.dataTransfer.files?.length) void attachFiles(e.dataTransfer.files);
      }}
    >
      {dragOver && (
        <div className="pointer-events-none absolute inset-3 z-20 rounded-[12px] border-2 border-dashed border-[var(--accent)] bg-canvas/85 flex items-center justify-center text-[13px] font-medium text-primary">
          Drop images or files to send to {currentModelName}
        </div>
      )}
      {/* Thread context header */}
      <div className="h-11 px-5 border-b border-hairline flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="text-[13px] font-medium text-primary truncate">{thread.title}</span>
          {thread.branch && (
            <span className="hidden sm:inline-flex items-center gap-1 text-[12px] font-mono text-muted">
              <GitBranch className="w-3.5 h-3.5" strokeWidth={1.5} />
              {thread.branch}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {thread.linkedTaskId && thread.branch && compact && (
            <button
              type="button"
              onClick={() => setDiffOpen(true)}
              className="h-7 px-2.5 rounded-[6px] bg-surface border border-hairline hover:border-strong flex items-center gap-1 text-[12px] text-secondary hover:text-primary cursor-pointer"
            >
              <FileCode className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>View changes</span>
            </button>
          )}
          {!compact && (
            <button
              type="button"
              onClick={() => setSurfacesOpen((v) => !v)}
              aria-pressed={surfacesOpen}
              aria-label="Toggle surfaces panel"
              title="Browser, terminal, files, diff and pull request"
              className={`h-7 w-7 rounded-[6px] border flex items-center justify-center cursor-pointer ${
                surfacesOpen ? 'bg-selected border-strong text-primary' : 'bg-surface border-hairline hover:border-strong text-secondary hover:text-primary'
              }`}
            >
              <PanelRight className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
          )}
          {thread.linkedTaskId && (
            <button
              onClick={() => onNavigate('tasks', thread.linkedTaskId)}
              className="h-7 px-2.5 rounded-[6px] bg-surface border border-hairline hover:border-strong flex items-center gap-1.5 text-[12px] font-mono text-secondary hover:text-primary cursor-pointer"
            >
              <Kanban className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>{thread.linkedTaskId}</span>
            </button>
          )}
        </div>
      </div>

      {diffOpen && thread.linkedTaskId && (
        <DiffDrawer taskId={thread.linkedTaskId} taskTitle={thread.title} onClose={() => setDiffOpen(false)} />
      )}

      {/* Messages stream */}
      <div className="flex-1 overflow-y-auto px-5 py-6">
        <div className={`${compact ? 'max-w-full' : 'max-w-[700px]'} mx-auto space-y-6`}>
          {thread.messages.length === 0 && (
            <div className="pt-16 text-center space-y-1.5">
              <p className="text-[14px] text-primary">No messages yet</p>
              <p className="text-[12.5px] text-secondary leading-relaxed">
                Ask {currentRunner.name} anything about this project below, or use Dispatch as task to have it build something. Room chat on the Canvas is a separate team chat.
              </p>
            </div>
          )}
          {thread.messages.map((msg) => {
            const isHuman = msg.role === 'human';
            return (
              <div key={msg.id} className="space-y-2">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="font-medium text-primary flex items-center gap-1.5">
                    <span>{msg.senderName}</span>
                    {msg.senderHandle && <span className="text-muted font-normal">{msg.senderHandle}</span>}
                    {msg.simulated && <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-subtle text-muted font-normal">Simulated (local)</span>}
                  </span>
                  <span className="text-muted shrink-0" title={formatExactTime(msg.timestamp, msg.id)}>
                    {formatRelativeTime(msg.timestamp, now, msg.id)}
                  </span>
                </div>

                <div
                  className={`text-[14px] leading-relaxed break-words ${
                    isHuman
                      ? 'p-3.5 rounded-[12px] bg-surface border border-hairline text-primary whitespace-pre-wrap'
                      : 'text-secondary'
                  }`}
                >
                  {msg.text ? isHuman ? msg.text : <RichText text={msg.text} /> : msg.streaming ? <span className="text-muted animate-pulse">Working...</span> : null}
                  {msg.streaming && msg.text && <span className="inline-block w-1.5 h-3.5 ml-0.5 align-middle bg-[var(--text-muted)] animate-pulse" />}
                  <MessageAttachments items={msg.attachments} projectId={thread.projectId} onSavedToFiles={onApplyChanges} />
                  {msg.streaming && (
                    <div className="mt-2">
                      <button
                        type="button"
                        disabled={!!stoppingIds[msg.id]}
                        onClick={() => void handleStopMessage(msg.id)}
                        className="h-6 px-2.5 rounded-[6px] border border-red-500/50 bg-red-500/10 text-red-400 hover:bg-red-500/20 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <Square className="w-2.5 h-2.5 fill-current" />
                        <span>{stoppingIds[msg.id] ? 'Stopping...' : 'Stop'}</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Files touched */}
                {msg.filesTouched && msg.filesTouched.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap pt-1">
                    {msg.filesTouched.map((file) => (
                      <span
                        key={file}
                        className="inline-flex items-center gap-1.5 px-2 py-1 rounded-[6px] bg-surface border border-hairline font-mono text-[11.5px] text-muted"
                      >
                        <FileCode className="w-3.5 h-3.5" strokeWidth={1.5} />
                        {file}
                      </span>
                    ))}
                  </div>
                )}

                {/* Inline agent question card */}
                {msg.question && (
                  <div className="mt-3 p-4 rounded-[12px] bg-surface border border-strong space-y-3">
                    <div className="text-[13px] font-medium text-primary">{msg.question.prompt}</div>

                    <QuestionCard
                      question={msg.question}
                      askedName={msg.question.to ? members?.[msg.question.to]?.name : undefined}
                      onAnswer={(a) => onAnswerQuestion(thread.id, msg.id, a)}
                    />
                  </div>
                )}

                {/* Seamless quota runner switch */}
                {msg.quotaWarning && (
                  <div className="mt-3 p-3.5 rounded-[12px] bg-surface border border-hairline flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className="text-[13px] text-primary font-medium">
                        Usage limit reached on {(msg.runnerId && runners[msg.runnerId]?.name) || 'this model'}
                      </div>
                      <div className="text-[12px] text-muted">
                        {msg.quotaWarning.testsStatus} on <span className="font-mono">{msg.quotaWarning.branch}</span>
                      </div>
                    </div>

                    {msg.quotaWarning.handedOffTo ? (
                      <span className="text-[12px] text-secondary flex items-center gap-1.5 shrink-0">
                        <Check className="w-4 h-4" strokeWidth={1.5} />
                        Continued with {runners[msg.quotaWarning.handedOffTo]?.name}
                      </span>
                    ) : (
                      <button
                        onClick={() => (onHandoffThread ?? onChangeThreadRunner)(thread.id, 'codex')}
                        className="h-8 px-3 rounded-[8px] btn-primary text-[12px] font-medium flex items-center gap-1.5 shrink-0 cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} />
                        <span>Continue with Codex</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          <div ref={bottomRef} />
        </div>
      </div>

      {/* Unified composer */}
      <div className="p-4 pt-2 bg-canvas shrink-0">
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className={`${compact ? 'max-w-full' : 'max-w-[700px]'} mx-auto rounded-[14px] bg-surface border border-strong p-3 space-y-2.5`}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) void attachFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <PendingAttachments
            items={pendingAttachments}
            onRemove={(id) => setPendingAttachments((prev) => prev.filter((a) => a.id !== id))}
          />
          {attachError && <div className="text-[11.5px] text-red-400">{attachError}</div>}
          <textarea
            data-guide="agent-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData?.files ?? []);
              if (files.length) {
                e.preventDefault();
                void attachFiles(files);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSubmit(e);
              }
            }}
            rows={2}
            placeholder={`Message ${currentModelName} with full project context... (Shift+Enter for new line, drop or paste files)`}
            className="w-full bg-transparent text-[13.5px] text-primary placeholder:text-muted outline-none resize-none leading-relaxed"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 relative">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                title="Attach images or files"
                className="w-7 h-7 rounded-[6px] border border-hairline text-muted hover:text-primary hover:border-strong flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-40"
              >
                <Paperclip className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
              <ModelMenu
                value={thread.runnerId}
                align="left"
                showStatus={!compact}
                runners={runners}
                dataGuide="model"
                onChange={(m) => m !== thread.runnerId && onChangeThreadRunner(thread.id, m)}
              />

              <button
                type="button"
                data-guide="agent-dispatch"
                onClick={() => setDispatchMode((v) => !v)}
                className={`h-7 px-2.5 rounded-[6px] border text-[12px] whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  dispatchMode
                    ? 'bg-accent-soft border-[var(--accent)] text-primary'
                    : 'bg-transparent border-hairline text-muted hover:text-primary'
                }`}
              >
                Dispatch as task
              </button>
            </div>

            <div className="flex items-center gap-2 shrink-0 ml-auto">
              <span className="hidden lg:inline text-[11px] text-muted whitespace-nowrap">
                {uploading ? 'Uploading...' : sending ? 'Sending...' : `Sending as ${currentUser.name}`}
              </span>
              <button
                type="submit"
                aria-label="Send message to agent"
                disabled={(!input.trim() && !pendingAttachments.length) || uploading || sending}
                className="w-8 h-8 rounded-[8px] btn-primary flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:opacity-35"
              >
                <ArrowUp className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
    {surfacesOpen && !compact && <SurfacePanel key={thread.id} thread={thread} onClose={() => setSurfacesOpen(false)} onNavigate={onNavigate} />}
    </>
  );
};

interface AgentsViewProps {
  threads: AgentThread[];
  activeThreadId: string;
  onSelectThread: (id: string) => void;
  onCreateThread: () => void;
  runners: Record<string, AgentRunner>;
  currentUser: Member;
  members?: Record<string, Member>;
  onSendMessage: (
    threadId: string,
    text: string,
    runnerId: AgentModelId,
    dispatchTask: boolean,
    attachments?: ChatAttachment[]
  ) => Promise<boolean> | boolean | void;
  onChangeThreadRunner: (threadId: string, runnerId: AgentModelId) => void;
  onHandoffThread?: (threadId: string, runnerId: AgentModelId) => void;
  onCancelMessage?: (threadId: string, messageId: string) => Promise<void>;
  onApplyChanges?: (changes: Change[]) => void;
  onAnswerQuestion: (threadId: string, messageId: string, answer: { optionId?: string; text?: string }) => void;
  onNavigate: (mod: ModuleId, itemId?: string) => void;
}

export const AgentsView: React.FC<AgentsViewProps> = ({
  threads,
  activeThreadId,
  onSelectThread,
  onCreateThread,
  runners,
  currentUser,
  members,
  onSendMessage,
  onChangeThreadRunner,
  onHandoffThread,
  onCancelMessage,
  onApplyChanges,
  onAnswerQuestion,
  onNavigate,
}) => {
  const now = useRelativeTimeTick();
  const activeThread = threads.find((t) => t.id === activeThreadId) || threads[0];

  return (
    <div className="h-full flex overflow-hidden">
      {/* Left thread list */}
      <div className="w-[260px] shrink-0 border-r border-hairline bg-surface/40 flex flex-col">
        <div className="h-11 px-3 border-b border-hairline flex items-center justify-between">
          <span className="text-[13px] font-medium text-primary">Threads</span>
          <button
            onClick={onCreateThread}
            className="h-7 px-2 rounded-[6px] hover-surface flex items-center gap-1 text-[12px] text-secondary hover:text-primary cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>New</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
          {threads.map((th) => {
            const selected = activeThread?.id === th.id;
            const runner = runners[th.runnerId];
            const isRunning = th.messages.some((m) => m.streaming);
            return (
              <button
                key={th.id}
                onClick={() => onSelectThread(th.id)}
                className={`w-full text-left px-3 py-2.5 rounded-[8px] transition-colors cursor-pointer ${
                  selected ? 'bg-selected text-primary' : 'hover-surface text-secondary hover:text-primary'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-medium truncate">{th.title}</span>
                  {isRunning ? (
                    <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-emerald-400 shrink-0" title="Agent is running">
                      <span className="relative flex h-2 w-2">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                        <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
                      </span>
                      <span>Running</span>
                    </span>
                  ) : th.status === 'waiting-input' ? (
                    <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" />
                  ) : null}
                </div>
                <div className="flex items-center justify-between mt-1 text-[11.5px] text-muted">
                  <span className="truncate">{runner?.name}</span>
                  <span className="shrink-0" title={formatExactTime(th.updatedAt, th.messages[th.messages.length - 1]?.id ?? th.id)}>
                    {isRunning ? 'Working...' : formatRelativeTime(th.updatedAt, now, th.messages[th.messages.length - 1]?.id ?? th.id)}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Main chat canvas */}
      {activeThread && (
        <AgentChatPane
          thread={activeThread}
          runners={runners}
          currentUser={currentUser}
          members={members}
          onSendMessage={onSendMessage}
          onChangeThreadRunner={onChangeThreadRunner}
          onHandoffThread={onHandoffThread}
          onCancelMessage={onCancelMessage}
          onApplyChanges={onApplyChanges}
          onAnswerQuestion={onAnswerQuestion}
          onNavigate={onNavigate}
        />
      )}
    </div>
  );
};

/** An agent question: pick an option, or answer in your own words when the agent allows it. */
function QuestionCard({
  question,
  askedName,
  onAnswer,
}: {
  question: NonNullable<ChatMessage['question']>;
  askedName?: string;
  onAnswer: (a: { optionId?: string; text?: string }) => void;
}) {
  const [text, setText] = React.useState('');
  const answered = question.resolvedOptionId || question.answerText;
  if (answered) {
    const label = question.answerText ?? question.options.find((o) => o.id === question.resolvedOptionId)?.label;
    return (
      <div className="flex items-center justify-between gap-3 text-[13px] text-secondary bg-subtle/60 px-3 py-2 rounded-[8px]">
        <span className="flex items-center gap-2 min-w-0">
          <Check className="w-4 h-4 text-primary shrink-0" strokeWidth={1.5} />
          <span className="truncate">{label}</span>
        </span>
        <span className="text-[12px] text-muted shrink-0">{question.answeredByAi ? `AI answer for ${question.resolvedBy?.replace(/'s AI$/, '')}` : `Answered by ${question.resolvedBy}`}</span>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {askedName && <div className="text-[12px] text-muted">Asked {askedName}</div>}
      {question.options.map((opt) => (
        <button
          key={opt.id}
          onClick={() => onAnswer({ optionId: opt.id })}
          className="w-full text-left p-3 rounded-[8px] bg-canvas border border-hairline hover:border-strong transition-colors cursor-pointer"
        >
          <div className="text-[13px] font-medium text-primary">{opt.label}</div>
          <div className="text-[12px] text-muted mt-0.5">{opt.summary}</div>
        </button>
      ))}
      {question.free && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) onAnswer({ text: text.trim() });
          }}
          className="flex gap-1.5"
        >
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Answer in your own words"
            className="flex-1 h-8 px-2.5 rounded-[7px] bg-canvas border border-hairline text-[12.5px] text-primary placeholder:text-muted outline-none focus:border-strong"
          />
          <button type="submit" disabled={!text.trim()} className="h-8 px-3 rounded-[7px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40">
            Answer
          </button>
        </form>
      )}
    </div>
  );
}

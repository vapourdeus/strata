import { ModelMenu } from '../ModelMenu';
import React, { useEffect, useRef, useState } from 'react';
import {
  Plus,
  ArrowUp,
  ChevronDown,
  GitBranch,
  FileCode,
  Kanban,
  Check,
  RefreshCw,
} from 'lucide-react';
import {
  AgentModelId,
  AgentRunner,
  AgentThread,
  Member,
  ModuleId,
} from '../../types/strata';
import { RichText } from '../RichText';

interface AgentChatPaneProps {
  thread: AgentThread;
  runners: Record<string, AgentRunner>;
  currentUser: Member;
  compact?: boolean;
  onSendMessage: (threadId: string, text: string, runnerId: AgentModelId, dispatchTask: boolean) => void;
  onChangeThreadRunner: (threadId: string, runnerId: AgentModelId) => void;
  onAnswerQuestion: (threadId: string, messageId: string, optionId: string) => void;
  onNavigate: (mod: ModuleId, itemId?: string) => void;
}

export const AgentChatPane: React.FC<AgentChatPaneProps> = ({
  thread,
  runners,
  currentUser,
  compact = false,
  onSendMessage,
  onChangeThreadRunner,
  onAnswerQuestion,
  onNavigate,
}) => {
  const [input, setInput] = useState('');
  const [dispatchMode, setDispatchMode] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const currentRunner = runners[thread.runnerId] || runners['claude-opus'];

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [thread.id, thread.messages.length]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;
    onSendMessage(thread.id, input.trim(), thread.runnerId, dispatchMode);
    setInput('');
    setDispatchMode(false);
  };

  return (
    <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden bg-canvas">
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

      {/* Messages stream */}
      <div className="flex-1 overflow-y-auto px-5 py-6">
        <div className={`${compact ? 'max-w-full' : 'max-w-[700px]'} mx-auto space-y-6`}>
          {thread.messages.map((msg) => {
            const isHuman = msg.role === 'human';
            return (
              <div key={msg.id} className="space-y-2">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="font-medium text-primary">
                    {msg.senderName}
                    {msg.senderHandle && <span className="text-muted font-normal ml-1.5">{msg.senderHandle}</span>}
                  </span>
                  <span className="text-muted">{msg.timestamp}</span>
                </div>

                <div
                  className={`text-[14px] leading-relaxed break-words ${
                    isHuman
                      ? 'p-3.5 rounded-[12px] bg-surface border border-hairline text-primary whitespace-pre-wrap'
                      : 'text-secondary'
                  }`}
                >
                  {msg.text ? isHuman ? msg.text : <RichText text={msg.text} /> : msg.streaming ? <span className="text-muted animate-pulse">Working</span> : null}
                  {msg.streaming && msg.text && <span className="inline-block w-1.5 h-3.5 ml-0.5 align-middle bg-[var(--text-muted)] animate-pulse" />}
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

                    {msg.question.resolvedOptionId ? (
                      <div className="flex items-center justify-between text-[13px] text-secondary bg-subtle/60 px-3 py-2 rounded-[8px]">
                        <span className="flex items-center gap-2">
                          <Check className="w-4 h-4 text-primary" strokeWidth={1.5} />
                          <span>
                            {msg.question.options.find((o) => o.id === msg.question?.resolvedOptionId)?.label}
                          </span>
                        </span>
                        <span className="text-[12px] text-muted">Confirmed by {msg.question.resolvedBy}</span>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {msg.question.options.map((opt) => (
                          <button
                            key={opt.id}
                            onClick={() => onAnswerQuestion(thread.id, msg.id, opt.id)}
                            className="w-full text-left p-3 rounded-[8px] bg-canvas border border-hairline hover:border-strong transition-colors cursor-pointer"
                          >
                            <div className="text-[13px] font-medium text-primary">{opt.label}</div>
                            <div className="text-[12px] text-muted mt-0.5">{opt.summary}</div>
                          </button>
                        ))}
                      </div>
                    )}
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
                        onClick={() => onChangeThreadRunner(thread.id, 'codex')}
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
          onSubmit={handleSubmit}
          className={`${compact ? 'max-w-full' : 'max-w-[700px]'} mx-auto rounded-[14px] bg-surface border border-strong p-3 space-y-2.5`}
        >
          <textarea
            data-guide="agent-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit(e);
              }
            }}
            rows={2}
            placeholder={`Message ${currentRunner.name} with full project context...`}
            className="w-full bg-transparent text-[13.5px] text-primary placeholder:text-muted outline-none resize-none leading-relaxed"
          />

          <div className="flex items-center justify-between gap-2 relative">
            <div className="flex items-center gap-2">
              <ModelMenu
                value={thread.runnerId}
                align="left"
                showQuota
                runners={runners}
                onChange={(m) => m !== thread.runnerId && onChangeThreadRunner(thread.id, m)}
              />

              <button
                type="button"
                onClick={() => setDispatchMode((v) => !v)}
                className={`h-7 px-2.5 rounded-[6px] border text-[12px] transition-colors cursor-pointer ${
                  dispatchMode
                    ? 'bg-accent-soft border-[var(--accent)] text-primary'
                    : 'bg-transparent border-hairline text-muted hover:text-primary'
                }`}
              >
                Dispatch as task
              </button>
            </div>

            <div className="flex items-center gap-2">
              <span className="hidden sm:inline text-[11px] text-muted">Sending as {currentUser.name}</span>
              <button
                type="submit"
                disabled={!input.trim()}
                className="w-8 h-8 rounded-[8px] btn-primary flex items-center justify-center transition-colors cursor-pointer disabled:opacity-35"
              >
                <ArrowUp className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};

interface AgentsViewProps {
  threads: AgentThread[];
  activeThreadId: string;
  onSelectThread: (id: string) => void;
  onCreateThread: () => void;
  runners: Record<string, AgentRunner>;
  currentUser: Member;
  onSendMessage: (threadId: string, text: string, runnerId: AgentModelId, dispatchTask: boolean) => void;
  onChangeThreadRunner: (threadId: string, runnerId: AgentModelId) => void;
  onAnswerQuestion: (threadId: string, messageId: string, optionId: string) => void;
  onNavigate: (mod: ModuleId, itemId?: string) => void;
}

export const AgentsView: React.FC<AgentsViewProps> = ({
  threads,
  activeThreadId,
  onSelectThread,
  onCreateThread,
  runners,
  currentUser,
  onSendMessage,
  onChangeThreadRunner,
  onAnswerQuestion,
  onNavigate,
}) => {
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
                  {th.status === 'waiting-input' && (
                    <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" />
                  )}
                </div>
                <div className="flex items-center justify-between mt-1 text-[11.5px] text-muted">
                  <span>{runner?.name}</span>
                  <span>{th.updatedAt}</span>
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
          onSendMessage={onSendMessage}
          onChangeThreadRunner={onChangeThreadRunner}
          onAnswerQuestion={onAnswerQuestion}
          onNavigate={onNavigate}
        />
      )}
    </div>
  );
};

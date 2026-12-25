import React, { useState } from 'react';
import { Check, RefreshCw, ShieldAlert } from 'lucide-react';
import type { Change, TaskItem } from '../types/strata';
import { ApiError, post } from '../lib/api';
import { formatExactTime, formatRelativeTime } from '../lib/time';

interface AiReviewCardProps {
  task: TaskItem;
  onApplyChanges?: (changes: Change[]) => void;
}

const errText = (e: unknown) => (e instanceof ApiError ? e.message : (e as Error).message || 'Could not run review.');

/** Displays the second-model AI review for a task and lets the reviewer trigger or re-run it. */
export const AiReviewCard: React.FC<AiReviewCardProps> = ({ task, onApplyChanges }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const review = task.aiReview;

  const triggerReview = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await post<{ changes?: Change[] }>(`/api/tasks/${encodeURIComponent(task.id)}/ai-review`, {});
      if (res.changes?.length) onApplyChanges?.(res.changes);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-3 rounded-[8px] bg-canvas border border-hairline space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {review ? (
            review.verdict === 'approve' ? (
              <Check className="w-3.5 h-3.5 text-secondary shrink-0" strokeWidth={1.8} />
            ) : (
              <ShieldAlert className="w-3.5 h-3.5 text-primary shrink-0" strokeWidth={1.6} />
            )
          ) : null}
          <span className="text-[12.5px] font-medium text-primary truncate">
            {review
              ? review.verdict === 'approve'
                ? 'AI review: Approve'
                : 'AI review: Changes requested'
              : 'AI review'}
          </span>
          {review && (
            <span className="text-[11.5px] text-muted truncate">
              by {review.reviewerName}
              {review.simulated ? ' (offline)' : ''}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {review && (
            <span className="text-[11px] text-muted tabular-nums" title={formatExactTime(review.reviewedAt)}>
              {formatRelativeTime(review.reviewedAt)}
            </span>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void triggerReview()}
            className="h-7 px-2.5 rounded-[6px] border border-hairline hover:border-strong text-[11.5px] text-secondary hover:text-primary inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
          >
            <RefreshCw className={`w-3 h-3 ${busy ? 'animate-spin' : ''}`} strokeWidth={1.5} />
            <span>{busy ? 'Reviewing' : review ? 'Re-run review' : 'Run AI review'}</span>
          </button>
        </div>
      </div>

      {error && <p className="text-[12px] text-primary border-l-2 border-strong pl-2">{error}</p>}

      {!review && !busy && (
        <p className="text-[12px] text-muted leading-relaxed">
          Run a second-model review to check the diff and checklist before merging.
        </p>
      )}

      {review && (
        <>
          <p className="text-[12px] text-secondary leading-relaxed">{review.summary}</p>
          {review.findings.length > 0 && (
            <ul className="space-y-1.5 pt-1 border-t border-hairline">
              {review.findings.map((f, idx) => (
                <li key={idx} className="text-[12px] text-secondary flex items-start gap-2 leading-relaxed">
                  <span className="px-1.5 py-0.5 rounded-[4px] bg-subtle border border-hairline text-[10.5px] text-muted shrink-0 capitalize">
                    {f.severity}
                  </span>
                  <span className="min-w-0">
                    {f.file && (
                      <code className="font-mono text-[11.5px] text-primary mr-1.5">
                        {f.file}
                        {f.line ? `:${f.line}` : ''}
                      </code>
                    )}
                    <span>{f.note}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
};

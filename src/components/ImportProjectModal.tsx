import React, { useEffect, useState } from 'react';
import { X, Copy, Check, GitBranch, MessageSquare } from 'lucide-react';

interface ImportProjectModalProps {
  open: boolean;
  onClose: () => void;
  onCompleteImport: (input: { source: string; driveUrl: string; bundle: string }) => Promise<void>;
  loadPrompt?: () => Promise<string>;
  defaultDriveUrl?: string;
}

const FALLBACK_PROMPT = `Export a Strata Migration Bundle as JSON for our current project so we can move into Strata without losing context. Use exactly these keys:
{
  "project_name": "...",
  "summary": "one paragraph product summary",
  "confirmed_decisions": [{ "title": "binding ruling", "rationale": "why" }],
  "open_questions": [{ "question": "...", "owner": "who decides" }],
  "active_tasks": [{ "title": "...", "branch": "git branch", "status": "in progress | blocked | review", "blocker": "optional" }],
  "conventions": ["coding rules, test commands, pitfalls to avoid"]
}`;


export const ImportProjectModal: React.FC<ImportProjectModalProps> = ({
  open,
  onClose,
  onCompleteImport,
  loadPrompt,
  defaultDriveUrl,
}) => {
  const [step, setStep] = useState<'repo' | 'chat'>('repo');
  const [repoInput, setRepoInput] = useState('');
  const [driveInput, setDriveInput] = useState('');
  const [bundleInput, setBundleInput] = useState('');
  const [copied, setCopied] = useState(false);
  const [prompt, setPrompt] = useState(FALLBACK_PROMPT);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open && defaultDriveUrl) setDriveInput((cur) => cur || defaultDriveUrl);
  }, [open, defaultDriveUrl]);

  useEffect(() => {
    if (open && loadPrompt) loadPrompt().then(setPrompt).catch(() => undefined);
  }, [open, loadPrompt]);

  if (!open) return null;

  const handleImport = async () => {
    setBusy(true);
    setError(null);
    try {
      await onCompleteImport({ source: repoInput.trim(), driveUrl: driveInput.trim(), bundle: bundleInput.trim() });
      setStep('repo');
      setRepoInput('');
      setDriveInput('');
      setBundleInput('');
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCopyPrompt = () => {
    navigator.clipboard?.writeText(prompt).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[600px] max-h-[86vh] overflow-y-auto rounded-[14px] bg-elevated border border-strong p-6 space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-[12px] text-muted">
              Step {step === 'repo' ? '1' : '2'} of 2
            </div>
            <h2 className="text-[18px] font-semibold text-primary mt-0.5">Import existing project</h2>
          </div>
          <button onClick={onClose} className="text-muted hover:text-primary cursor-pointer">
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {step === 'repo' ? (
          <div className="space-y-4">
            <p className="text-[13px] text-secondary leading-relaxed">
              Point Strata at your existing repository and optional cloud folder. Floorplan scans the codebase to draw your Blueprint map and draft initial Context docs automatically.
            </p>

            <div className="space-y-1.5">
              <label className="text-[12px] text-secondary flex items-center gap-1.5">
                <GitBranch className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>GitHub repository or local folder path</span>
              </label>
              <input
                value={repoInput}
                onChange={(e) => setRepoInput(e.target.value)}
                placeholder="https://github.com/owner/repo or C:\\code\\my-app"
                className="w-full h-9 px-3 rounded-[8px] bg-canvas border border-hairline font-mono text-[12px] text-primary outline-none focus:border-strong"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[12px] text-secondary">Google Drive or SharePoint folder to mirror (optional)</label>
              <input
                value={driveInput}
                onChange={(e) => setDriveInput(e.target.value)}
                placeholder="https://drive.google.com/drive/folders/..."
                className="w-full h-9 px-3 rounded-[8px] bg-canvas border border-hairline font-mono text-[12px] text-primary outline-none focus:border-strong"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={onClose}
                className="h-9 px-3.5 rounded-[8px] text-[13px] text-secondary hover:text-primary cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={() => setStep('chat')}
                disabled={!repoInput.trim()}
                className="h-9 px-4 rounded-[8px] btn-primary text-[13px] font-medium cursor-pointer disabled:opacity-40"
              >
                Next: migrate chat context
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <p className="text-[13px] text-secondary leading-relaxed">
              Copy this prompt into your current Claude, Codex or ChatGPT session so it exports all active decisions, open questions and in-progress work into Strata.
            </p>

            <div className="rounded-[10px] bg-canvas border border-hairline overflow-hidden">
              <div className="px-3.5 py-2 border-b border-hairline flex items-center justify-between bg-surface/50">
                <span className="text-[11.5px] font-mono text-muted">Migration prompt</span>
                <button
                  onClick={handleCopyPrompt}
                  className="h-7 px-2.5 rounded-[6px] bg-surface border border-hairline flex items-center gap-1.5 text-[11.5px] text-primary cursor-pointer"
                >
                  {copied ? <Check className="w-3.5 h-3.5" strokeWidth={1.5} /> : <Copy className="w-3.5 h-3.5" strokeWidth={1.5} />}
                  <span>{copied ? 'Copied' : 'Copy prompt'}</span>
                </button>
              </div>
              <pre className="p-3.5 font-mono text-[11.5px] text-secondary whitespace-pre-wrap leading-relaxed">
                {prompt}
              </pre>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[12px] text-secondary flex items-center gap-1.5">
                  <MessageSquare className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>Paste exported context bundle here</span>
                </label>
              </div>
              <textarea
                value={bundleInput}
                onChange={(e) => setBundleInput(e.target.value)}
                rows={6}
                placeholder="Paste the JSON or Markdown output from your existing Claude or Codex chat..."
                className="w-full p-3 rounded-[8px] bg-canvas border border-hairline font-mono text-[12px] text-primary outline-none focus:border-strong resize-none"
              />
              <p className="text-[11.5px] text-muted">Optional. Without a bundle Strata imports the codebase only.</p>
            </div>

            {busy && (
              <div className="p-3 rounded-[8px] bg-surface border border-hairline text-[12.5px] text-secondary animate-pulse">
                Cloning and scanning {repoInput.trim()}. Floorplan keeps mapping the codebase in the background.
              </div>
            )}
            {error && <div className="p-3 rounded-[8px] bg-surface border border-strong text-[12.5px] text-primary">{error}</div>}

            <div className="flex justify-between items-center pt-1">
              <button
                onClick={() => setStep('repo')}
                className="h-9 px-3.5 rounded-[8px] text-[13px] text-secondary hover:text-primary cursor-pointer"
              >
                Back
              </button>
              <button
                onClick={() => void handleImport()}
                disabled={busy}
                className="h-9 px-4 rounded-[8px] btn-primary text-[13px] font-medium cursor-pointer disabled:opacity-40"
              >
                Import into Strata
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

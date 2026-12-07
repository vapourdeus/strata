import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { api } from '../../lib/api';

interface Preview {
  tasks: { id: string; title: string; status: string }[];
  contextDocs: string[];
  blueprints: string[];
}

/** Starting over is a deliberate step: list what goes, then ask for the project name to confirm. */
export function ResetPlanModal({ projectId, projectName, onClose, onReset }: { projectId: string; projectName: string; onClose: () => void; onReset: () => Promise<void> }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Preview>(`/api/projects/${projectId}/reset-plan`)
      .then(setPreview)
      .catch((e: Error) => setError(e.message));
  }, [projectId]);

  const started = preview?.tasks.filter((t) => t.status !== 'Ready' && t.status !== 'Backlog').length ?? 0;
  const ok = typed.trim() === projectName.trim();

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => !busy && onClose()}>
      <div onClick={(e) => e.stopPropagation()} className="w-full max-w-[460px] rounded-[14px] bg-elevated border border-strong p-6 space-y-4">
        <div className="flex items-start justify-between">
          <h2 className="text-[16px] font-medium text-primary">Reset project plan</h2>
          <button onClick={onClose} className="text-muted hover:text-primary cursor-pointer" aria-label="Close">
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>
        {!preview && !error && <p className="text-[13px] text-secondary">Checking what Finalize created</p>}
        {preview && (
          <>
            <p className="text-[13px] text-secondary leading-relaxed">
              This deletes everything Finalize created for {projectName}, so you can plan it again from your canvases. Your canvases, files and tasks people added by hand stay.
            </p>
            <ul className="text-[13px] text-primary space-y-1 tabular-nums">
              <li>{preview.tasks.length} tasks{started ? `, ${started} already started` : ''}</li>
              <li>{preview.contextDocs.length} Context documents</li>
              <li>{preview.blueprints.length} Blueprints</li>
            </ul>
            <label className="block space-y-1.5">
              <span className="text-[12px] text-secondary">Type the project name to confirm</span>
              <input
                autoFocus
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder={projectName}
                className="w-full h-9 px-3 rounded-[8px] bg-canvas border border-hairline text-[13px] text-primary outline-none focus:border-strong"
              />
            </label>
          </>
        )}
        {error && <p className="text-[12.5px] text-primary">{error}</p>}
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="h-9 px-3.5 rounded-[8px] text-[13px] text-secondary hover:text-primary cursor-pointer">
            Cancel
          </button>
          <button
            disabled={!ok || busy || !preview}
            onClick={async () => {
              setBusy(true);
              try {
                await onReset();
                onClose();
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
            className="h-9 px-4 rounded-[8px] btn-primary text-[13px] font-medium cursor-pointer disabled:opacity-40"
          >
            Delete and reset
          </button>
        </div>
      </div>
    </div>
  );
}

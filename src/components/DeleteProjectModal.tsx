import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { api } from '../lib/api';

interface Preview {
  boards: number;
  tasks: number;
  threads: number;
  files: number;
  contextDocs: number;
  blueprints: number;
  previews: number;
  lastProject: boolean;
}

/** Deleting a project cannot be undone: list what goes, then ask for the project name to confirm. */
export function DeleteProjectModal({
  projectId,
  projectName,
  onClose,
  onDelete,
}: {
  projectId: string;
  projectName: string;
  onClose: () => void;
  onDelete: () => Promise<void>;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Preview>(`/api/projects/${projectId}/delete`)
      .then(setPreview)
      .catch((e: Error) => setError(e.message));
  }, [projectId]);

  const ok = typed.trim() === projectName.trim();
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => !busy && onClose()}>
      <div onClick={(e) => e.stopPropagation()} className="w-full max-w-[460px] rounded-[14px] bg-elevated border border-strong p-6 space-y-4">
        <div className="flex items-start justify-between">
          <h2 className="text-[16px] font-medium text-primary">Delete project</h2>
          <button onClick={onClose} className="text-muted hover:text-primary cursor-pointer" aria-label="Close">
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>
        {!preview && !error && <p className="text-[13px] text-secondary">Checking what belongs to this project</p>}
        {preview && (
          <>
            <p className="text-[13px] text-secondary leading-relaxed">
              This permanently deletes {projectName} for everyone, with its local git repo, worktrees and stored files. Running agents and Previews for it stop. A GitHub repo it is connected to stays on GitHub.
            </p>
            <ul className="text-[13px] text-primary space-y-1 tabular-nums">
              <li>{plural(preview.boards, 'canvas', 'canvases')}</li>
              <li>{plural(preview.tasks, 'task')}</li>
              <li>{plural(preview.threads, 'agent chat')}</li>
              <li>{plural(preview.files, 'file')}</li>
              <li>
                {plural(preview.contextDocs, 'Context document')}, {plural(preview.blueprints, 'Blueprint')}
              </li>
              {preview.previews > 0 && <li>{plural(preview.previews, 'running Preview')}</li>}
            </ul>
            {preview.lastProject && <p className="text-[12.5px] text-secondary">This is your only project. The workspace will be empty afterwards.</p>}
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
                await onDelete();
                onClose();
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
            className="h-9 px-4 rounded-[8px] btn-primary text-[13px] font-medium cursor-pointer disabled:opacity-40"
          >
            Delete project
          </button>
        </div>
      </div>
    </div>
  );
}

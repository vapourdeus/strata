import { useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { Section } from './ShareModal';

interface Props {
  isOwner: boolean;
}

export function BackupPanel({ isOwner }: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [downloading, setDownloading] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!isOwner) {
    return (
      <div className="p-3.5 rounded-[10px] bg-surface border border-hairline text-[12.5px] text-secondary leading-relaxed">
        Only the workspace owner can download or restore backups.
      </div>
    );
  }

  const handleDownload = async () => {
    setDownloading(true);
    setError(null);
    setStatus(null);
    try {
      const res = await fetch('/api/backup', { credentials: 'include' });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error || 'Could not create backup');
      }
      const blob = await res.blob();
      const disp = res.headers.get('content-disposition') ?? '';
      const match = disp.match(/filename="([^"]+)"/);
      const filename = match?.[1] || `strata-backup-${new Date().toISOString().slice(0, 10)}.tar.gz`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setStatus(`Downloaded ${filename}.`);
    } catch (e) {
      setError((e as Error).message || 'Could not create backup');
    } finally {
      setDownloading(false);
    }
  };

  const handleRestoreFile = async (file: File) => {
    setRestoring(true);
    setError(null);
    setStatus(null);
    try {
      const form = new FormData();
      form.append('file', file, file.name);
      const res = await fetch('/api/backup/restore', {
        method: 'POST',
        credentials: 'include',
        body: form,
      });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; manifest?: { createdAt?: string; files?: unknown[] } } | null;
      if (!res.ok || !body?.ok) {
        throw new Error(body?.error || 'Could not stage restore');
      }
      const count = body.manifest?.files?.length ?? 0;
      setStatus(`Staged backup (${count} files). Restart Strata to finish restoring.`);
    } catch (e) {
      setError((e as Error).message || 'Could not stage restore');
    } finally {
      setRestoring(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <div className="space-y-6">
      {error && <p className="text-[12.5px] text-primary border-l-2 border-strong pl-2.5">{error}</p>}
      {status && <p className="text-[12.5px] text-secondary border-l-2 border-hairline pl-2.5">{status}</p>}

      <Section
        title="Download workspace backup"
        hint="Packages a consistent SQLite snapshot, uploaded files, floorplans, and the local encryption key when STRATA_SECRET_KEY is not set."
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={downloading}
            onClick={() => void handleDownload()}
            className="h-8 px-3 rounded-[8px] btn-primary text-[12px] font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{downloading ? 'Creating backup...' : 'Download backup (.tar.gz)'}</span>
          </button>
        </div>
      </Section>

      <Section
        title="Restore from backup"
        hint="Validates the archive and stages it to replace the database and files on the next server restart."
      >
        <div className="flex items-center gap-2">
          <input
            ref={fileRef}
            type="file"
            accept=".tar.gz,.tgz,application/gzip"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleRestoreFile(file);
            }}
          />
          <button
            type="button"
            disabled={restoring}
            onClick={() => fileRef.current?.click()}
            className="h-8 px-3 rounded-[8px] border border-hairline text-[12px] text-secondary hover:text-primary flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
          >
            <Upload className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{restoring ? 'Validating archive...' : 'Choose backup file'}</span>
          </button>
        </div>
      </Section>

      <Section
        title="Encryption key"
        hint="Secrets stored in SQLite are encrypted with STRATA_SECRET_KEY if set, or with data/.secret.key. Keep a copy of whichever key your server uses."
      >
        <div className="p-3 rounded-[10px] bg-surface border border-hairline font-mono text-[11.5px] text-secondary space-y-1">
          <div>npm run backup -- strata-backup.tar.gz</div>
          <div>npm run restore -- strata-backup.tar.gz</div>
        </div>
      </Section>
    </div>
  );
}

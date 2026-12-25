import { useState } from 'react';
import { KeyRound, X } from 'lucide-react';

interface Props {
  onOpenSettings: () => void;
}

export function SecretsBanner({ onOpenSettings }: Props) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;

  return (
    <div
      role="status"
      className="px-4 py-2 border-b border-hairline bg-surface flex items-center justify-between gap-3 text-[12px]"
    >
      <div className="flex items-center gap-2 min-w-0 text-secondary">
        <KeyRound className="w-3.5 h-3.5 text-muted shrink-0" strokeWidth={1.5} />
        <span className="truncate">
          Some saved API keys or sign-in tokens cannot be decrypted with the current encryption key. Restore your original key or re-enter them in Settings.
        </span>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onOpenSettings}
          className="h-6 px-2.5 rounded-[6px] border border-hairline text-[11.5px] text-primary hover:border-strong cursor-pointer"
        >
          Open settings
        </button>
        <button
          type="button"
          aria-label="Dismiss encryption key notice"
          onClick={() => setDismissed(true)}
          className="text-muted hover:text-primary cursor-pointer"
        >
          <X className="w-3.5 h-3.5" strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
}

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, CornerDownLeft } from 'lucide-react';
import { BlueprintDoc, ContextDoc, DriveFileItem, ModuleId, TaskItem } from '../types/strata';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  tasks: TaskItem[];
  files?: DriveFileItem[];
  contextDocs: ContextDoc[];
  blueprints: BlueprintDoc[];
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onStartOnboarding: () => void;
  onOpenInbox?: () => void;
  onOpenSettings?: () => void;
  onNavigate: (mod: ModuleId, itemId?: string) => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  tasks,
  files = [],
  contextDocs,
  blueprints,
  theme,
  onToggleTheme,
  onStartOnboarding,
  onOpenInbox,
  onOpenSettings,
  onNavigate,
}) => {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const items = useMemo(() => {
    const all = [
      {
        id: 'mod-canvas',
        group: 'Modules',
        title: 'Open Canvas',
        onSelect: () => onNavigate('canvas'),
      },
      {
        id: 'mod-agents',
        group: 'Modules',
        title: 'Open Agents',
        onSelect: () => onNavigate('agents'),
      },
      {
        id: 'mod-humans',
        group: 'Modules',
        title: 'Open Humans dev chat',
        onSelect: () => onNavigate('humans'),
      },
      {
        id: 'mod-context',
        group: 'Modules',
        title: 'Open Context',
        onSelect: () => onNavigate('context'),
      },
      {
        id: 'mod-blueprints',
        group: 'Modules',
        title: 'Open Blueprints',
        onSelect: () => onNavigate('blueprints'),
      },
      {
        id: 'mod-tasks',
        group: 'Modules',
        title: 'Open Tasks',
        onSelect: () => onNavigate('tasks'),
      },
      {
        id: 'mod-files',
        group: 'Modules',
        title: 'Open Files',
        onSelect: () => onNavigate('files'),
      },
      {
        id: 'mod-feedback',
        group: 'Modules',
        title: 'Open Feedback',
        onSelect: () => onNavigate('feedback'),
      },
      {
        id: 'act-onb',
        group: 'Workspace',
        title: 'Start new project onboarding canvas',
        onSelect: onStartOnboarding,
      },
      ...(onOpenInbox
        ? [{ id: 'act-inbox', group: 'Workspace', title: 'Open Inbox', onSelect: onOpenInbox }]
        : []),
      ...(onOpenSettings
        ? [{ id: 'act-settings', group: 'Workspace', title: 'Open Settings', onSelect: onOpenSettings }]
        : []),
      ...tasks.map((t) => ({
        id: t.id,
        group: 'Tasks',
        title: `${t.id}  ${t.title}`,
        onSelect: () => onNavigate('tasks', t.id),
      })),
      ...files
        .filter((f) => f.kind !== 'folder')
        .map((f) => ({
          id: `file-${f.id}`,
          group: 'Files',
          title: f.name,
          onSelect: () => onNavigate('files', f.id),
        })),
      ...contextDocs.map((doc) => ({
        id: doc.id,
        group: 'Context',
        title: `${doc.id}  ${doc.title}`,
        onSelect: () => onNavigate('context', doc.id),
      })),
      ...blueprints.map((bp) => ({
        id: bp.id,
        group: 'Blueprints',
        title: `${bp.id}  ${bp.title}`,
        onSelect: () => onNavigate('blueprints', bp.id),
      })),
      {
        id: 'act-theme',
        group: 'Appearance',
        title: theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode',
        onSelect: onToggleTheme,
      },
    ];

    if (!query.trim()) return all.slice(0, 12);
    const q = query.toLowerCase();
    return all.filter((i) => i.title.toLowerCase().includes(q) || i.group.toLowerCase().includes(q));
  }, [query, tasks, files, contextDocs, blueprints, theme, onNavigate, onToggleTheme, onStartOnboarding, onOpenInbox, onOpenSettings]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    itemRefs.current[activeIdx]?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx, open]);

  if (!open) return null;

  const activate = (idx: number) => {
    const item = items[idx];
    if (!item) return;
    item.onSelect();
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown' && items.length > 0) {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % items.length);
    } else if (e.key === 'ArrowUp' && items.length > 0) {
      e.preventDefault();
      setActiveIdx((i) => (i - 1 + items.length) % items.length);
    } else if (e.key === 'Enter' && items.length > 0) {
      e.preventDefault();
      activate(activeIdx % items.length);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Search workspace"
      className="fixed inset-0 z-50 bg-black/55 flex items-start justify-center pt-[15vh] px-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[540px] bg-elevated border border-strong rounded-[12px] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-12 px-4 border-b border-hairline flex items-center gap-3">
          <Search className="w-4 h-4 text-muted" strokeWidth={1.5} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Search tasks, files, context, blueprints..."
            aria-label="Search tasks, files, context, blueprints, and commands"
            className="flex-1 bg-transparent text-[13px] text-primary placeholder:text-muted outline-none"
          />
          <kbd className="text-[11px] font-mono px-1.5 py-0.5 rounded-[4px] bg-subtle text-muted">Esc</kbd>
        </div>

        <div className="max-h-[340px] overflow-y-auto p-1.5" role="listbox">
          {items.length === 0 ? (
            <div className="py-8 text-center text-[13px] text-muted">No matches</div>
          ) : (
            items.map((item, idx) => {
              const selected = idx === activeIdx % items.length;
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => activate(idx)}
                  className={`w-full h-9 px-3 rounded-[8px] flex items-center justify-between text-left cursor-pointer group ${
                    selected ? 'bg-selected text-primary' : 'hover-surface'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="text-[12px] text-muted w-24 shrink-0">{item.group}</span>
                    <span className="text-[13px] text-primary truncate">{item.title}</span>
                  </div>
                  <CornerDownLeft className={`w-3.5 h-3.5 text-muted shrink-0 ${selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`} strokeWidth={1.5} />
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};

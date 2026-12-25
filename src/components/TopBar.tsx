import React from 'react';
import { Search, MessageSquare, Plus, Download, Menu } from 'lucide-react';
import { ModuleId, Project } from '../types/strata';

interface TopBarProps {
  project: Project;
  activeModule: ModuleId;
  agentDrawerOpen: boolean;
  onToggleAgentDrawer: () => void;
  onOpenCommand: () => void;
  onStartOnboardingDemo: () => void;
  onOpenImportProject: () => void;
  onSwitchToOngoing: () => void;
  /** Rename the active project inline (Enter or blur saves, Escape cancels). */
  onRenameProject?: (name: string) => void;
  /** Opens the sidebar on narrow screens. */
  onOpenNav?: () => void;
  /** Quiet indicator shown for viewer and guest roles. */
  readOnly?: boolean;
}

const TITLES: Record<ModuleId, string> = {
  canvas: 'Canvas',
  agents: 'Agents',
  humans: 'Humans',
  context: 'Context',
  blueprints: 'Blueprints',
  tasks: 'Tasks',
  files: 'Files',
  feedback: 'Feedback',
};

export const TopBar: React.FC<TopBarProps> = ({
  project,
  activeModule,
  agentDrawerOpen,
  onToggleAgentDrawer,
  onOpenCommand,
  onStartOnboardingDemo,
  onOpenImportProject,
  onRenameProject,
  onOpenNav,
  readOnly,
}) => {
  const saveRename = (el: HTMLInputElement) => {
    const name = el.value.trim().slice(0, 80);
    if (name && name !== project.name && onRenameProject) onRenameProject(name);
    else el.value = project.name;
  };

  return (
    <header className="h-12 shrink-0 border-b border-hairline bg-canvas px-6 max-md:px-3 flex items-center justify-between gap-3">
      <div className="flex items-center gap-2 text-[13px] min-w-0">
        {onOpenNav && (
          <button
            type="button"
            onClick={onOpenNav}
            className="md:hidden -ml-1 w-8 h-8 rounded-[6px] hover-surface flex items-center justify-center text-secondary cursor-pointer shrink-0"
            aria-label="Open menu"
          >
            <Menu className="w-4 h-4" strokeWidth={1.5} />
          </button>
        )}
        {onRenameProject ? (
          <input
            key={project.id + project.name}
            defaultValue={project.name}
            aria-label="Rename project"
            title="Click to rename project"
            maxLength={80}
            onBlur={(e) => saveRename(e.currentTarget)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') {
                e.currentTarget.value = project.name;
                e.currentTarget.blur();
              }
            }}
            className="min-w-0 w-[16ch] max-md:w-[11ch] truncate bg-transparent text-muted hover:text-primary focus:text-primary rounded-[4px] px-1 -mx-1 outline-none focus:bg-subtle"
          />
        ) : (
          <span className="text-muted truncate max-md:hidden">{project.name}</span>
        )}
        <span className="text-muted">/</span>
        <span className="font-medium text-primary truncate">{TITLES[activeModule]}</span>
        {readOnly && (
          <span className="h-5 px-2 rounded-[5px] bg-subtle border border-hairline text-[11px] text-muted inline-flex items-center shrink-0">
            View only
          </span>
        )}
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          aria-label="Import project"
          title="Import project"
          onClick={onOpenImportProject}
          className="h-8 px-3 max-md:px-2 rounded-[8px] bg-surface border border-hairline hover:border-strong flex items-center gap-1.5 text-[12px] text-secondary hover:text-primary transition-colors cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" strokeWidth={1.5} />
          <span className="max-md:hidden">Import project</span>
        </button>

        <button
          type="button"
          aria-label="New project"
          title="New project"
          onClick={onStartOnboardingDemo}
          className="h-8 px-3 max-md:px-2 rounded-[8px] bg-surface border border-hairline hover:border-strong flex items-center gap-1.5 text-[12px] text-secondary hover:text-primary transition-colors cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
          <span className="max-md:hidden">New project</span>
        </button>

        <button
          type="button"
          aria-label="Search workspace"
          title="Search (Ctrl+K)"
          onClick={onOpenCommand}
          className="h-8 px-2.5 max-md:px-2 rounded-[8px] bg-surface border border-hairline hover:border-strong flex items-center gap-2 text-[12px] text-muted hover:text-primary transition-colors cursor-pointer"
        >
          <Search className="w-3.5 h-3.5" strokeWidth={1.5} />
          <span className="max-md:hidden">Search</span>
          <kbd className="max-md:hidden text-[11px] font-mono px-1.5 py-0.5 rounded-[4px] bg-subtle text-muted leading-none">
            ⌘K
          </kbd>
        </button>

        {activeModule !== 'agents' && activeModule !== 'humans' && activeModule !== 'canvas' && (
          <button
            type="button"
            aria-label="Ask project agent"
            title="Ask agent"
            onClick={onToggleAgentDrawer}
            className={`h-8 px-3 max-md:px-2 rounded-[8px] border flex items-center gap-1.5 text-[12px] font-medium transition-colors cursor-pointer ${
              agentDrawerOpen
                ? 'bg-selected border-strong text-primary'
                : 'bg-surface border-hairline hover:border-strong text-secondary hover:text-primary'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span className="max-md:hidden">Ask agent</span>
          </button>
        )}
      </div>
    </header>
  );
};

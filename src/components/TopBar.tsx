import React from 'react';
import { Search, MessageSquare, Plus, Download } from 'lucide-react';
import { ModuleId, Project } from '../types/strata';

interface TopBarProps {
  project: Project;
  activeModule: ModuleId;
  agentDrawerOpen: boolean;
  onToggleAgentDrawer: () => void;
  onOpenCommand: () => void;
  onStartOnboardingDemo: () => void;
  onOpenImportProject: () => void;
}

const TITLES: Record<ModuleId, string> = {
  canvas: 'Canvas',
  agents: 'Agents',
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
}) => {
  return (
    <header className="h-12 shrink-0 border-b border-hairline bg-canvas px-6 flex items-center justify-between gap-4">
      <div className="flex items-center gap-2 text-[13px]">
        <span className="text-muted">{project.name}</span>
        <span className="text-muted">/</span>
        <span className="font-medium text-primary">{TITLES[activeModule]}</span>
      </div>

      <div className="flex items-center gap-2">
        <button
          onClick={onOpenImportProject}
          className="h-8 px-3 rounded-[8px] bg-surface border border-hairline hover:border-strong flex items-center gap-1.5 text-[12px] text-secondary hover:text-primary transition-colors cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" strokeWidth={1.5} />
          <span>Import project</span>
        </button>

        <button
          onClick={onStartOnboardingDemo}
          className="h-8 px-3 rounded-[8px] bg-surface border border-hairline hover:border-strong flex items-center gap-1.5 text-[12px] text-secondary hover:text-primary transition-colors cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
          <span>New project</span>
        </button>

        <button
          onClick={onOpenCommand}
          className="h-8 px-2.5 rounded-[8px] bg-surface border border-hairline hover:border-strong flex items-center gap-2 text-[12px] text-muted hover:text-primary transition-colors cursor-pointer"
        >
          <Search className="w-3.5 h-3.5" strokeWidth={1.5} />
          <span>Search</span>
          <kbd className="text-[11px] font-mono px-1.5 py-0.5 rounded-[4px] bg-subtle text-muted leading-none">
            ⌘K
          </kbd>
        </button>

        {activeModule !== 'agents' && activeModule !== 'canvas' && (
          <button
            onClick={onToggleAgentDrawer}
            className={`h-8 px-3 rounded-[8px] border flex items-center gap-1.5 text-[12px] font-medium transition-colors cursor-pointer ${
              agentDrawerOpen
                ? 'bg-selected border-strong text-primary'
                : 'bg-surface border-hairline hover:border-strong text-secondary hover:text-primary'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>Ask agent</span>
          </button>
        )}
      </div>
    </header>
  );
};

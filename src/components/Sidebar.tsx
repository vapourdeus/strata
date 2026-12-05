import React, { useState } from 'react';
import { GUIDE_TOGGLE } from './guide/Guide';
import {
  Workflow,
  MessageSquare,
  FileText,
  Layers,
  Kanban,
  Folder,
  Inbox,
  ChevronDown,
  Sun,
  Moon,
  Check,
  Plus,
  Download,
  Plug,
  Compass,
  Users,
  LogOut,
} from 'lucide-react';
import { Member, MemberId, ModuleId, Project, ProjectId } from '../types/strata';

interface SidebarProps {
  projects: Project[];
  activeProject: Project;
  onSelectProject: (id: ProjectId) => void;
  onStartOnboardingDemo: () => void;
  onOpenSetupGuide: () => void;
  onOpenImportProject: () => void;
  onOpenConnectors: () => void;
  activeModule: ModuleId;
  onSelectModule: (id: ModuleId) => void;
  counts: {
    canvasNodes: number;
    threadsWaiting: number;
    pendingSuggestions: number;
    openTasks: number;
    filesCount: number;
    unprocessedFeedback: number;
    connectedCount: number;
  };
  members: Record<string, Member>;
  currentUser: Member;
  /** Sample-member switcher, only in Just me mode where nobody signs in. */
  onSwitchUser?: (id: MemberId) => void;
  onOpenShare: () => void;
  accessMode: 'local' | 'team' | 'public';
  onSignOut?: () => void;
  /** Narrow screens: the sidebar is a drawer. */
  mobileOpen: boolean;
  onCloseMobile: () => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  projects,
  activeProject,
  onSelectProject,
  onStartOnboardingDemo,
  onOpenSetupGuide,
  onOpenImportProject,
  onOpenConnectors,
  activeModule,
  onSelectModule,
  counts,
  members,
  currentUser,
  onSwitchUser,
  onOpenShare,
  accessMode,
  onSignOut,
  mobileOpen,
  onCloseMobile,
  theme,
  onToggleTheme,
}) => {
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);

  const navItems: {
    id: ModuleId;
    label: string;
    icon: React.ReactNode;
    count?: number;
    hasDot?: boolean;
  }[] = [
    {
      id: 'canvas',
      label: 'Canvas',
      icon: <Workflow className="w-4 h-4" strokeWidth={1.5} />,
      count: counts.canvasNodes,
    },
    {
      id: 'agents',
      label: 'Agents',
      icon: <MessageSquare className="w-4 h-4" strokeWidth={1.5} />,
      count: counts.threadsWaiting > 0 ? counts.threadsWaiting : undefined,
      hasDot: counts.threadsWaiting > 0,
    },
    {
      id: 'context',
      label: 'Context',
      icon: <FileText className="w-4 h-4" strokeWidth={1.5} />,
      count: counts.pendingSuggestions > 0 ? counts.pendingSuggestions : undefined,
    },
    {
      id: 'blueprints',
      label: 'Blueprints',
      icon: <Layers className="w-4 h-4" strokeWidth={1.5} />,
    },
    {
      id: 'tasks',
      label: 'Tasks',
      icon: <Kanban className="w-4 h-4" strokeWidth={1.5} />,
      count: counts.openTasks,
    },
    {
      id: 'files',
      label: 'Files',
      icon: <Folder className="w-4 h-4" strokeWidth={1.5} />,
      count: counts.filesCount,
    },
    {
      id: 'feedback',
      label: 'Feedback',
      icon: <Inbox className="w-4 h-4" strokeWidth={1.5} />,
      count: counts.unprocessedFeedback > 0 ? counts.unprocessedFeedback : undefined,
    },
  ];

  return (
    <>
    {mobileOpen && <div className="fixed inset-0 z-40 bg-black/50 lg:hidden" onClick={onCloseMobile} aria-hidden="true" />}
    <aside
      className={`w-[240px] shrink-0 bg-sidebar border-r border-hairline flex flex-col select-none h-full fixed inset-y-0 left-0 z-50 transition-transform lg:static lg:translate-x-0 ${
        mobileOpen ? 'translate-x-0' : '-translate-x-full'
      }`}
    >
      {/* Brand row */}
      <div className="p-4 pb-3 relative">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-6 h-6 rounded-[6px] bg-accent flex items-center justify-center">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                <path d="M2 4.5L8 2L14 4.5L8 7L2 4.5Z" fill="white" />
                <path
                  d="M2 8L8 10.5L14 8"
                  stroke="white"
                  strokeOpacity="0.8"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d="M2 11.2L8 13.7L14 11.2"
                  stroke="white"
                  strokeOpacity="0.55"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <span className="text-[14px] font-semibold text-primary">Strata</span>
          </div>

          <button
            onClick={onToggleTheme}
            title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className="w-7 h-7 rounded-[6px] flex items-center justify-center text-muted hover:text-primary hover-surface transition-colors cursor-pointer"
          >
            {theme === 'dark' ? (
              <Sun className="w-4 h-4" strokeWidth={1.5} />
            ) : (
              <Moon className="w-4 h-4" strokeWidth={1.5} />
            )}
          </button>
        </div>

        {/* Project selector */}
        <button
          onClick={() => setProjectMenuOpen((v) => !v)}
          className="w-full h-9 px-2.5 rounded-[8px] bg-surface border border-hairline hover:border-strong flex items-center justify-between transition-colors cursor-pointer"
        >
          <span className="text-[13px] font-medium text-primary truncate">{activeProject.name}</span>
          <ChevronDown className="w-4 h-4 text-muted shrink-0" strokeWidth={1.5} />
        </button>

        {projectMenuOpen && (
          <div className="absolute left-4 right-4 top-[92px] z-30 bg-elevated border border-strong rounded-[10px] p-1 space-y-0.5">
            {projects.map((p) => (
              <button
                key={p.id}
                onClick={() => {
                  onSelectProject(p.id);
                  setProjectMenuOpen(false);
                  onCloseMobile();
                }}
                className="w-full h-8 px-2.5 rounded-[6px] hover-surface flex items-center justify-between text-left cursor-pointer"
              >
                <span className="text-[13px] text-primary truncate">{p.name}</span>
                {p.id === activeProject.id && <Check className="w-4 h-4 text-secondary shrink-0" strokeWidth={1.5} />}
              </button>
            ))}
            <div className="border-t border-hairline my-1" />
            <button
              onClick={() => {
                onStartOnboardingDemo();
                setProjectMenuOpen(false);
              }}
              className="w-full h-8 px-2.5 rounded-[6px] hover-surface flex items-center gap-2 text-left text-[13px] text-secondary hover:text-primary cursor-pointer"
            >
              <Plus className="w-4 h-4" strokeWidth={1.5} />
              <span>New project</span>
            </button>
            <button
              onClick={() => {
                onOpenImportProject();
                setProjectMenuOpen(false);
              }}
              className="w-full h-8 px-2.5 rounded-[6px] hover-surface flex items-center gap-2 text-left text-[13px] text-secondary hover:text-primary cursor-pointer"
            >
              <Download className="w-4 h-4" strokeWidth={1.5} />
              <span>Import existing project</span>
            </button>
          </div>
        )}
      </div>

      {/* Primary navigation */}
      <nav className="px-3 pt-2 flex-1 space-y-0.5">
        <div className="px-2.5 pb-2 text-[12px] text-muted">Workspace</div>
        {navItems.map((item) => {
          const active = activeModule === item.id;
          return (
            <button
              key={item.id}
              data-guide={`nav-${item.id}`}
              onClick={() => {
                onSelectModule(item.id);
                onCloseMobile();
              }}
              className={`w-full h-[34px] px-2.5 rounded-[8px] flex items-center justify-between text-[13px] transition-colors cursor-pointer ${
                active ? 'bg-selected text-primary font-medium' : 'text-secondary hover:text-primary hover-surface'
              }`}
            >
              <div className="flex items-center gap-2.5">
                <span className={active ? 'text-primary' : 'text-muted'}>{item.icon}</span>
                <span>{item.label}</span>
              </div>
              <div className="flex items-center gap-1.5">
                {item.hasDot && <span className="w-1.5 h-1.5 rounded-full bg-accent" />}
                {item.count !== undefined && (
                  <span className="text-[12px] font-mono tabular-nums text-muted">{item.count}</span>
                )}
              </div>
            </button>
          );
        })}
      </nav>

      {/* Bottom Setup Guide + Connectors + Member Switcher */}
      <div className="p-3 border-t border-hairline space-y-1 relative">
        <div className="flex items-center gap-1">
          <button
            onClick={onOpenSetupGuide}
            className="flex-1 h-8 px-2.5 rounded-[8px] hover-surface flex items-center justify-between text-[12.5px] text-secondary hover:text-primary transition-colors cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <Compass className="w-4 h-4 text-muted" strokeWidth={1.5} />
              <span>AI accounts and setup</span>
            </span>
          </button>
          <button
            data-guide="help"
            onClick={() => window.dispatchEvent(new Event(GUIDE_TOGGLE))}
            title="Guided walkthroughs"
            aria-label="Guided walkthroughs"
            className="w-8 h-8 rounded-full border border-strong bg-surface flex items-center justify-center text-[13px] font-medium text-secondary hover:text-primary cursor-pointer shrink-0"
          >
            ?
          </button>
        </div>

        <button
          data-guide="share"
          onClick={onOpenShare}
          className="w-full h-8 px-2.5 rounded-[8px] hover-surface flex items-center justify-between text-[12.5px] text-secondary hover:text-primary transition-colors cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Users className="w-4 h-4 text-muted" strokeWidth={1.5} />
            <span>Share and invite</span>
          </span>
          <span className="text-[11.5px] text-muted">{accessMode === 'local' ? 'Just me' : accessMode === 'team' ? 'Team' : 'Public'}</span>
        </button>

        <button
          onClick={onOpenConnectors}
          className="w-full h-8 px-2.5 rounded-[8px] hover-surface flex items-center justify-between text-[12.5px] text-secondary hover:text-primary transition-colors cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Plug className="w-4 h-4 text-muted" strokeWidth={1.5} />
            <span>Connectors</span>
          </span>
          <span className="font-mono text-[11.5px] tabular-nums text-muted">{counts.connectedCount}</span>
        </button>

        <button
          onClick={() => setUserMenuOpen((v) => !v)}
          className="w-full h-9 px-2 rounded-[8px] hover-surface flex items-center justify-between transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-6 h-6 rounded-full bg-subtle border border-hairline flex items-center justify-center text-[11px] font-medium text-secondary shrink-0">
              {currentUser.initials}
            </div>
            <div className="text-left min-w-0">
              <div className="text-[13px] text-primary truncate">{currentUser.name}</div>
            </div>
          </div>
          <span className="text-[12px] text-muted">{currentUser.role}</span>
        </button>

        {userMenuOpen && (
          <div className="absolute left-3 right-3 bottom-[52px] z-30 bg-elevated border border-strong rounded-[10px] p-1 space-y-0.5">
            {onSwitchUser && Object.values(members).map((m) => (
              <button
                key={m.id}
                onClick={() => {
                  onSwitchUser?.(m.id);
                  setUserMenuOpen(false);
                  onCloseMobile();
                }}
                className="w-full h-8 px-2.5 rounded-[6px] hover-surface flex items-center justify-between text-left cursor-pointer"
              >
                <span className="text-[13px] text-primary">
                  {m.name} <span className="text-muted">{m.handle}</span>
                </span>
                {m.id === currentUser.id && <Check className="w-4 h-4 text-secondary" strokeWidth={1.5} />}
              </button>
            ))}
            {onSwitchUser && <div className="h-px bg-hairline my-1" />}
            <button
              onClick={() => {
                onOpenShare();
                setUserMenuOpen(false);
                onCloseMobile();
              }}
              className="w-full h-8 px-2.5 rounded-[6px] hover-surface flex items-center gap-2 text-left text-[13px] text-primary cursor-pointer"
            >
              <Users className="w-4 h-4 text-muted" strokeWidth={1.5} />
              <span>Share and invite</span>
            </button>
            {onSignOut && (
              <button
                onClick={() => {
                  setUserMenuOpen(false);
                  onCloseMobile();
                  onSignOut();
                }}
                className="w-full h-8 px-2.5 rounded-[6px] hover-surface flex items-center gap-2 text-left text-[13px] text-primary cursor-pointer"
              >
                <LogOut className="w-4 h-4 text-muted" strokeWidth={1.5} />
                <span>Sign out</span>
              </button>
            )}
          </div>
        )}
      </div>
    </aside>
    </>
  );
};

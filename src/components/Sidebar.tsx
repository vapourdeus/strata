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
  Trash2,
  Sun,
  Moon,
  Check,
  Plus,
  Download,
  Plug,
  Compass,
  Users,
  LogOut,
  RotateCcw,
  Settings,
  Bell,
} from 'lucide-react';
import { Member, MemberId, ModuleId, Project, ProjectId } from '../types/strata';
import type { BoardState } from '../lib/plan';

const STATE_LABEL: Record<BoardState, string> = { draft: 'Draft', finalized: 'Finalized', changed: 'Changed' };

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
    threadsRunning?: number;
    humanChannels?: number;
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
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  /** The active project's canvases and where each stands. */
  canvases: { id: string; name: string; state: BoardState }[];
  activeCanvasId?: string;
  onSelectCanvas: (id: string) => void;
  onNewCanvas: () => void;
  onResetPlan: () => void;
  /** Only passed for the workspace owner. */
  onDeleteProject?: () => void;
  /** Items waiting on you, and how many you have not seen yet. */
  inbox: { open: number; unread: number };
  onOpenInbox: () => void;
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
  inbox,
  onOpenInbox,
  accessMode,
  onSignOut,
  theme,
  onToggleTheme,
  canvases,
  activeCanvasId,
  onSelectCanvas,
  onNewCanvas,
  onResetPlan,
  onDeleteProject,
}) => {
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);

  const navItems: {
    id: ModuleId;
    label: string;
    icon: React.ReactNode;
    count?: number;
    hasDot?: boolean;
    runningCount?: number;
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
      runningCount: counts.threadsRunning ?? 0,
    },
    {
      id: 'humans',
      label: 'Humans',
      icon: <Users className="w-4 h-4" strokeWidth={1.5} />,
      count: counts.humanChannels && counts.humanChannels > 0 ? counts.humanChannels : undefined,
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
    <aside className="w-[240px] shrink-0 bg-sidebar border-r border-hairline flex flex-col select-none h-full">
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
            <span className="text-[14px] font-medium text-primary">Strata</span>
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
            {!activeProject.isOnboarding && (
              <button
                onClick={() => {
                  onResetPlan();
                  setProjectMenuOpen(false);
                }}
                className="w-full h-8 px-2.5 rounded-[6px] hover-surface flex items-center gap-2 text-left text-[13px] text-secondary hover:text-primary cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" strokeWidth={1.5} />
                <span>Reset project plan</span>
              </button>
            )}
            {onDeleteProject && (
              <button
                onClick={() => {
                  onDeleteProject();
                  setProjectMenuOpen(false);
                }}
                className="w-full h-8 px-2.5 rounded-[6px] hover-surface flex items-center gap-2 text-left text-[13px] text-secondary hover:text-primary cursor-pointer"
              >
                <Trash2 className="w-4 h-4" strokeWidth={1.5} />
                <span>Delete project</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Primary navigation */}
      <nav className="px-3 pt-2 flex-1 space-y-0.5">
        <button
          data-guide="inbox"
          onClick={onOpenInbox}
          className="w-full h-[34px] mb-2 px-2.5 rounded-[8px] flex items-center justify-between text-[13px] text-secondary hover:text-primary hover-surface transition-colors cursor-pointer"
        >
          <span className="flex items-center gap-2.5">
            <Bell className="w-4 h-4 text-muted" strokeWidth={1.5} />
            <span>Inbox</span>
          </span>
          <span className="flex items-center gap-1.5">
            {inbox.unread > 0 && <span className="w-1.5 h-1.5 rounded-full bg-accent" />}
            {inbox.open > 0 && <span className="text-[12px] font-mono tabular-nums text-muted">{inbox.open}</span>}
          </span>
        </button>
        <div className="px-2.5 pb-2 text-[12px] text-muted">Workspace</div>
        {navItems.map((item) => {
          const active = activeModule === item.id;
          return (
            <React.Fragment key={item.id}>
            <button
              data-guide={`nav-${item.id}`}
              onClick={() => onSelectModule(item.id)}
              className={`w-full h-[34px] px-2.5 rounded-[8px] flex items-center justify-between text-[13px] transition-colors cursor-pointer ${
                active ? 'bg-selected text-primary font-medium' : 'text-secondary hover:text-primary hover-surface'
              }`}
            >
              <div className="flex items-center gap-2.5">
                <span className={active ? 'text-primary' : 'text-muted'}>{item.icon}</span>
                <span>{item.label}</span>
              </div>
              <div className="flex items-center gap-1.5">
                {!!item.runningCount && item.runningCount > 0 && (
                  <span
                    className="inline-flex items-center gap-1 text-[10.5px] font-medium text-emerald-400"
                    title={`${item.runningCount} agent${item.runningCount === 1 ? '' : 's'} running`}
                  >
                    <span className="relative flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
                    </span>
                    <span className="font-mono tabular-nums">{item.runningCount}</span>
                  </span>
                )}
                {item.hasDot && <span className="w-1.5 h-1.5 rounded-full bg-accent" />}
                {item.count !== undefined && (
                  <span className="text-[12px] font-mono tabular-nums text-muted">{item.count}</span>
                )}
              </div>
            </button>
            {item.id === 'canvas' && (
              <div className="pl-[30px] pb-1 space-y-0.5" data-guide="canvas-list">
                {canvases.map((c) => (
                  <div
                    key={c.id}
                    className={`group h-7 pl-2 pr-1.5 rounded-[6px] flex items-center gap-2 text-[12.5px] ${
                      activeModule === 'canvas' && c.id === activeCanvasId ? 'bg-subtle text-primary' : 'text-secondary hover:text-primary hover-surface'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectCanvas(c.id)}
                      className="flex-1 truncate text-left cursor-pointer"
                    >
                      {c.name}
                    </button>
                    {c.state === 'finalized' ? (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectModule('tasks');
                        }}
                        className="text-[11px] text-muted hover:text-primary underline-offset-2 hover:underline cursor-pointer"
                        title="Open the tasks this canvas made"
                      >
                        Finalized
                      </button>
                    ) : (
                      <span className="text-[11px] text-muted" title={c.state === 'changed' ? 'Changed since it was finalized. Finalize again to update its tasks.' : undefined}>
                        {c.state === 'changed' ? 'Changed, update' : STATE_LABEL[c.state]}
                      </span>
                    )}
                  </div>
                ))}
                <button
                  data-guide="new-canvas"
                  onClick={onNewCanvas}
                  className="w-full h-7 pl-2 rounded-[6px] flex items-center gap-1.5 text-[12.5px] text-muted hover:text-primary hover-surface cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>New canvas</span>
                </button>
              </div>
            )}
            </React.Fragment>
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
              <span>Setup guide</span>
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
            <Settings className="w-4 h-4 text-muted" strokeWidth={1.5} />
            <span>Settings</span>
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
              }}
              className="w-full h-8 px-2.5 rounded-[6px] hover-surface flex items-center gap-2 text-left text-[13px] text-primary cursor-pointer"
            >
              <Settings className="w-4 h-4 text-muted" strokeWidth={1.5} />
              <span>Settings</span>
            </button>
            {onSignOut && (
              <button
                onClick={() => {
                  setUserMenuOpen(false);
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
  );
};

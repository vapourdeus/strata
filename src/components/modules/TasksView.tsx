import { ModelMenu } from '../ModelMenu';
import { MentionInput } from '../MentionInput';
import { DiffDrawer } from '../DiffDrawer';
import { PreviewPanel } from '../PreviewPanel';
import { AiReviewCard } from '../AiReviewCard';
import { api, ApiError, post } from '../../lib/api';
import { formatExactTime, formatRelativeTime } from '../../lib/time';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Kanban,
  Table2,
  GanttChart,
  MessageSquare,
  GitPullRequest,
  GitMerge,
  Check,
  X,
  Plus,
  RefreshCw,
  Calendar,
  CheckSquare,
  Square,
  ChevronDown,
  FileCode,
  ExternalLink,
  Clock,
  Play,
  Trash2,
} from 'lucide-react';
import {
  AgentModelId,
  AgentRunner,
  AgentRunnerStatus,
  AgentSchedule,
  Change,
  Member,
  MemberId,
  ModuleId,
  Project,
  ScheduleCadence,
  TaskItem,
  TaskStatus,
} from '../../types/strata';

interface TasksViewProps {
  project: Project;
  tasks: TaskItem[];
  members: Record<string, Member>;
  runners: Record<string, AgentRunner & Partial<AgentRunnerStatus>>;
  currentUser: Member;
  selectedId?: string;
  onUpdateStatus: (taskId: string, status: TaskStatus) => void;
  onUpdateTaskMeta: (
    taskId: string,
    patch: Partial<
      Pick<TaskItem, 'title' | 'description' | 'assigneeId' | 'dueDate' | 'reviewerId' | 'askBeforeResume' | 'sendTarget' | 'blockedBy' | 'autoRun'>
    >
  ) => void;
  onToggleChecklistItem: (taskId: string, itemId: string) => void;
  onAddChecklistItem: (taskId: string, text: string) => void;
  onAddTaskComment: (taskId: string, body: string, target: SendTarget) => void;
  onRequestChanges: (taskId: string, note: string) => void;
  onApproveTask?: (taskId: string) => Promise<{ ok: boolean; error?: string } | void>;
  onApplyChanges?: (changes: Change[]) => void;
  onHeldRun: (taskId: string, action: 'approve' | 'discard', prompt?: string) => void;
  /** Team mode shows reviewers and sending to the assignee. */
  isTeam: boolean;
  onCreateTask: (title: string, milestone: string, assigneeId: MemberId, dueDate?: string) => void;
  onDispatchInChat: (task: TaskItem, runnerId: AgentModelId) => void;
  onSwitchRunner: (taskId: string, runnerId: AgentModelId) => void;
  onApprovePr: (taskId: string) => void;
  onMergePr: (taskId: string) => void;
  onNavigate: (mod: ModuleId, itemId?: string, from?: { module: ModuleId; itemId?: string; label: string }) => void;
  onSelectTask?: (taskId: string | undefined) => void;
}

type SendTarget = 'agent' | 'assignee' | 'none';
const SEND_LABEL: Record<SendTarget, string> = { agent: 'Send to agent', assignee: 'Send to assignee', none: 'Comment only' };

const COLUMNS: TaskStatus[] = ['Backlog', 'Ready', 'In progress', 'In review', 'Done'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function unresolvedBlockerIds(task: TaskItem, allTasks: TaskItem[]): string[] {
  if (!task.blockedBy?.length) return [];
  const byId = new Map(allTasks.map((t) => [t.id, t]));
  return task.blockedBy.filter((id) => {
    const b = byId.get(id);
    return !!b && b.status !== 'Done';
  });
}

function wouldCreateCycle(allTasks: TaskItem[], taskId: string, nextBlockedBy: string[]): boolean {
  if (nextBlockedBy.includes(taskId)) return true;
  const deps = new Map<string, string[]>();
  for (const t of allTasks) deps.set(t.id, t.blockedBy ?? []);
  deps.set(taskId, nextBlockedBy);
  const visited = new Set<string>();
  const stack = [...nextBlockedBy];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === taskId) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const dep of deps.get(cur) ?? []) {
      if (dep === taskId) return true;
      if (!visited.has(dep)) stack.push(dep);
    }
  }
  return false;
}

function formatCadence(s: AgentSchedule): string {
  const hh = String(s.hourUtc ?? 9).padStart(2, '0');
  if (s.cadence === 'hourly') return 'Hourly';
  if (s.cadence === 'daily') return `Daily at ${hh}:00 UTC`;
  return `Weekly on ${WEEKDAYS[s.dayOfWeek ?? 1] ?? 'Monday'} at ${hh}:00 UTC`;
}

function defaultDueIso(daysFromNow = 7): string {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  return d.toISOString().slice(0, 10);
}

function weekStartLabel(weekIndex: number): string {
  const d = new Date();
  d.setDate(d.getDate() + (weekIndex - 1) * 7);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[d.getMonth()]} ${d.getDate()}`;
}

function safeMember(members: Record<string, Member>, id: string): Member {
  return members[id] ?? { id, name: 'Former member', handle: '', role: 'Member', initials: '?' };
}

function formatDue(iso?: string): string {
  if (!iso) return 'No date';
  const parts = iso.split('-');
  if (parts.length !== 3) return iso;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const m = Number(parts[1]) - 1;
  const d = Number(parts[2]);
  return `${months[m] || parts[1]} ${d}`;
}

export const TasksView: React.FC<TasksViewProps> = ({
  project,
  tasks,
  members,
  runners,
  currentUser,
  selectedId,
  onUpdateStatus,
  onUpdateTaskMeta,
  onToggleChecklistItem,
  onAddChecklistItem,
  onAddTaskComment,
  onRequestChanges,
  onApproveTask,
  onApplyChanges,
  onHeldRun,
  isTeam,
  onCreateTask,
  onDispatchInChat,
  onSwitchRunner,
  onApprovePr,
  onMergePr,
  onNavigate,
  onSelectTask,
}) => {
  const [view, setView] = useState<'board' | 'table' | 'roadmap'>('board');
  const [milestoneFilter, setMilestoneFilter] = useState<string>('all');
  const [assigneeFilter, setAssigneeFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [editingTitle, setEditingTitle] = useState<string | null>(null);
  const [editingDesc, setEditingDesc] = useState<string | null>(null);
  const [openId, setOpenIdState] = useState<string | null>(selectedId || null);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  const setOpenId = (id: string | null) => {
    setOpenIdState(id);
    onSelectTask?.(id ?? undefined);
    if (!id && openerRef.current) {
      const target = openerRef.current;
      openerRef.current = null;
      requestAnimationFrame(() => target.focus());
    }
  };

  const openTask = (id: string, trigger?: HTMLElement | null) => {
    if (trigger) openerRef.current = trigger;
    setOpenId(id);
  };

  const [addingOpen, setAddingOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newMilestone, setNewMilestone] = useState(project.milestones[0] || 'Milestone 1');
  const [newAssignee, setNewAssignee] = useState<MemberId>(currentUser.id);
  const [newDueDate, setNewDueDate] = useState(() => defaultDueIso(7));

  const [chosenRunner, setChosenRunner] = useState<AgentModelId>('codex');
  const [newCheckText, setNewCheckText] = useState('');
  const [newCommentText, setNewCommentText] = useState('');
  const [sendMenu, setSendMenu] = useState(false);
  const [changesNote, setChangesNote] = useState<string | null>(null);
  const [heldEdit, setHeldEdit] = useState<string | null>(null);
  const [diffTaskId, setDiffTaskId] = useState<string | null>(null);
  const [approveBusy, setApproveBusy] = useState(false);
  const [approveError, setApproveError] = useState<string | null>(null);
  const [mainPreviewOpen, setMainPreviewOpen] = useState(false);

  const [schedulesOpen, setSchedulesOpen] = useState(false);
  const [schedules, setSchedules] = useState<AgentSchedule[]>([]);
  const [schedulesLoading, setSchedulesLoading] = useState(false);
  const [schedulesError, setSchedulesError] = useState<string | null>(null);
  const [schedBusyId, setSchedBusyId] = useState<string | null>(null);
  const [schedTitle, setSchedTitle] = useState('');
  const [schedPrompt, setSchedPrompt] = useState('');
  const [schedRunner, setSchedRunner] = useState<AgentModelId>('codex');
  const [schedCadence, setSchedCadence] = useState<ScheduleCadence>('daily');
  const [schedHourUtc, setSchedHourUtc] = useState<number>(9);
  const [schedDayOfWeek, setSchedDayOfWeek] = useState<number>(1);

  const loadSchedules = useCallback(async () => {
    setSchedulesLoading(true);
    setSchedulesError(null);
    try {
      const res = await api<{ schedules: AgentSchedule[] }>(`/api/projects/${encodeURIComponent(project.id)}/schedules`);
      setSchedules(res.schedules);
    } catch (e) {
      setSchedulesError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setSchedulesLoading(false);
    }
  }, [project.id]);

  useEffect(() => {
    if (schedulesOpen) void loadSchedules();
  }, [schedulesOpen, loadSchedules]);

  // Spec §5: refresh GitHub PR state when Tasks opens.
  useEffect(() => {
    if (!project.repoUrl) return;
    post<{ changes?: Change[] }>(`/api/projects/${encodeURIComponent(project.id)}/github/sync`, {})
      .then((res) => {
        if (res.changes?.length) onApplyChanges?.(res.changes);
      })
      .catch(() => undefined);
  }, [project.id, project.repoUrl, onApplyChanges]);

  useEffect(() => {
    setApproveError(null);
    setChangesNote(null);
    setHeldEdit(null);
    setSendMenu(false);
    setNewCheckText('');
    setNewCommentText('');
    setEditingTitle(null);
    setEditingDesc(null);
  }, [openId]);

  useEffect(() => {
    if (!selectedId) {
      setOpenIdState(null);
    } else if (tasks.some((w) => w.id === selectedId)) {
      setOpenIdState(selectedId);
    }
  }, [selectedId, tasks]);

  useEffect(() => {
    if (!openId && !addingOpen && !schedulesOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (diffTaskId) return;
        if (schedulesOpen) setSchedulesOpen(false);
        else if (addingOpen) setAddingOpen(false);
        else if (openId) setOpenId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openId, addingOpen, schedulesOpen, diffTaskId]);

  const filtered = tasks.filter((w) => {
    if (milestoneFilter !== 'all' && w.milestone !== milestoneFilter) return false;
    if (assigneeFilter !== 'all' && w.assigneeId !== assigneeFilter) return false;
    const q = searchQuery.trim().toLowerCase();
    if (q && !w.title.toLowerCase().includes(q) && !w.id.toLowerCase().includes(q) && !(w.description || '').toLowerCase().includes(q)) {
      return false;
    }
    return true;
  });

  const activeTask = tasks.find((w) => w.id === openId) || null;
  const sendTarget: SendTarget = activeTask?.sendTarget ?? 'agent';
  const sendOptions: SendTarget[] = isTeam ? ['agent', 'assignee', 'none'] : ['agent', 'none'];
  const activeRunner = activeTask?.runnerId;
  useEffect(() => {
    if (activeRunner) setChosenRunner(activeRunner);
  }, [openId, activeRunner]);

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    onCreateTask(newTitle.trim(), newMilestone, newAssignee, newDueDate || undefined);
    setNewTitle('');
    setAddingOpen(false);
  };

  const handleAddCheck = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTask || !newCheckText.trim()) return;
    onAddChecklistItem(activeTask.id, newCheckText.trim());
    setNewCheckText('');
  };

  const handleAddComment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTask || !newCommentText.trim()) return;
    onAddTaskComment(activeTask.id, newCommentText.trim(), sendTarget);
    setNewCommentText('');
  };

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Focused responsive toolbar */}
      <div className="min-h-11 px-6 max-md:px-3 py-1.5 border-b border-hairline flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          <div className="flex items-center gap-0.5 bg-subtle p-0.5 rounded-[7px]" role="group" aria-label="Task view mode">
            {[
              { id: 'board', label: 'Board', icon: <Kanban className="w-3.5 h-3.5" strokeWidth={1.5} /> },
              { id: 'table', label: 'Table', icon: <Table2 className="w-3.5 h-3.5" strokeWidth={1.5} /> },
              { id: 'roadmap', label: 'Roadmap', icon: <GanttChart className="w-3.5 h-3.5" strokeWidth={1.5} /> },
            ].map((v) => (
              <button
                key={v.id}
                type="button"
                aria-pressed={view === v.id}
                onClick={() => setView(v.id as typeof view)}
                className={`h-7 px-2.5 max-sm:px-2 rounded-[5px] flex items-center gap-1.5 text-[12px] cursor-pointer transition-colors ${
                  view === v.id ? 'bg-surface text-primary font-medium' : 'text-muted hover:text-primary'
                }`}
              >
                {v.icon}
                <span>{v.label}</span>
              </button>
            ))}
          </div>

          <select
            aria-label="Filter by milestone"
            value={milestoneFilter}
            onChange={(e) => setMilestoneFilter(e.target.value)}
            className="h-8 px-2.5 rounded-[7px] bg-surface border border-hairline text-[12px] text-secondary outline-none cursor-pointer max-w-[180px]"
          >
            <option value="all">All milestones</option>
            {project.milestones.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by assignee"
            value={assigneeFilter}
            onChange={(e) => setAssigneeFilter(e.target.value)}
            className="h-8 px-2.5 rounded-[7px] bg-surface border border-hairline text-[12px] text-secondary outline-none cursor-pointer max-w-[150px]"
          >
            <option value="all">All assignees</option>
            {Object.values(members).map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>

          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter tasks..."
            aria-label="Filter tasks"
            className="h-8 w-[160px] px-2.5 rounded-[7px] bg-surface border border-hairline text-[12px] text-primary placeholder:text-muted outline-none focus:border-strong"
          />
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {project.repoPath && (
            <button
              type="button"
              onClick={() => setMainPreviewOpen((v) => !v)}
              className="h-8 px-3 rounded-[8px] bg-subtle border border-hairline hover:border-strong text-[12px] text-primary cursor-pointer shrink-0"
            >
              Preview main
            </button>
          )}
          <button
            type="button"
            onClick={() => setSchedulesOpen(true)}
            className="h-8 px-3 rounded-[8px] bg-subtle border border-hairline hover:border-strong text-[12px] text-secondary hover:text-primary flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <Clock className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>Schedules</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setNewMilestone(project.milestones[0] || 'Milestone 1');
              setNewAssignee(currentUser.id);
              setNewDueDate(defaultDueIso(7));
              setAddingOpen(true);
            }}
            className="h-8 px-3 rounded-[8px] btn-primary flex items-center gap-1.5 text-[12px] font-medium cursor-pointer shrink-0"
          >
            <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>New task</span>
          </button>
        </div>
      </div>

      {mainPreviewOpen && project.repoPath && (
        <div className="px-6 py-3 border-b border-hairline bg-surface/60">
          <PreviewPanel projectId={project.id} label="Start preview of main" />
        </div>
      )}

      {/* 1. Trello-style Kanban Board (Default) */}
      {view === 'board' && (
        <div className="flex-1 overflow-x-auto p-5">
          <div className="flex gap-3 h-full min-h-[480px]" data-guide="task-board">
            {COLUMNS.map((col) => {
              const cards = filtered.filter((w) => w.status === col);
              return (
                <div
                  key={col}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (draggedId) {
                      onUpdateStatus(draggedId, col);
                      setDraggedId(null);
                    }
                  }}
                  className="flex-1 min-w-[208px] rounded-[12px] bg-surface/55 border border-hairline flex flex-col max-h-full"
                >
                  <div className="h-10 px-3.5 flex items-center justify-between shrink-0">
                    <span className="text-[13px] font-medium text-primary">{col}</span>
                    <span className="text-[12px] font-mono tabular-nums text-muted">{cards.length}</span>
                  </div>

                  <div className="flex-1 overflow-y-auto px-2.5 pb-2.5 space-y-2">
                    {cards.map((task) => {
                      const assignee = safeMember(members, task.assigneeId);
                      const runner = task.runnerId ? runners[task.runnerId] : null;
                      const doneChecks = task.checklist.filter((c) => c.done).length;
                      const blockers = unresolvedBlockerIds(task, tasks);
                      return (
                        <div
                          key={task.id}
                          role="button"
                          tabIndex={0}
                          aria-label={`${task.id}: ${task.title}, ${task.status}, assigned to ${assignee.name}`}
                          draggable
                          onDragStart={() => setDraggedId(task.id)}
                          onDragEnd={() => setDraggedId(null)}
                          onClick={(e) => openTask(task.id, e.currentTarget)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              openTask(task.id, e.currentTarget);
                            }
                          }}
                          className="p-3.5 rounded-[10px] bg-elevated border border-hairline hover:border-strong focus:border-strong focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40 transition-colors cursor-pointer space-y-2.5"
                        >
                          <div className="flex items-center justify-between text-[11.5px] text-muted">
                            <span className="font-mono">{task.id}</span>
                            {task.dueDate && (
                              <span className="flex items-center gap-1 tabular-nums">
                                <Calendar className="w-3 h-3" strokeWidth={1.5} />
                                {formatDue(task.dueDate)}
                              </span>
                            )}
                          </div>

                          <div className="text-[13px] font-medium text-primary leading-snug">{task.title}</div>

                          {blockers.length > 0 && (
                            <div
                              title={`Blocked by ${blockers.join(', ')}`}
                              className="inline-flex items-center gap-1.5 text-[11px] text-muted"
                            >
                              <span className="w-1.5 h-1.5 rounded-full bg-border-strong border border-strong shrink-0" />
                              <span>Blocked</span>
                            </div>
                          )}

                          {task.blockedQuestion && (
                            <div className="text-[11.5px] text-secondary flex items-center gap-1.5">
                              <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" />
                              <span className="truncate">{task.blockedQuestion}</span>
                            </div>
                          )}

                          {/* Quiet checklist progress bar if items exist */}
                          {task.checklist.length > 0 && (
                            <div className="flex items-center gap-2">
                              <div className="flex-1 h-1 rounded-full bg-subtle overflow-hidden">
                                <div
                                  className="h-full bg-accent"
                                  style={{ width: `${(doneChecks / task.checklist.length) * 100}%` }}
                                />
                              </div>
                              <span className="text-[11px] font-mono tabular-nums text-muted">
                                {doneChecks}/{task.checklist.length}
                              </span>
                            </div>
                          )}

                          <div className="flex items-center justify-between pt-1 text-[11.5px] text-muted">
                            <span className="truncate">{runner ? runner.name : 'No agent'}</span>
                            <div className="flex items-center gap-2 shrink-0">
                              {task.comments.length > 0 && (
                                <span className="flex items-center gap-0.5 tabular-nums">
                                  <MessageSquare className="w-3 h-3" strokeWidth={1.5} />
                                  {task.comments.length}
                                </span>
                              )}
                              {task.pr && (
                                <span className="font-mono flex items-center gap-0.5">
                                  {task.pr.merged ? (
                                    <GitMerge className="w-3 h-3" strokeWidth={1.5} />
                                  ) : (
                                    <GitPullRequest className="w-3 h-3" strokeWidth={1.5} />
                                  )}
                                  #{task.pr.number}
                                </span>
                              )}
                              <span
                                title={`Assigned to ${assignee.name}`}
                                className="w-5 h-5 rounded-full bg-subtle border border-hairline flex items-center justify-center text-[10px] text-secondary"
                              >
                                {assignee.initials}
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 2. Table View */}
      {view === 'table' && (
        <div className="flex-1 overflow-auto p-6">
          <div className="max-w-[1120px] mx-auto rounded-[12px] bg-surface border border-hairline overflow-hidden">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-hairline text-[12px] text-muted">
                  <th className="py-2.5 px-4 font-normal">ID</th>
                  <th className="py-2.5 px-4 font-normal">Title</th>
                  <th className="py-2.5 px-4 font-normal">Status</th>
                  <th className="py-2.5 px-4 font-normal">Progress</th>
                  <th className="py-2.5 px-4 font-normal">Due</th>
                  <th className="py-2.5 px-4 font-normal">Assignee</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline text-[13px]">
                {filtered.map((task) => {
                  const done = task.checklist.filter((c) => c.done).length;
                  return (
                    <tr
                      key={task.id}
                      onClick={() => setOpenId(task.id)}
                      className="hover-surface cursor-pointer transition-colors"
                    >
                      <td className="py-3 px-4 font-mono text-[12px] text-muted">{task.id}</td>
                      <td className="py-3 px-4 font-medium text-primary">{task.title}</td>
                      <td className="py-3 px-4 text-secondary">{task.status}</td>
                      <td className="py-3 px-4 font-mono text-[12px] tabular-nums text-muted">
                        {task.checklist.length > 0 ? `${done}/${task.checklist.length}` : '0/0'}
                      </td>
                      <td className="py-3 px-4 text-[12px] text-muted tabular-nums">
                        {formatDue(task.dueDate)}
                      </td>
                      <td className="py-3 px-4 text-secondary">{safeMember(members, task.assigneeId).name}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 3. Roadmap View */}
      {view === 'roadmap' && (
        <div className="flex-1 overflow-auto p-6">
          <div className="max-w-[1120px] mx-auto rounded-[12px] bg-surface border border-hairline overflow-hidden">
            <div className="grid grid-cols-12 border-b border-hairline text-[12px] text-muted">
              <div className="col-span-4 px-4 py-2.5 border-r border-hairline">Task</div>
              {[1, 2, 3, 4, 5, 6, 7, 8].map((w) => (
                <div key={w} className="col-span-1 py-2 text-center border-r border-hairline last:border-r-0">
                  <div className="font-mono text-[11.5px] text-secondary">W{w}</div>
                  <div className="text-[10px] text-muted">{weekStartLabel(w)}</div>
                </div>
              ))}
            </div>
            <div className="divide-y divide-hairline">
              {filtered.map((task) => (
                <div
                  key={task.id}
                  onClick={() => setOpenId(task.id)}
                  className="grid grid-cols-12 items-center hover-surface cursor-pointer"
                >
                  <div className="col-span-4 px-4 py-3 border-r border-hairline min-w-0">
                    <div className="font-mono text-[11px] text-muted">
                      {task.id} {task.dueDate ? `· ${formatDue(task.dueDate)}` : ''}
                    </div>
                    <div className="text-[13px] font-medium text-primary truncate">{task.title}</div>
                  </div>
                  <div className="col-span-8 h-11 flex items-center px-2">
                    {(() => {
                      const start = Math.max(1, Math.min(8, task.startWeek));
                      const dur = Math.max(1, Math.min(9 - start, task.durationWeeks));
                      return (
                        <div
                          style={{
                            marginLeft: `${((start - 1) / 8) * 100}%`,
                            width: `${(dur / 8) * 100}%`,
                          }}
                          className="h-6 rounded-[6px] bg-subtle border border-strong px-2.5 flex items-center text-[11.5px] text-primary truncate"
                        >
                          {task.status}
                        </div>
                      );
                    })()}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* New Task Modal */}
      {addingOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="New task"
          className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
          onClick={() => setAddingOpen(false)}
        >
          <form
            onSubmit={handleCreate}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[440px] rounded-[12px] bg-elevated border border-strong p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-medium text-primary">New task</h2>
              <button type="button" aria-label="Close new task modal" onClick={() => setAddingOpen(false)} className="text-muted hover:text-primary cursor-pointer">
                <X className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>
            <input
              autoFocus
              aria-label="Task title"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Task title"
              className="w-full h-9 px-3 rounded-[8px] bg-canvas border border-hairline text-[13px] text-primary outline-none focus:border-strong"
            />
            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="text-[11.5px] text-muted" htmlFor="new-task-assignee">Assignee</label>
                <select
                  id="new-task-assignee"
                  aria-label="Assignee"
                  value={newAssignee}
                  onChange={(e) => setNewAssignee(e.target.value as MemberId)}
                  className="w-full h-9 px-2.5 rounded-[8px] bg-canvas border border-hairline text-[12.5px] text-primary outline-none"
                >
                  {Object.values(members).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[11.5px] text-muted" htmlFor="new-task-due">Due date</label>
                <input
                  id="new-task-due"
                  aria-label="Due date"
                  type="date"
                  value={newDueDate}
                  onChange={(e) => setNewDueDate(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-[8px] bg-canvas border border-hairline text-[12.5px] text-primary outline-none"
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-[11.5px] text-muted" htmlFor="new-task-milestone">Milestone</label>
              <select
                id="new-task-milestone"
                aria-label="Milestone"
                value={newMilestone}
                onChange={(e) => setNewMilestone(e.target.value)}
                className="w-full h-9 px-3 rounded-[8px] bg-canvas border border-hairline text-[13px] text-primary outline-none"
              >
                {(project.milestones.length ? project.milestones : ['Milestone 1']).map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAddingOpen(false)}
                className="h-8 px-3 rounded-[8px] text-[12px] text-secondary hover:text-primary cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="h-8 px-3.5 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer"
              >
                Create
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Card Detail Modal */}
      {activeTask && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Task ${activeTask.id}: ${activeTask.title}`}
          className="fixed inset-0 z-40 bg-black/55 flex items-center justify-center p-4"
          onClick={() => setOpenId(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[620px] max-h-[88vh] overflow-y-auto rounded-[14px] bg-elevated border border-strong p-6 space-y-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-[12px] text-muted">
                  <span className="font-mono">{activeTask.id}</span>
                  <span>·</span>
                  <span>{activeTask.milestone}</span>
                </div>
                {editingTitle !== null ? (
                  <input
                    autoFocus
                    value={editingTitle}
                    onChange={(e) => setEditingTitle(e.target.value)}
                    onBlur={() => {
                      const next = editingTitle.trim();
                      if (next && next !== activeTask.title) onUpdateTaskMeta(activeTask.id, { title: next });
                      setEditingTitle(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                      if (e.key === 'Escape') {
                        e.stopPropagation();
                        setEditingTitle(null);
                      }
                    }}
                    className="w-full text-[18px] font-medium text-primary leading-snug bg-canvas border border-strong rounded-[6px] px-2 py-0.5 outline-none"
                  />
                ) : (
                  <h2
                    onClick={() => setEditingTitle(activeTask.title)}
                    title="Click to edit title"
                    className="text-[18px] font-medium text-primary leading-snug cursor-text hover:text-secondary transition-colors"
                  >
                    {activeTask.title}
                  </h2>
                )}
              </div>
              <button
                type="button"
                aria-label="Close task"
                onClick={() => setOpenId(null)}
                className="text-muted hover:text-primary cursor-pointer"
              >
                <X className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>

            {/* Metadata Controls: Status, Assignee, Due Date */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 p-3.5 rounded-[10px] bg-surface border border-hairline">
              <div className="space-y-1">
                <label className="text-[11px] text-muted">Status</label>
                <select
                  value={activeTask.status}
                  onChange={(e) => onUpdateStatus(activeTask.id, e.target.value as TaskStatus)}
                  className="w-full h-8 px-2 rounded-[6px] bg-canvas border border-hairline text-[12.5px] text-primary outline-none cursor-pointer"
                >
                  {COLUMNS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] text-muted">Assignee</label>
                <select
                  value={activeTask.assigneeId}
                  onChange={(e) =>
                    onUpdateTaskMeta(activeTask.id, { assigneeId: e.target.value as MemberId })
                  }
                  className="w-full h-8 px-2 rounded-[6px] bg-canvas border border-hairline text-[12.5px] text-primary outline-none cursor-pointer"
                >
                  {Object.values(members).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.handle})
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] text-muted">Due date</label>
                <input
                  type="date"
                  value={activeTask.dueDate || ''}
                  onChange={(e) => onUpdateTaskMeta(activeTask.id, { dueDate: e.target.value })}
                  className="w-full h-8 px-2 rounded-[6px] bg-canvas border border-hairline text-[12px] text-primary outline-none"
                />
              </div>

              {isTeam && (
                <div className="space-y-1">
                  <label className="text-[11px] text-muted">Reviewer</label>
                  <select
                    value={activeTask.reviewerId ?? ''}
                    onChange={(e) => onUpdateTaskMeta(activeTask.id, { reviewerId: e.target.value || undefined })}
                    className="w-full h-8 px-2 rounded-[6px] bg-canvas border border-hairline text-[12.5px] text-primary outline-none cursor-pointer"
                  >
                    <option value="">The owner</option>
                    {Object.values(members).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <label className="sm:col-span-2 flex items-center gap-2 self-end h-8 text-[12px] text-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={activeTask.askBeforeResume === true}
                  onChange={(e) => onUpdateTaskMeta(activeTask.id, { askBeforeResume: e.target.checked ? true : undefined })}
                  className="accent-[var(--accent)]"
                />
                <span>Ask {activeTask.assigneeId === currentUser.id ? 'me' : members[activeTask.assigneeId]?.name ?? 'the assignee'} before the agent resumes on this task</span>
              </label>

              <label className="sm:col-span-3 flex items-center gap-2 h-7 text-[12px] text-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={activeTask.autoRun === true}
                  onChange={(e) => onUpdateTaskMeta(activeTask.id, { autoRun: e.target.checked ? true : undefined })}
                  className="accent-[var(--accent)]"
                />
                <span>Run automatically when unblocked</span>
              </label>

              <div className="sm:col-span-3 space-y-1.5 pt-1 border-t border-hairline">
                <label className="text-[11px] text-muted" htmlFor="task-blocked-by-select">
                  Blocked by
                </label>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {(activeTask.blockedBy ?? []).map((depId) => {
                    const dep = tasks.find((t) => t.id === depId);
                    const done = dep?.status === 'Done';
                    return (
                      <span
                        key={depId}
                        className="inline-flex items-center gap-1.5 h-7 px-2 rounded-[6px] bg-canvas border border-hairline text-[11.5px] text-secondary"
                      >
                        <span className={`font-mono ${done ? 'line-through text-muted' : 'text-primary'}`}>{depId}</span>
                        {dep && <span className="truncate max-w-[140px] text-muted">{dep.title}</span>}
                        <button
                          type="button"
                          aria-label={`Remove blocker ${depId}`}
                          onClick={() => {
                            const next = (activeTask.blockedBy ?? []).filter((id) => id !== depId);
                            onUpdateTaskMeta(activeTask.id, { blockedBy: next.length ? next : undefined });
                          }}
                          className="text-muted hover:text-primary cursor-pointer"
                        >
                          <X className="w-3 h-3" strokeWidth={1.5} />
                        </button>
                      </span>
                    );
                  })}
                  {(() => {
                    const currentDeps = activeTask.blockedBy ?? [];
                    const available = tasks.filter(
                      (t) =>
                        t.id !== activeTask.id &&
                        !currentDeps.includes(t.id) &&
                        !wouldCreateCycle(tasks, activeTask.id, [...currentDeps, t.id])
                    );
                    if (!available.length) {
                      return currentDeps.length === 0 ? (
                        <span className="text-[11.5px] text-muted">No blockers</span>
                      ) : null;
                    }
                    return (
                      <select
                        id="task-blocked-by-select"
                        aria-label="Add blocking task"
                        value=""
                        onChange={(e) => {
                          const depId = e.target.value;
                          if (!depId) return;
                          onUpdateTaskMeta(activeTask.id, { blockedBy: [...currentDeps, depId] });
                        }}
                        className="h-7 px-2 rounded-[6px] bg-canvas border border-hairline text-[11.5px] text-secondary outline-none cursor-pointer max-w-[220px]"
                      >
                        <option value="">Add blocker...</option>
                        {available.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.id}: {t.title}
                          </option>
                        ))}
                      </select>
                    );
                  })()}
                </div>
              </div>
            </div>

            {activeTask.heldRun && (
              <div className="p-3.5 rounded-[10px] bg-surface border border-strong space-y-2.5">
                <div className="space-y-0.5">
                  <div className="text-[13px] font-medium text-primary">Agent run waiting</div>
                  <div className="text-[12px] text-muted">{activeTask.heldRun.reason}</div>
                </div>
                {heldEdit !== null ? (
                  <textarea
                    value={heldEdit}
                    onChange={(e) => setHeldEdit(e.target.value)}
                    rows={4}
                    className="w-full px-2.5 py-2 rounded-[7px] bg-canvas border border-hairline text-[12px] text-primary outline-none focus:border-strong resize-y"
                  />
                ) : (
                  <p className="text-[12px] text-secondary leading-relaxed whitespace-pre-wrap line-clamp-4">{activeTask.heldRun.prompt}</p>
                )}
                {(activeTask.assigneeId === currentUser.id || /owner/i.test(currentUser.role)) && (
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        onHeldRun(activeTask.id, 'approve', heldEdit ?? undefined);
                        setHeldEdit(null);
                      }}
                      className="h-8 px-3 rounded-[7px] btn-primary text-[12px] font-medium cursor-pointer"
                    >
                      {heldEdit !== null ? 'Run' : 'Approve and run'}
                    </button>
                    {heldEdit === null && (
                      <button
                        onClick={() => setHeldEdit(activeTask.heldRun!.prompt)}
                        className="h-8 px-3 rounded-[7px] border border-hairline text-[12px] text-secondary hover:text-primary cursor-pointer"
                      >
                        Edit and run
                      </button>
                    )}
                    <button
                      onClick={() => {
                        onHeldRun(activeTask.id, 'discard');
                        setHeldEdit(null);
                      }}
                      className="h-8 px-3 rounded-[7px] text-[12px] text-muted hover:text-primary cursor-pointer"
                    >
                      Drop
                    </button>
                  </div>
                )}
              </div>
            )}

            {activeTask.status === 'In review' && (
              <div data-guide="task-review" className="p-3.5 rounded-[10px] bg-surface border border-hairline space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="space-y-0.5">
                    <span className="text-[13px] font-medium text-primary">Waiting for review</span>
                    {activeTask.pr?.blockedReason && (
                      <div className="text-[12px] text-secondary">{activeTask.pr.blockedReason}</div>
                    )}
                  </div>
                  {activeTask.pr?.url && (
                    <a
                      href={activeTask.pr.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[12px] text-secondary hover:text-primary inline-flex items-center gap-1"
                    >
                      <span>Open on GitHub</span>
                      <ExternalLink className="w-3 h-3" strokeWidth={1.5} />
                    </a>
                  )}
                </div>

                {changesNote === null && (
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      {activeTask.branch && (
                        <button
                          type="button"
                          onClick={() => setDiffTaskId(activeTask.id)}
                          className="h-8 px-3 rounded-[7px] bg-subtle border border-hairline hover:border-strong text-[12px] text-primary inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <FileCode className="w-3.5 h-3.5" strokeWidth={1.5} />
                          <span>View changes</span>
                        </button>
                      )}
                      {onApproveTask && (
                        <button
                          type="button"
                          disabled={approveBusy}
                          onClick={async () => {
                            setApproveBusy(true);
                            setApproveError(null);
                            try {
                              const res = await onApproveTask(activeTask.id);
                              if (res && !res.ok && res.error) setApproveError(res.error);
                            } finally {
                              setApproveBusy(false);
                            }
                          }}
                          className="h-8 px-3 rounded-[7px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40"
                        >
                          {approveBusy ? 'Merging...' : 'Approve'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setChangesNote('')}
                        className="h-8 px-3 rounded-[7px] border border-hairline text-[12px] text-secondary hover:text-primary cursor-pointer"
                      >
                        Request changes
                      </button>
                    </div>
                    {activeTask.branch && <PreviewPanel projectId={project.id} taskId={activeTask.id} label="Preview" />}
                    <AiReviewCard task={activeTask} onApplyChanges={onApplyChanges} />
                  </div>
                )}
                {approveError && (
                  <div className="text-[12px] text-red-400 border-l-2 border-red-400 pl-2.5">{approveError}</div>
                )}
                {changesNote !== null && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!changesNote.trim()) return;
                      onRequestChanges(activeTask.id, changesNote.trim());
                      setChangesNote(null);
                    }}
                    className="space-y-2"
                  >
                    <textarea
                      autoFocus
                      value={changesNote}
                      onChange={(e) => setChangesNote(e.target.value)}
                      rows={3}
                      placeholder="What should the agent change"
                      className="w-full px-2.5 py-2 rounded-[7px] bg-canvas border border-hairline text-[12px] text-primary placeholder:text-muted outline-none focus:border-strong resize-y"
                    />
                    <div className="flex items-center gap-2">
                      <button type="submit" disabled={!changesNote.trim()} className="h-8 px-3 rounded-[7px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40">
                        Send to agent
                      </button>
                      <button type="button" onClick={() => setChangesNote(null)} className="h-8 px-3 rounded-[7px] text-[12px] text-muted hover:text-primary cursor-pointer">
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {/* Preview & Diff for active branch tasks outside In review */}
            {activeTask.status !== 'In review' && activeTask.status !== 'Done' && activeTask.branch && (
              <div data-guide="task-review" className="p-3.5 rounded-[10px] bg-surface border border-hairline space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-mono text-muted">{activeTask.branch}</span>
                  <button
                    type="button"
                    onClick={() => setDiffTaskId(activeTask.id)}
                    className="h-7 px-2.5 rounded-[6px] border border-hairline hover:border-strong text-[11.5px] text-secondary hover:text-primary inline-flex items-center gap-1 cursor-pointer"
                  >
                    <FileCode className="w-3 h-3" strokeWidth={1.5} />
                    <span>View changes</span>
                  </button>
                </div>
                <PreviewPanel projectId={project.id} taskId={activeTask.id} label="Preview" />
              </div>
            )}

            {/* Agent Dispatch Row */}
            <div className="flex items-center justify-between gap-2 flex-wrap" data-guide="task-dispatch">
              {editingDesc !== null ? (
                <div className="space-y-2">
                  <textarea
                    autoFocus
                    rows={3}
                    value={editingDesc}
                    onChange={(e) => setEditingDesc(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.stopPropagation();
                        setEditingDesc(null);
                      }
                    }}
                    className="w-full px-2.5 py-2 rounded-[7px] bg-canvas border border-strong text-[12.5px] text-primary outline-none resize-y"
                  />
                  <div className="flex justify-end gap-1.5">
                    <button type="button" onClick={() => setEditingDesc(null)} className="h-7 px-2.5 rounded-[6px] text-[12px] text-muted hover:text-primary cursor-pointer">
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateTaskMeta(activeTask.id, { description: editingDesc.trim() });
                        setEditingDesc(null);
                      }}
                      className="h-7 px-2.5 rounded-[6px] btn-primary text-[12px] font-medium cursor-pointer"
                    >
                      Save
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setEditingDesc(activeTask.description || '')}
                  title="Click to edit description"
                  className="text-left text-[12.5px] text-secondary hover:text-primary leading-relaxed cursor-text w-full"
                >
                  {activeTask.description || 'Add a description...'}
                </button>
              )}
              <div className="flex items-center gap-2 shrink-0">
                <ModelMenu value={chosenRunner} onChange={setChosenRunner} runners={runners} showStatus />
                <button
                  type="button"
                  onClick={() => {
                    onDispatchInChat(activeTask, chosenRunner);
                    setOpenId(null);
                  }}
                  className="h-8 px-3 rounded-[6px] btn-primary flex items-center gap-1.5 text-[12px] font-medium cursor-pointer"
                >
                  <MessageSquare className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>
                    {activeTask.runnerId
                      ? 'Open agent thread'
                      : runners[chosenRunner]?.available === false
                        ? 'Simulate run (local)'
                        : 'Spawn agent'}
                  </span>
                </button>
              </div>
            </div>

            {/* Quota Handoff Banner */}
            {activeTask.handoffNote && (
              <div className="p-3.5 rounded-[10px] bg-surface border border-hairline flex items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="text-[13px] font-medium text-primary">
                    {activeTask.handoffNote.switchedTo
                      ? `Handed over to ${runners[activeTask.handoffNote.switchedTo]?.name}`
                      : `${runners[activeTask.handoffNote.fromRunner]?.name ?? 'This model'} hit its usage limit`}
                  </div>
                  <div className="text-[12px] text-muted">{activeTask.handoffNote.summary}</div>
                </div>
                {!activeTask.handoffNote.switchedTo && (() => {
                  const fallback = (['codex', 'claude-opus', 'gemini-pro'] as AgentModelId[]).find(
                    (id) => id !== activeTask.handoffNote!.fromRunner && runners[id]
                  );
                  if (!fallback) return null;
                  return (
                    <button
                      onClick={() => onSwitchRunner(activeTask.id, fallback)}
                      className="h-8 px-3 rounded-[8px] bg-subtle hover-surface border border-strong text-[12px] text-primary flex items-center gap-1.5 shrink-0 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>Switch to {runners[fallback]?.name ?? fallback}</span>
                    </button>
                  );
                })()}
              </div>
            )}

            {/* Pull Request section */}
            {activeTask.pr && (
              <div className="p-4 rounded-[10px] bg-surface border border-hairline space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-[13px] font-medium text-primary">
                    {activeTask.pr.merged ? (
                      <GitMerge className="w-4 h-4 text-secondary" strokeWidth={1.5} />
                    ) : (
                      <GitPullRequest className="w-4 h-4 text-secondary" strokeWidth={1.5} />
                    )}
                    <span>PR #{activeTask.pr.number}</span>
                    <span className="text-muted font-normal">· {activeTask.pr.title}</span>
                  </div>
                  <span className="text-[12px] text-muted">
                    {activeTask.pr.merged ? 'Merged' : activeTask.pr.checksPassing ? 'Checks passing' : 'Running'}
                  </span>
                </div>

                {!activeTask.pr.merged && (
                  <div className="flex items-center justify-between pt-1">
                    <span className="text-[12px] text-muted">
                      Approved by{' '}
                      {activeTask.pr.approvedBy.length > 0
                        ? activeTask.pr.approvedBy.map((id) => safeMember(members, id).name).join(', ')
                        : 'no one yet'}
                    </span>
                    <div className="flex items-center gap-2">
                      {!activeTask.pr.approvedBy.includes(currentUser.id) && (
                        <button
                          onClick={() => onApprovePr(activeTask.id)}
                          className="h-8 px-3 rounded-[6px] bg-subtle hover-surface border border-hairline text-[12px] text-primary cursor-pointer"
                        >
                          Approve
                        </button>
                      )}
                      <button
                        onClick={() => onMergePr(activeTask.id)}
                        className="h-8 px-3 rounded-[6px] btn-primary text-[12px] font-medium cursor-pointer"
                      >
                        Merge pull request
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Interactive Progress Checklist */}
            <div className="space-y-2.5 pt-1 border-t border-hairline">
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-primary font-medium">Checklist</span>
                <span className="font-mono tabular-nums text-muted">
                  {activeTask.checklist.filter((c) => c.done).length}/{activeTask.checklist.length} done
                </span>
              </div>

              {activeTask.checklist.length > 0 && (
                <div className="h-1.5 rounded-full bg-subtle overflow-hidden">
                  <div
                    className="h-full bg-accent transition-[width]"
                    style={{
                      width: `${
                        (activeTask.checklist.filter((c) => c.done).length / activeTask.checklist.length) * 100
                      }%`,
                    }}
                  />
                </div>
              )}

              <div className="space-y-1.5">
                {activeTask.checklist.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onToggleChecklistItem(activeTask.id, item.id)}
                    className="w-full text-left flex items-start gap-2.5 px-2.5 py-1.5 rounded-[7px] hover-surface transition-colors cursor-pointer"
                  >
                    {item.done ? (
                      <CheckSquare className="w-4 h-4 text-accent mt-0.5 shrink-0" strokeWidth={1.5} />
                    ) : (
                      <Square className="w-4 h-4 text-muted mt-0.5 shrink-0" strokeWidth={1.5} />
                    )}
                    <span className={`text-[13px] ${item.done ? 'line-through text-muted' : 'text-primary'}`}>
                      {item.text}
                    </span>
                  </button>
                ))}
              </div>

              <form onSubmit={handleAddCheck} className="flex items-center gap-1.5 pt-1">
                <input
                  value={newCheckText}
                  onChange={(e) => setNewCheckText(e.target.value)}
                  placeholder="Add checklist item"
                  className="flex-1 h-8 px-2.5 rounded-[7px] bg-canvas border border-hairline text-[12px] text-primary placeholder:text-muted outline-none focus:border-strong"
                />
                <button
                  type="submit"
                  disabled={!newCheckText.trim()}
                  className="h-8 px-3 rounded-[7px] bg-surface border border-hairline hover:border-strong text-[12px] text-primary cursor-pointer disabled:opacity-40"
                >
                  Add
                </button>
              </form>
            </div>

            {/* Task Comments */}
            <div className="space-y-2.5 pt-2 border-t border-hairline">
              <div className="text-[12px] font-medium text-primary">
                Comments ({activeTask.comments.length})
              </div>

              {activeTask.comments.length > 0 && (
                <div className="space-y-2">
                  {activeTask.comments.map((c) => {
                    const author = members[c.authorId];
                    return (
                      <div key={c.id} className="p-3 rounded-[8px] bg-surface border border-hairline space-y-1">
                        <div className="flex items-center justify-between text-[12px]">
                          <span className="font-medium text-primary">{author?.name || c.authorId}</span>
                          <span className="text-muted" title={formatExactTime(c.timestamp, c.id)}>
                            {formatRelativeTime(c.timestamp, undefined, c.id)}
                          </span>
                        </div>
                        <p className="text-[12.5px] text-secondary leading-relaxed">{c.body}</p>
                      </div>
                    );
                  })}
                </div>
              )}

              <form onSubmit={handleAddComment} className="flex items-center gap-1.5">
                <MentionInput
                  value={newCommentText}
                  onChange={setNewCommentText}
                  members={members}
                  currentUserId={currentUser.id}
                  includeAi
                  ariaLabel="Add task comment"
                  placeholder={`Comment as ${currentUser.name} (@ to tag teammate or @agent)`}
                  className="w-full h-8 px-2.5 rounded-[7px] bg-canvas border border-hairline text-[12px] text-primary placeholder:text-muted outline-none focus:border-strong"
                />
                <div className="relative flex shrink-0">
                  <button
                    type="submit"
                    disabled={!newCommentText.trim()}
                    className="h-8 pl-3 pr-2.5 rounded-l-[7px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40"
                  >
                    {SEND_LABEL[sendTarget]}
                  </button>
                  <button
                    type="button"
                    aria-label="Choose where to send"
                    onClick={() => setSendMenu((v) => !v)}
                    className="h-8 w-7 rounded-r-[7px] btn-primary border-l border-black/15 flex items-center justify-center cursor-pointer"
                  >
                    <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
                  </button>
                  {sendMenu && (
                    <div className="absolute right-0 bottom-9 z-10 w-[220px] bg-elevated border border-strong rounded-[8px] p-1">
                      {sendOptions.map((o) => (
                        <button
                          key={o}
                          type="button"
                          onClick={() => {
                            onUpdateTaskMeta(activeTask.id, { sendTarget: o });
                            setSendMenu(false);
                          }}
                          className="w-full h-8 px-2.5 rounded-[6px] hover-surface flex items-center justify-between text-left text-[12.5px] text-primary cursor-pointer"
                        >
                          <span>{SEND_LABEL[o]}</span>
                          {o === sendTarget && <Check className="w-3.5 h-3.5 text-accent" strokeWidth={1.5} />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </form>
              <p className="text-[11.5px] text-muted">
                {sendTarget === 'agent'
                  ? 'Goes to the comments and to the agent working on this task.'
                  : sendTarget === 'assignee'
                    ? 'Goes to the comments and to the assignee\'s Inbox.'
                    : 'Stays in the comments. Mention @agent to send it to the agent.'}
              </p>
            </div>

            {/* Context & Blueprint links */}
            {(activeTask.linkedContextId || activeTask.linkedBlueprintId) && (
              <div className="flex items-center gap-2 pt-2 border-t border-hairline text-[12px]">
                <span className="text-muted">Linked:</span>
                {activeTask.linkedContextId && (
                  <button
                    onClick={() => {
                      onNavigate('context', activeTask.linkedContextId, {
                        module: 'tasks',
                        itemId: activeTask.id,
                        label: `Back to ${activeTask.id}`,
                      });
                    }}
                    className="px-2.5 py-1 rounded-[6px] bg-surface border border-hairline hover:border-strong font-mono text-secondary hover:text-primary cursor-pointer"
                  >
                    {activeTask.linkedContextId}
                  </button>
                )}
                {activeTask.linkedBlueprintId && (
                  <button
                    onClick={() => {
                      onNavigate('blueprints', activeTask.linkedBlueprintId, {
                        module: 'tasks',
                        itemId: activeTask.id,
                        label: `Back to ${activeTask.id}`,
                      });
                    }}
                    className="px-2.5 py-1 rounded-[6px] bg-surface border border-hairline hover:border-strong font-mono text-secondary hover:text-primary cursor-pointer"
                  >
                    {activeTask.linkedBlueprintId}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {schedulesOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Scheduled agents"
          className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
          onClick={() => setSchedulesOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[560px] max-h-[86vh] overflow-y-auto rounded-[14px] bg-elevated border border-strong p-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="space-y-0.5">
                <h2 className="text-[15px] font-medium text-primary">Scheduled agents</h2>
                <p className="text-[12px] text-muted">
                  Recurring tasks created automatically in Ready and dispatched by the auto-run queue.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close schedules modal"
                onClick={() => setSchedulesOpen(false)}
                className="text-muted hover:text-primary cursor-pointer"
              >
                <X className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>

            {schedulesError && (
              <p className="text-[12px] text-red-400 border-l-2 border-red-400 pl-2.5">{schedulesError}</p>
            )}

            <div className="space-y-2">
              {schedulesLoading ? (
                <p className="text-[12px] text-muted py-2">Loading schedules...</p>
              ) : schedules.length === 0 ? (
                <p className="text-[12px] text-muted py-2">No schedules yet for this project.</p>
              ) : (
                schedules.map((s) => (
                  <div
                    key={s.id}
                    className="p-3 rounded-[10px] bg-surface border border-hairline flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <span className={`text-[13px] font-medium truncate ${s.enabled ? 'text-primary' : 'text-muted'}`}>
                          {s.title}
                        </span>
                        <span className="text-[11px] font-mono text-muted shrink-0">
                          {runners[s.runnerId]?.name ?? s.runnerId}
                        </span>
                      </div>
                      <div className="text-[11.5px] text-secondary tabular-nums">
                        {formatCadence(s)} · Next {formatExactTime(s.nextRunAt)}
                        {s.lastRunAt ? ` · Last ${formatRelativeTime(s.lastRunAt)}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={schedBusyId === s.id}
                        onClick={async () => {
                          setSchedBusyId(s.id);
                          setSchedulesError(null);
                          try {
                            const res = await api<{ schedule: AgentSchedule }>(
                              `/api/projects/${encodeURIComponent(project.id)}/schedules/${encodeURIComponent(s.id)}`,
                              { method: 'PATCH', json: { enabled: !s.enabled } }
                            );
                            setSchedules((prev) => prev.map((x) => (x.id === s.id ? res.schedule : x)));
                          } catch (e) {
                            setSchedulesError(e instanceof ApiError ? e.message : (e as Error).message);
                          } finally {
                            setSchedBusyId(null);
                          }
                        }}
                        className="h-7 px-2 rounded-[6px] border border-hairline hover:border-strong text-[11.5px] text-secondary hover:text-primary cursor-pointer disabled:opacity-40"
                      >
                        {s.enabled ? 'Pause' : 'Enable'}
                      </button>
                      <button
                        type="button"
                        disabled={schedBusyId === s.id}
                        onClick={async () => {
                          setSchedBusyId(s.id);
                          setSchedulesError(null);
                          try {
                            const res = await post<{ schedule: AgentSchedule; changes?: Change[] }>(
                              `/api/projects/${encodeURIComponent(project.id)}/schedules/${encodeURIComponent(s.id)}/run`,
                              {}
                            );
                            setSchedules((prev) => prev.map((x) => (x.id === s.id ? res.schedule : x)));
                            if (res.changes?.length) onApplyChanges?.(res.changes);
                          } catch (e) {
                            setSchedulesError(e instanceof ApiError ? e.message : (e as Error).message);
                          } finally {
                            setSchedBusyId(null);
                          }
                        }}
                        title="Run now"
                        className="h-7 px-2 rounded-[6px] bg-subtle border border-hairline hover:border-strong text-[11.5px] text-primary inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                      >
                        <Play className="w-3 h-3" strokeWidth={1.5} />
                        <span>Run now</span>
                      </button>
                      <button
                        type="button"
                        disabled={schedBusyId === s.id}
                        aria-label={`Delete schedule ${s.title}`}
                        onClick={async () => {
                          setSchedBusyId(s.id);
                          setSchedulesError(null);
                          try {
                            await api(`/api/projects/${encodeURIComponent(project.id)}/schedules/${encodeURIComponent(s.id)}`, {
                              method: 'DELETE',
                            });
                            setSchedules((prev) => prev.filter((x) => x.id !== s.id));
                          } catch (e) {
                            setSchedulesError(e instanceof ApiError ? e.message : (e as Error).message);
                          } finally {
                            setSchedBusyId(null);
                          }
                        }}
                        className="h-7 w-7 rounded-[6px] flex items-center justify-center text-muted hover:text-primary cursor-pointer disabled:opacity-40"
                      >
                        <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!schedTitle.trim() || !schedPrompt.trim()) return;
                setSchedBusyId('create');
                setSchedulesError(null);
                try {
                  const res = await post<{ schedule: AgentSchedule }>(
                    `/api/projects/${encodeURIComponent(project.id)}/schedules`,
                    {
                      title: schedTitle.trim(),
                      prompt: schedPrompt.trim(),
                      runnerId: schedRunner,
                      cadence: schedCadence,
                      ...(schedCadence !== 'hourly' ? { hourUtc: schedHourUtc } : {}),
                      ...(schedCadence === 'weekly' ? { dayOfWeek: schedDayOfWeek } : {}),
                    }
                  );
                  setSchedules((prev) => [res.schedule, ...prev]);
                  setSchedTitle('');
                  setSchedPrompt('');
                } catch (err) {
                  setSchedulesError(err instanceof ApiError ? err.message : (err as Error).message);
                } finally {
                  setSchedBusyId(null);
                }
              }}
              className="p-3.5 rounded-[10px] bg-surface border border-hairline space-y-2.5"
            >
              <div className="text-[12.5px] font-medium text-primary">New schedule</div>
              <input
                value={schedTitle}
                onChange={(e) => setSchedTitle(e.target.value)}
                placeholder="Task title (for example: Dependency audit)"
                aria-label="Schedule title"
                className="w-full h-8 px-2.5 rounded-[7px] bg-canvas border border-hairline text-[12.5px] text-primary placeholder:text-muted outline-none focus:border-strong"
              />
              <textarea
                value={schedPrompt}
                onChange={(e) => setSchedPrompt(e.target.value)}
                rows={3}
                placeholder="Instructions for the agent"
                aria-label="Schedule prompt"
                className="w-full p-2.5 rounded-[7px] bg-canvas border border-hairline text-[12px] text-primary placeholder:text-muted outline-none focus:border-strong resize-y"
              />
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                <div className="space-y-1">
                  <label className="text-[11px] text-muted" htmlFor="sched-runner">Runner</label>
                  <select
                    id="sched-runner"
                    value={schedRunner}
                    onChange={(e) => setSchedRunner(e.target.value as AgentModelId)}
                    className="w-full h-8 px-2 rounded-[6px] bg-canvas border border-hairline text-[12px] text-primary outline-none cursor-pointer"
                  >
                    {Object.values(runners).map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-muted" htmlFor="sched-cadence">Cadence</label>
                  <select
                    id="sched-cadence"
                    value={schedCadence}
                    onChange={(e) => setSchedCadence(e.target.value as ScheduleCadence)}
                    className="w-full h-8 px-2 rounded-[6px] bg-canvas border border-hairline text-[12px] text-primary outline-none cursor-pointer"
                  >
                    <option value="hourly">Hourly</option>
                    <option value="daily">Daily</option>
                    <option value="weekly">Weekly</option>
                  </select>
                </div>
                {schedCadence !== 'hourly' && (
                  <div className="space-y-1">
                    <label className="text-[11px] text-muted" htmlFor="sched-hour">Hour (UTC)</label>
                    <input
                      id="sched-hour"
                      type="number"
                      min={0}
                      max={23}
                      value={schedHourUtc}
                      onChange={(e) => setSchedHourUtc(Math.max(0, Math.min(23, Number(e.target.value) || 0)))}
                      className="w-full h-8 px-2 rounded-[6px] bg-canvas border border-hairline text-[12px] font-mono tabular-nums text-primary outline-none"
                    />
                  </div>
                )}
                {schedCadence === 'weekly' && (
                  <div className="space-y-1 sm:col-span-3">
                    <label className="text-[11px] text-muted" htmlFor="sched-day">Day of week</label>
                    <select
                      id="sched-day"
                      value={schedDayOfWeek}
                      onChange={(e) => setSchedDayOfWeek(Number(e.target.value))}
                      className="w-full h-8 px-2 rounded-[6px] bg-canvas border border-hairline text-[12px] text-primary outline-none cursor-pointer"
                    >
                      {WEEKDAYS.map((day, idx) => (
                        <option key={day} value={idx}>
                          {day}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={schedBusyId === 'create' || !schedTitle.trim() || !schedPrompt.trim()}
                  className="h-8 px-3 rounded-[7px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40"
                >
                  {schedBusyId === 'create' ? 'Adding...' : 'Add schedule'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {diffTaskId && (
        <DiffDrawer
          taskId={diffTaskId}
          taskTitle={tasks.find((t) => t.id === diffTaskId)?.title ?? diffTaskId}
          onClose={() => setDiffTaskId(null)}
        />
      )}
    </div>
  );
};

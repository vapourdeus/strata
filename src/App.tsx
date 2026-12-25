import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import { INITIAL_CANVAS_EDGES, INITIAL_CANVAS_NODES, MEMBERS } from './data/mockData';
import { applyOps, diff, History } from './lib/history';
import type {
  AgentModelId,
  CanvasBoard,
  CanvasEdge,
  CanvasNode,
  CanvasNodeKind,
  Change,
  ChatAttachment,
  ClarifyQuestion,
  FeedbackItem,
  FinalizeBrief,
  FinalizePlan,
  PlanImpact,
  PlanIssue,
  GeneratedFileFormat,
  MemberId,
  ModuleId,
  Project,
  ProjectId,
  ProviderKey,
  ProviderStatus,
  TaskItem,
  TaskStatus,
  InboxItem,
} from './types/strata';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { SecretsBanner } from './components/SecretsBanner';
import { InboxPrefsPanel } from './components/InboxPrefsPanel';
import { AccountsPanel } from './components/AccountsPanel';
import { ProjectRepoPanel } from './components/ProjectRepoPanel';
import { AstroAssistant } from './components/AstroAssistant';
import { MailPanel } from './components/MailPanel';
import { inboxApi, outcomeText } from './lib/inbox';
import { Guide } from './components/guide/Guide';
import { boardState, impactLine } from './lib/plan';
import { ResetPlanModal } from './components/canvas/ResetPlanModal';
import { DeleteProjectModal } from './components/DeleteProjectModal';
import { Welcome } from './components/access/Welcome';
import { EmptyWorkspace } from './components/EmptyWorkspace';
import { accessApi, type AccessSession } from './lib/access';
import type { FinalizeApi } from './components/modules/CanvasView';
import { uploadChatFiles } from './components/ChatAttachments';
import { selectedAccountFor, selectedModelFor } from './components/ModelMenu';
import { api, post } from './lib/api';
import { useWorkspace } from './lib/useWorkspace';

const NEW_CANVAS_EVENT = 'strata:new-canvas';
const VIEW_FALLBACK = <div className="p-6 text-[12px] text-muted">Loading...</div>;

const CanvasView = lazy(() => import('./components/modules/CanvasView').then((m) => ({ default: m.CanvasView })));
const AgentsView = lazy(() => import('./components/modules/AgentsView').then((m) => ({ default: m.AgentsView })));
const AgentChatPane = lazy(() => import('./components/modules/AgentsView').then((m) => ({ default: m.AgentChatPane })));
const HumansView = lazy(() => import('./components/modules/HumansView').then((m) => ({ default: m.HumansView })));
const ContextView = lazy(() => import('./components/modules/ContextView').then((m) => ({ default: m.ContextView })));
const BlueprintsView = lazy(() => import('./components/modules/BlueprintsView').then((m) => ({ default: m.BlueprintsView })));
const TasksView = lazy(() => import('./components/modules/TasksView').then((m) => ({ default: m.TasksView })));
const FilesView = lazy(() => import('./components/modules/FilesView').then((m) => ({ default: m.FilesView })));
const FeedbackView = lazy(() => import('./components/modules/FeedbackView').then((m) => ({ default: m.FeedbackView })));
const CommandPalette = lazy(() => import('./components/CommandPalette').then((m) => ({ default: m.CommandPalette })));
const ConnectorsModal = lazy(() => import('./components/ConnectorsModal').then((m) => ({ default: m.ConnectorsModal })));
const ImportProjectModal = lazy(() => import('./components/ImportProjectModal').then((m) => ({ default: m.ImportProjectModal })));
const OnboardingModal = lazy(() => import('./components/OnboardingModal').then((m) => ({ default: m.OnboardingModal })));
const ShareModal = lazy(() => import('./components/ShareModal').then((m) => ({ default: m.ShareModal })));
const InboxPanel = lazy(() => import('./components/InboxPanel').then((m) => ({ default: m.InboxPanel })));

const NATIVE_CONNECTORS: Record<string, ProviderKey> = {
  'conn-github': 'github',
  'conn-gdrive': 'google',
  'conn-sharepoint': 'microsoft',
};

type WithChanges = { changes?: Change[] };

const VALID_MODULES: ModuleId[] = ['canvas', 'agents', 'humans', 'context', 'blueprints', 'tasks', 'files', 'feedback'];

function readUrlState(): { project?: string; module?: ModuleId; item?: string } {
  if (typeof window === 'undefined') return {};
  const q = new URLSearchParams(window.location.search);
  const p = q.get('p') || undefined;
  const rawM = q.get('m') as ModuleId | null;
  const module = rawM && VALID_MODULES.includes(rawM) ? rawM : undefined;
  const item = q.get('item') || undefined;
  return { project: p, module, item };
}

export default function App({ session, refreshSession }: { session?: AccessSession; refreshSession?: () => Promise<void> } = {}) {
  const signedIn = session?.user ?? null;
  const initialUrl = useMemo(() => readUrlState(), []);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (localStorage.getItem('strata.theme') === 'light' ? 'light' : 'dark'));
  // Restore project, module, and open item from URL (or last project in localStorage) on reload.
  const [projectId, setProjectId] = useState<ProjectId>(() => initialUrl.project || localStorage.getItem('strata.project') || 'new-project');
  useEffect(() => {
    localStorage.setItem('strata.project', projectId);
  }, [projectId]);
  const [activeModule, setActiveModule] = useState<ModuleId>(() => initialUrl.module || 'canvas');
  const [selectedItemId, setSelectedItemId] = useState<string | undefined>(() => initialUrl.item);
  const [returnLink, setReturnLink] = useState<{ module: ModuleId; itemId?: string; label: string } | null>(null);
  const hydratedUrlRef = useRef(false);
  const poppingRef = useRef(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectIdea, setNewProjectIdea] = useState('');
  const [currentUserId, setCurrentUserId] = useState<MemberId>(signedIn?.memberId ?? 'jaime');
  /** The owner has just signed up and has not been through onboarding yet. */
  const needsWelcome = !!session?.needsSetup && signedIn?.role === 'owner';
  const [shareOpen, setShareOpen] = useState(false);
  const [inboxOpen, setInboxOpen] = useState(false);
  /** The sidebar is a drawer on narrow screens. */
  const [navOpen, setNavOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  // Signing in (or creating the owner account) makes that account the current member.
  useEffect(() => {
    if (signedIn) setCurrentUserId(signedIn.memberId);
  }, [signedIn?.memberId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [commandOpen, setCommandOpen] = useState(false);
  const [connectorsOpen, setConnectorsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importDriveUrl, setImportDriveUrl] = useState('');
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [guideAutoStart, setGuideAutoStart] = useState<string | null>(null);
  const clearGuideAutoStart = useCallback(() => setGuideAutoStart(null), []);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [agentDrawerOpen, setAgentDrawerOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<'info' | 'success' | 'error'>('info');
  const [activeBoardId, setActiveBoardId] = useState<string>('brd-onb-main');
  const [activeThreadId, setActiveThreadId] = useState<string>('th-onb');
  const [reportingKey, setReportingKey] = useState<string | undefined>(undefined);

  const [noticeAction, setNoticeAction] = useState<{ label: string; run: () => void } | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showNotice = useCallback((msg: string, action?: { label: string; run: () => void }, tone: 'info' | 'success' | 'error' = 'info') => {
    const inferredTone =
      tone !== 'info'
        ? tone
        : /^(failed|error|could not|cannot|unable|invalid|unauthorized|forbidden)/i.test(msg.trim())
          ? 'error'
          : 'info';
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    setNotice(msg);
    setNoticeTone(inferredTone);
    setNoticeAction(action ?? null);
    noticeTimerRef.current = setTimeout(() => {
      setNotice((cur) => (cur === msg ? null : cur));
      setNoticeAction((cur) => (cur === (action ?? null) ? null : cur));
    }, inferredTone === 'error' ? 7500 : action ? 6000 : 3500);
  }, []);

  const ws = useWorkspace(projectId, activeModule === 'canvas' ? activeBoardId : undefined, showNotice);
  const { cols, live, members, runners, setNodes: setCanvasNodes, setEdges: setCanvasEdges, setContextDocs, setTasks, setFeedback, setInbox } = ws;
  const projects = cols.projects;
  const canvasBoards = cols.boards;
  const canvasNodes = cols.nodes;
  const canvasEdges = cols.edges;
  const canvasMessages = cols.roomMessages;
  const driveFiles = cols.files;
  const connectors = cols.connectors;
  const threads = cols.threads;
  const contextDocs = cols.contextDocs;
  const blueprints = cols.blueprints;
  const tasks = cols.tasks;
  const feedback = cols.feedback;

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    localStorage.setItem('strata.theme', theme);
  }, [theme]);

  // Restore project, module, and open item on browser Back/Forward.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPop = () => {
      const st = readUrlState();
      poppingRef.current = true;
      if (st.project) setProjectId(st.project);
      if (st.module) setActiveModule(st.module);
      setSelectedItemId(st.item);
      setReturnLink(null);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Keep URL query in sync with active project, module, and open item using pushState so Back returns to the prior task/view.
  useEffect(() => {
    if (typeof window === 'undefined' || !projectId) return;
    if (window.location.pathname.startsWith('/invite/') || window.location.pathname === '/claim') return;
    const params = new URLSearchParams(window.location.search);
    params.set('p', projectId);
    params.set('m', activeModule);
    if (selectedItemId) params.set('item', selectedItemId);
    else params.delete('item');
    const nextUrl = `${window.location.pathname}?${params.toString()}`;
    const curUrl = `${window.location.pathname}${window.location.search}`;
    if (poppingRef.current) {
      poppingRef.current = false;
      return;
    }
    if (nextUrl !== curUrl) {
      if (!hydratedUrlRef.current) {
        window.history.replaceState(null, '', nextUrl);
      } else {
        window.history.pushState(null, '', nextUrl);
      }
    }
    hydratedUrlRef.current = true;
  }, [projectId, activeModule, selectedItemId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key.toLowerCase() === 'k' || e.key === '/')) {
        e.preventDefault();
        setCommandOpen((v) => !v);
      } else if (e.key === 'Escape') {
        setCommandOpen(false);
        setConnectorsOpen(false);
        setImportOpen(false);
        setNewProjectOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Provider status for onboarding and connectors.
  const refreshProviders = useCallback(async () => {
    try {
      const res = await api<{ providers: ProviderStatus[] }>('/api/auth/status');
      setProviders(res.providers);
    } catch {
      /* offline */
    }
  }, []);

  useEffect(() => {
    if (ws.status === 'offline') {
      setOnboardingOpen(true);
      showNotice('Strata API is not running. Showing the sample workspace. Start it with npm run dev.');
    }
    if (ws.status !== 'live') return;
    void refreshProviders();
    if (ws.onboardingComplete === false && !needsWelcome && signedIn?.role === 'owner') setOnboardingOpen(true);
    // Returning from an OAuth redirect.
    const q = new URLSearchParams(window.location.search);
    const connected = q.get('connected');
    const authError = q.get('auth_error');
    if (connected || authError) {
      showNotice(connected ? `Connected ${connected}` : `Sign-in failed: ${authError}`);
      window.history.replaceState(null, '', window.location.pathname);
    }
    // Only react to the connection state changing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws.status]);

  const activeProject = projects.find((p) => p.id === projectId) || projects[0];
  useEffect(() => {
    if (ws.status !== 'loading' && projects.length && !projects.some((p) => p.id === projectId)) setProjectId(projects[0].id);
  }, [ws.status, projects, projectId]);

  const [highlightCanvasTargetId, setHighlightCanvasTargetId] = useState<string | undefined>(undefined);
  const openCanvasTarget = useCallback((pidTo: string, boardId: string, targetId?: string) => {
    if (pidTo !== projectId) setProjectId(pidTo);
    setActiveBoardId(boardId);
    setActiveModule('canvas');
    setInboxOpen(false);
    if (targetId) {
      setHighlightCanvasTargetId(undefined);
      requestAnimationFrame(() => setHighlightCanvasTargetId(targetId));
    }
  }, [projectId]);

  // Popup notification whenever a new Inbox item arrives for the signed-in user (unless silenced in Settings).
  const seenInboxRef = useRef<Set<string> | null>(null);
  const seenInboxUserRef = useRef<string | null>(null);
  useEffect(() => {
    if (seenInboxUserRef.current !== currentUserId) {
      seenInboxUserRef.current = currentUserId;
      seenInboxRef.current = null;
    }
    if (ws.status !== 'live') return;
    const mine = cols.inbox.filter((i) => i.recipientId === currentUserId && !i.doneAt);
    if (seenInboxRef.current === null) {
      seenInboxRef.current = new Set(mine.map((i) => i.id));
      return;
    }
    const fresh = mine.filter((i) => !seenInboxRef.current!.has(i.id));
    for (const item of mine) seenInboxRef.current.add(item.id);
    if (!fresh.length) return;
    if (localStorage.getItem('strata.silencePopups') === 'true') return;
    const latest = fresh[0];
    const action = latest.boardId
      ? { label: 'Open in Canvas', run: () => openCanvasTarget(latest.projectId, latest.boardId!, latest.messageId) }
      : { label: 'Open Inbox', run: () => setInboxOpen(true) };
    showNotice(
      latest.body ? `${latest.title}: ${latest.body.slice(0, 90)}` : latest.title,
      action,
      'info'
    );
  }, [cols.inbox, currentUserId, ws.status, showNotice, openCanvasTarget]);
  const currentUser =
    members[currentUserId] ??
    MEMBERS[currentUserId] ??
    (signedIn
      ? { id: signedIn.memberId, name: signedIn.name, handle: `@${signedIn.name.split(' ')[0]!.toLowerCase()}`, role: signedIn.role === 'owner' ? 'Owner' : 'Member', initials: signedIn.name.slice(0, 2).toUpperCase() }
      : Object.values(members)[0]);
  const author = { name: currentUser.name, handle: currentUser.handle, memberId: currentUser.id };
  const myInbox = useMemo(() => cols.inbox.filter((i) => i.recipientId === currentUser.id), [cols.inbox, currentUser.id]);
  const inboxCounts = useMemo(() => {
    const open = myInbox.filter((i) => !i.doneAt);
    return { open: open.length, unread: open.filter((i) => !i.readAt).length };
  }, [myInbox]);
  const updateInbox = useCallback(
    (ids: string[], patch: Partial<InboxItem>) => setInbox((prev) => prev.map((i) => (ids.includes(i.id) ? { ...i, ...patch } : i))),
    [setInbox]
  );
  const announce = ws.announce;
  useEffect(() => {
    if (currentUser?.name) announce(currentUser.name);
  }, [announce, currentUser?.name]);

  useEffect(() => {
    if (!live || activeModule !== 'feedback' || !activeProject) return;
    let active = true;
    setReportingKey(undefined);
    api<{ key: string }>(`/api/projects/${encodeURIComponent(activeProject.id)}/reporting-key`)
      .then((r) => {
        if (active) setReportingKey(r.key);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [live, activeModule, activeProject?.id]);

  const projBoards = useMemo(() => canvasBoards.filter((b) => b.projectId === projectId), [canvasBoards, projectId]);
  const activeBoard = useMemo(
    () => projBoards.find((b) => b.id === activeBoardId) || projBoards[0],
    [projBoards, activeBoardId]
  );

  const projNodes = useMemo(
    () => canvasNodes.filter((n) => n.projectId === projectId && n.boardId === activeBoard?.id),
    [canvasNodes, projectId, activeBoard?.id]
  );
  const projEdges = useMemo(
    () => canvasEdges.filter((e) => e.projectId === projectId && e.boardId === activeBoard?.id),
    [canvasEdges, projectId, activeBoard?.id]
  );
  const projRoomMessages = useMemo(
    () => canvasMessages.filter((m) => m.projectId === projectId && m.boardId === activeBoard?.id),
    [canvasMessages, projectId, activeBoard?.id]
  );
  const projFiles = useMemo(() => driveFiles.filter((f) => f.projectId === projectId), [driveFiles, projectId]);
  const projThreads = useMemo(() => threads.filter((t) => t.projectId === projectId), [threads, projectId]);
  const projChannels = useMemo(() => (cols.channels ?? []).filter((ch) => ch.projectId === projectId), [cols.channels, projectId]);
  const projContextDocs = useMemo(() => contextDocs.filter((r) => r.projectId === projectId), [contextDocs, projectId]);
  const projBps = useMemo(() => blueprints.filter((b) => b.projectId === projectId), [blueprints, projectId]);
  const projTasks = useMemo(() => tasks.filter((w) => w.projectId === projectId), [tasks, projectId]);
  const projFeedback = useMemo(() => feedback.filter((f) => f.projectId === projectId), [feedback, projectId]);
  const projThemes = useMemo(() => cols.themes.filter((t) => t.projectId === projectId), [cols.themes, projectId]);

  const activeDrawerThread = useMemo(
    () => projThreads.find((t) => t.id === activeThreadId) || projThreads[0],
    [projThreads, activeThreadId]
  );

  const counts = useMemo(
    () => ({
      canvasNodes: projNodes.length,
      threadsWaiting: projThreads.filter((t) => t.status === 'waiting-input').length,
      threadsRunning: projThreads.filter((t) => t.messages.some((m) => m.streaming)).length,
      humanChannels: projChannels.length,
      pendingSuggestions: projContextDocs.reduce(
        (sum, r) => sum + r.suggestions.filter((s) => s.status === 'pending').length,
        0
      ),
      openTasks: projTasks.filter((w) => w.status !== 'Done').length,
      filesCount: projFiles.filter((f) => f.kind !== 'folder').length,
      unprocessedFeedback: projFeedback.filter((f) => f.status === 'To process').length,
      connectedCount: connectors.filter((c) => c.status === 'connected').length,
    }),
    [projNodes, projThreads, projChannels, projContextDocs, projTasks, projFiles, projFeedback, connectors]
  );

  /** Run a domain request, apply the changes it returns and surface errors as a notice. */
  const call = async <T extends WithChanges>(req: () => Promise<T>): Promise<T | undefined> => {
    if (!live) {
      showNotice('Start the Strata server with npm run dev to use this');
      return undefined;
    }
    try {
      const res = await req();
      ws.apply(res.changes);
      return res;
    } catch (e) {
      showNotice((e as Error).message, undefined, 'error');
      return undefined;
    }
  };

  const pid = encodeURIComponent(projectId);

  const navigate = (mod: ModuleId, itemId?: string, from?: { module: ModuleId; itemId?: string; label: string }) => {
    setReturnLink(from ?? null);
    setActiveModule(mod);
    setSelectedItemId(itemId);
  };

  const selectProject = (id: ProjectId) => {
    setProjectId(id);
    setSelectedItemId(undefined);
    setReturnLink(null);
    const firstBoard = canvasBoards.find((b) => b.projectId === id);
    if (firstBoard) setActiveBoardId(firstBoard.id);
    const firstThread = threads.find((t) => t.projectId === id);
    if (firstThread) setActiveThreadId(firstThread.id);
    if (projects.find((p) => p.id === id)?.isOnboarding) setActiveModule('canvas');
  };

  /** Start a named project on a fresh canvas. Offline, fall back to the example canvas. */
  const startOnboardingDemo = async (name?: string, idea?: string): Promise<ProjectId> => {
    const res = await call(() =>
      post<WithChanges & { project: { id: ProjectId }; board: { id: string }; thread: { id: string } }>('/api/projects', name ? { name } : {})
    );
    if (!res) {
      selectProject('new-project');
      setActiveModule('canvas');
      return 'new-project';
    }
    setProjectId(res.project.id);
    setSelectedItemId(undefined);
    setActiveBoardId(res.board.id);
    setActiveThreadId(res.thread.id);
    setActiveModule('canvas');
    if (idea?.trim()) {
      const gen = await call(() =>
        post<WithChanges>(`/api/projects/${encodeURIComponent(res.project.id)}/canvas/generate`, {
          boardId: res.board.id,
          prompt: idea.trim(),
          kind: 'note',
          modelId: 'claude-opus',
          authorName: currentUser.name,
        })
      );
      if (gen) ws.apply(gen.changes);
    }
    return res.project.id;
  };

  const handleRenameProject = async (name: string) => {
    if (!activeProject || !name.trim() || name.trim() === activeProject.name) return;
    await call(() => api<WithChanges>(`/api/projects/${encodeURIComponent(activeProject.id)}`, { method: 'PATCH', json: { name: name.trim() } }));
  };

  const handleDeleteFile = async (fileId: string) => {
    await call(() => api<WithChanges>(`/api/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' }));
  };

  const handleRenameFile = (fileId: string, name: string) => {
    ws.setFiles((prev) => prev.map((f) => (f.id === fileId ? { ...f, name, updatedAt: 'Just now', updatedBy: currentUser.name } : f)));
  };

  const nextTaskId = () =>
    `T-${tasks.reduce((m, t) => Math.max(m, Number(t.id.match(/^T-(\d+)$/)?.[1] ?? 0)), 100) + 1}`;

  // Canvas handlers
  // Canvas edits you make go through these so Ctrl/Cmd+Z can take them back.
  const history = useRef(new History<CanvasNode, CanvasEdge>());
  useEffect(() => history.current.clear(), [activeBoard?.id]);
  const editNodes = (change: (prev: CanvasNode[]) => CanvasNode[], tag?: string) =>
    setCanvasNodes((prev) => {
      const next = change(prev);
      history.current.record({ nodes: diff(prev, next) }, tag);
      return next;
    });
  const editEdges = (change: (prev: CanvasEdge[]) => CanvasEdge[], tag?: string) =>
    setCanvasEdges((prev) => {
      const next = change(prev);
      history.current.record({ edges: diff(prev, next) }, tag);
      return next;
    });
  const stepHistory = (direction: 'undo' | 'redo') => {
    const step = history.current[direction]();
    if (!step) return showNotice(`Nothing to ${direction}`);
    setCanvasNodes((prev) => applyOps(prev, step.nodes, direction));
    setCanvasEdges((prev) => applyOps(prev, step.edges, direction));
  };

  const handleMoveNode = (nodeId: string, x: number, y: number) => {
    editNodes((prev) => prev.map((n) => (n.id === nodeId ? { ...n, x, y } : n)), `move:${nodeId}`);
  };

  const handleMoveNodes = (moves: { id: string; x: number; y: number }[], tag?: string) => {
    const byId = new Map(moves.map((m) => [m.id, m]));
    editNodes(
      (prev) => prev.map((n) => {
        const m = byId.get(n.id);
        return m ? { ...n, x: m.x, y: m.y } : n;
      }),
      tag
    );
  };

  const handleResizeNode = (nodeId: string, width: number, height: number) => {
    editNodes((prev) => prev.map((n) => (n.id === nodeId ? { ...n, width, height } : n)), `resize:${nodeId}`);
  };

  const handleAddFrame = (rect: { x: number; y: number; width: number; height: number; title?: string }) => {
    const id = `frame-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    if (!activeBoard) return id;
    editNodes((prev) => [
      ...prev,
      {
        id,
        projectId,
        boardId: activeBoard.id,
        title: rect.title || 'Frame',
        note: '',
        kind: 'frame',
        authorId: currentUserId,
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        votes: 0,
        milestone: '',
        comments: [],
      },
    ]);
    return id;
  };

  const handleInsertTemplate = (tplNodes: CanvasNode[], tplEdges: CanvasEdge[]) => {
    editNodes((prev) => [...prev, ...tplNodes], 'template');
    if (tplEdges.length > 0) {
      editEdges((prev) => [...prev, ...tplEdges], 'template');
    }
  };

  const handleUpdateNode = (nodeId: string, patch: Partial<Pick<CanvasNode, 'title' | 'note'>>) => {
    editNodes((prev) => prev.map((n) => (n.id === nodeId ? { ...n, ...patch } : n)), `edit:${nodeId}`);
  };

  const findOpenCanvasSpot = (existing: CanvasNode[]) => {
    const candidates = [
      { x: 48, y: 376 },
      { x: 696, y: 72 },
      { x: 696, y: 386 },
      { x: 48, y: 80 },
      { x: 364, y: 72 },
    ];
    for (const pos of candidates) {
      const collides = existing.some((n) => Math.abs(n.x - pos.x) < 230 && Math.abs(n.y - pos.y) < 190);
      if (!collides) return pos;
    }
    return { x: 48 + (existing.length % 3) * 320, y: 90 + Math.floor(existing.length / 3) * 260 };
  };

  const handleCreateFeatureBoard = async (name: string) => {
    const res = await call(() => post<{ board: CanvasBoard } & WithChanges>(`/api/projects/${pid}/boards`, { name }));
    if (res) {
      setActiveBoardId(res.board.id);
      showNotice(`Created feature canvas "${name}"`);
    }
  };

  const handleAddNode = (title: string, note: string, kind: CanvasNodeKind = 'note') => {
    if (!activeBoard) return;
    const count = projNodes.length;
    const milestone = activeProject.milestones[Math.min(count % 3, activeProject.milestones.length - 1)] ?? '';
    const spot = findOpenCanvasSpot(projNodes);
    editNodes((prev) => [
      ...prev,
      {
        id: `node-${Date.now()}`,
        projectId,
        boardId: activeBoard.id,
        title,
        note,
        kind,
        authorId: currentUserId,
        x: spot.x,
        y: spot.y,
        votes: 1,
        milestone,
        comments: [],
      },
    ]);
  };

  const handleVoteNode = (nodeId: string) => {
    setCanvasNodes((prev) => prev.map((n) => (n.id === nodeId ? { ...n, votes: n.votes + 1 } : n)));
  };

  const handleCommentNode = async (nodeId: string, text: string, modelId: AgentModelId = 'claude-opus') => {
    if (!live) {
      setCanvasNodes((prev) =>
        prev.map((n) =>
          n.id === nodeId
            ? { ...n, comments: [...n.comments, { id: `cm-${Date.now()}`, authorId: currentUserId, authorName: currentUser.name, text }] }
            : n
        )
      );
      return;
    }
    const aiTag = text.match(/(?:^|\s)@(ai|claude|codex|gemini)\b/i)?.[1]?.toLowerCase();
    const targetModel: AgentModelId =
      aiTag === 'claude' ? 'claude-opus' : aiTag === 'codex' ? 'codex' : aiTag === 'gemini' ? 'gemini' : modelId;
    await call(() =>
      post<WithChanges>(`/api/canvas/nodes/${encodeURIComponent(nodeId)}/comments`, {
        text,
        modelId: targetModel,
        accountId: selectedAccountFor(targetModel),
        author: { name: currentUser.name, memberId: currentUserId },
      })
    );
  };

  const handleConnectNodes = (fromId: string, toId: string) => {
    if (!activeBoard) return;
    editEdges((prev) => {
      if (prev.some((e) => e.boardId === activeBoard.id && e.from === fromId && e.to === toId)) return prev;
      return [...prev, { id: `ed-${Date.now()}`, projectId, boardId: activeBoard.id, from: fromId, to: toId }];
    });
  };

  const handleGenerateCanvasCard = async (
    prompt: string,
    kind: CanvasNodeKind | undefined,
    modelId: AgentModelId,
    fileFormat?: GeneratedFileFormat,
    attachments?: ChatAttachment[]
  ) => {
    if (!activeBoard) return;
    const format = kind === 'file' ? fileFormat ?? 'pdf' : undefined;
    const res = await call(() =>
      post<WithChanges & { answered?: boolean }>(`/api/projects/${pid}/canvas/generate`, {
        boardId: activeBoard.id,
        prompt,
        kind,
        modelId,
        accountId: selectedAccountFor(modelId),
        fileFormat: format,
        authorName: currentUser.name,
        ...(attachments?.length ? { attachments } : {}),
      })
    );
    return res?.answered ? 'answered' : res ? 'card' : undefined;
  };

  const handleSaveCardToFiles = async (node: CanvasNode) => {
    if (!node.fileMeta || node.fileMeta.savedToFiles) return;
    const res = await call(() => post<WithChanges>(`/api/canvas/nodes/${encodeURIComponent(node.id)}/save-to-files`, {}));
    if (res) {
      const synced = activeProject.cloudMirror.provider !== 'none';
      showNotice(synced ? `Saved ${node.fileMeta.filename} and queued the cloud mirror` : `Saved ${node.fileMeta.filename} to Files`);
    }
  };

  const handleSendRoomMessage = async (
    text: string,
    askAi: boolean,
    modelId: AgentModelId,
    attachments?: ChatAttachment[],
    replyTo?: { id: string; senderName: string; text: string }
  ) => {
    if (!activeBoard) return;
    await call(() =>
      post<WithChanges>(`/api/projects/${pid}/canvas/room`, {
        boardId: activeBoard.id,
        text,
        ...(replyTo ? { replyTo } : {}),
        ...(attachments?.length ? { attachments } : {}),
        senderName: currentUser.name,
        askAi,
        modelId,
        accountId: selectedAccountFor(modelId),
      })
    );
  };

  const handleDeleteEdge = (edgeId: string) => {
    editEdges((prev) => prev.filter((e) => e.id !== edgeId));
  };

  const handleCancelCanvasRun = async (target: { messageId?: string; nodeId?: string }) => {
    const res = await call(() => post<WithChanges>('/api/canvas/cancel', target));
    if (res) showNotice('Stopped AI run');
  };

  const handleUploadChatFiles = async (files: File[]): Promise<ChatAttachment[]> => {
    if (!live) {
      showNotice('Start the Strata server to upload files', undefined, 'error');
      return [];
    }
    try {
      const { attachments, changes } = await uploadChatFiles(projectId, files, currentUser.name);
      ws.apply(changes);
      return attachments;
    } catch (e) {
      showNotice((e as Error).message || 'Could not upload file', undefined, 'error');
      return [];
    }
  };

  const handleAddSuggestedCard = async (messageId: string) => {
    await call(() => post<WithChanges>(`/api/canvas/room/${encodeURIComponent(messageId)}/add-card`, {}));
  };

  /** Deleting a card is one click; Undo puts it and its links back. */
  const handleDeleteNode = (id: string) => {
    const node = canvasNodes.find((n) => n.id === id);
    if (!node) return;
    editNodes((prev) => prev.filter((n) => n.id !== id), `delete:${id}`);
    editEdges((prev) => prev.filter((e) => e.from !== id && e.to !== id), `delete:${id}`);
    showNotice(`Deleted "${node.title.length > 40 ? `${node.title.slice(0, 40)}...` : node.title}"`, {
      label: 'Undo',
      run: () => stepHistory('undo'),
    });
  };

  const handleClearCanvas = () => {
    if (!activeBoard) return;
    const gone = canvasNodes.filter((n) => n.boardId === activeBoard.id);
    editNodes((prev) => prev.filter((n) => n.boardId !== activeBoard.id), 'clear');
    editEdges((prev) => prev.filter((e) => e.boardId !== activeBoard.id), 'clear');
    showNotice(`Cleared ${gone.length} cards`, {
      label: 'Undo',
      run: () => stepHistory('undo'),
    });
  };

  const handleRestoreSampleCanvas = () => {
    if (!activeBoard) return;
    const sampleNodes = INITIAL_CANVAS_NODES.filter((n) => n.boardId === activeBoard.id);
    const sampleEdges = INITIAL_CANVAS_EDGES.filter((e) => e.boardId === activeBoard.id);
    if (!sampleNodes.length) {
      showNotice('This canvas has no example to load');
      return;
    }
    setCanvasNodes((prev) => [...prev.filter((n) => n.boardId !== activeBoard.id), ...sampleNodes]);
    setCanvasEdges((prev) => [...prev.filter((e) => e.boardId !== activeBoard.id), ...sampleEdges]);
  };

  const requireLive = () => {
    if (!live) throw new Error('Start the Strata server with npm run dev to finalize with a model');
  };

  const finalizeApi: FinalizeApi = {
    clarify: async (modelId) => {
      requireLive();
      return post<{ questions: ClarifyQuestion[]; warnings?: string[]; mode?: 'setup' | 'add' | 'update'; isFeatureExpansion: boolean }>(`/api/projects/${pid}/finalize/clarify`, {
        boardId: activeBoard?.id,
        modelId,
      });
    },
    brief: async (modelId, projectName, answers) => {
      requireLive();
      const res = await post<{ brief: FinalizeBrief }>(`/api/projects/${pid}/finalize/brief`, {
        boardId: activeBoard?.id,
        modelId,
        projectName,
        answers,
      });
      return res.brief;
    },
    reviseBrief: async (modelId, brief, instruction) => {
      requireLive();
      return post<{ brief: FinalizeBrief; reply: string }>(`/api/projects/${pid}/finalize/revise-brief`, {
        boardId: activeBoard?.id,
        modelId,
        brief,
        instruction,
      });
    },
    plan: async (modelId, brief) => {
      requireLive();
      return post<{ plan: FinalizePlan; boardIds: string[] }>(`/api/projects/${pid}/finalize/plan`, { boardId: activeBoard?.id, modelId, brief });
    },
    revise: async (modelId, plan, instruction) => {
      requireLive();
      return post<{ plan: FinalizePlan; reply: string }>(`/api/projects/${pid}/finalize/revise`, { boardId: activeBoard?.id, modelId, plan, instruction });
    },
    check: async (modelId, plan) => {
      requireLive();
      return (await post<{ issues: PlanIssue[] }>(`/api/projects/${pid}/finalize/check`, { boardId: activeBoard?.id, modelId, plan })).issues;
    },
    forge: async (projectName, answers, brief, plan) => {
      requireLive();
      const res = await post<{ createdTaskIds: string[]; impact: PlanImpact; flagged: string[] } & WithChanges>(`/api/projects/${pid}/finalize/forge`, {
        boardId: activeBoard?.id,
        projectName,
        answers,
        brief,
        plan,
        author: currentUser.name,
        assigneeId: currentUserId,
      });
      ws.apply(res.changes);
      setActiveModule('tasks');
      const summary = impactLine(res.impact)
        .replace(/^Adds /, 'Added ')
        .replace(/Updates /g, 'Updated ')
        .replace(/Removes /g, 'Removed ')
        .replace(/Keeps /g, 'Kept ');
      showNotice(
        `${summary}${res.flagged.length ? ` Look at ${res.flagged.join(', ')}: they were kept as they were.` : ''}`
      );
    },
  };

  // Files and cloud mirror
  const handleUploadFiles = async (parentId: string | null, files: File[]) => {
    const form = new FormData();
    for (const f of files) form.append('files', f, f.name);
    if (parentId) form.append('parentId', parentId);
    form.append('updatedBy', currentUser.name);
    const res = await call(() => api<WithChanges>(`/api/projects/${pid}/files/upload`, { method: 'POST', form }));
    if (res) {
      const synced = activeProject.cloudMirror.provider !== 'none';
      const n = files.length;
      showNotice(`Uploaded ${n} file${n > 1 ? 's' : ''}${synced ? ' and queued the cloud mirror' : ''}`);
    }
  };

  const handleCreateFolder = async (parentId: string | null, name: string) => {
    await call(() => post<WithChanges>(`/api/projects/${pid}/folders`, { name, parentId, updatedBy: currentUser.name }));
  };

  const handleMoveFileToFolder = async (fileId: string, folderId: string | null) => {
    const res = await call(() => post<WithChanges>(`/api/files/${encodeURIComponent(fileId)}/move`, { parentId: folderId }));
    if (res) showNotice('Moved item');
  };

  const linkMirror = async (targetProjectId: string, folderUrl: string) => {
    const res = await call(() =>
      post<{ project: Project; error?: string } & WithChanges>(`/api/projects/${encodeURIComponent(targetProjectId)}/mirror`, { folderUrl })
    );
    if (!res) return;
    ws.apply([{ collection: 'projects', op: 'upsert', item: res.project }]);
    showNotice(res.error ? res.error : `Two-way mirror linked to ${res.project.cloudMirror.folderName || 'the cloud folder'}`);
  };

  const handleSyncCloudNow = async () => {
    const res = await call(() =>
      post<{ pulled: number; pushed: number; deletedLocal: number; error?: string } & WithChanges>(`/api/projects/${pid}/mirror/sync`, {})
    );
    if (res) showNotice(res.error ? res.error : `Synced: ${res.pulled} pulled, ${res.pushed} pushed`);
  };

  // Providers, connectors and import
  const connectProvider = async (key: ProviderKey, secret?: string) => {
    if (!live) throw new Error('Start the Strata server with npm run dev to connect accounts');
    let list = providers;
    if (!list.length) {
      list = (await api<{ providers: ProviderStatus[] }>('/api/auth/status')).providers;
      setProviders(list);
    }
    const status = list.find((p) => p.key === key);
    if (secret) {
      setProviders((await post<{ providers: ProviderStatus[] }>(`/api/auth/${key}/key`, { apiKey: secret })).providers);
    } else if (status?.cliDetected) {
      setProviders((await post<{ providers: ProviderStatus[] }>(`/api/auth/${key}/cli`, {})).providers);
    } else if (status?.oauthConfigured) {
      window.location.href = `/api/auth/${key}/start`;
      return;
    } else {
      throw new Error(`No ${status?.name ?? key} CLI session or OAuth app found. Add a key in the setup guide instead.`);
    }
    await Promise.all([ws.refreshRunners(), ws.reload()]);
  };

  const disconnectProvider = async (key: ProviderKey) => {
    if (!live) return;
    setProviders((await post<{ providers: ProviderStatus[] }>(`/api/auth/${key}/disconnect`, {})).providers);
    await Promise.all([ws.refreshRunners(), ws.reload()]);
  };

  const handleToggleConnector = async (id: string) => {
    const row = connectors.find((c) => c.id === id);
    if (!row) return;
    if (!live) {
      showNotice('Start the Strata server with npm run dev to connect services');
      return;
    }
    const provider = NATIVE_CONNECTORS[id];
    try {
      if (provider) {
        if (row.status === 'connected') {
          await disconnectProvider(provider);
          showNotice(`Disconnected ${row.name}`);
        } else {
          await connectProvider(provider);
        }
      } else if (row.kind === 'mcp') {
        await call(() => post<WithChanges>(`/api/connectors/${encodeURIComponent(id)}/refresh`, {}));
      }
    } catch (e) {
      showNotice((e as Error).message);
    }
  };

  const handleAddMcpUrl = async (url: string, token?: string) => {
    const res = await call(() =>
      post<{ connector: { name: string; status: string; detail: string } } & WithChanges>('/api/connectors/mcp', { url, token })
    );
    if (res) showNotice(res.connector.status === 'connected' ? `Added ${res.connector.name}` : res.connector.detail);
  };

  const handleRemoveConnector = async (id: string) => {
    await call(() => api<WithChanges>(`/api/connectors/${encodeURIComponent(id)}`, { method: 'DELETE' }));
  };

  const handleCompleteImport = async (input: { source: string; driveUrl: string; bundle: string }) => {
    if (!live) throw new Error('Start the Strata server with npm run dev to import a project');
    const res = await post<
      { project: Project; parsed: { decisions: number; openQuestions: number; activeTasks: number } } & WithChanges
    >('/api/projects/import', {
      source: input.source,
      driveUrl: input.driveUrl || undefined,
      bundle: input.bundle || undefined,
      author: currentUser.name,
    });
    ws.apply(res.changes);
    setProjectId(res.project.id);
    for (const c of res.changes ?? []) {
      if (c.op !== 'upsert') continue;
      if (c.collection === 'boards') setActiveBoardId(c.item.id);
      if (c.collection === 'threads') setActiveThreadId(c.item.id);
    }
    setActiveModule('blueprints');
    setSelectedItemId(undefined);
    const p = res.parsed;
    showNotice(
      `Imported ${res.project.name}. ${p.decisions} decisions, ${p.activeTasks} tasks and ${p.openQuestions} open questions migrated. Floorplan is scanning the codebase.`
    );
  };

  // Agents
  const handleSendMessage = async (
    threadId: string,
    text: string,
    runnerId: AgentModelId,
    dispatchTask: boolean,
    attachments?: ChatAttachment[]
  ): Promise<boolean> => {
    const res = await call(() =>
      post<{ taskId?: string } & WithChanges>(`/api/threads/${encodeURIComponent(threadId)}/messages`, {
        text,
        attachments,
        runnerId,
        model: selectedModelFor(runnerId),
        accountId: selectedAccountFor(runnerId),
        dispatch: dispatchTask,
        author,
      })
    );
    if (!res) return false;
    if (res.taskId) showNotice(`Dispatched ${runners[runnerId]?.name ?? 'agent'} on ${res.taskId}`);
    return true;
  };

  /** Switch the model/provider for the next message without triggering an automatic run. */
  const handleChangeThreadRunner = async (threadId: string, runnerId: AgentModelId) => {
    await call(() => api<WithChanges>(`/api/threads/${encodeURIComponent(threadId)}`, { method: 'PATCH', json: { runnerId } }));
  };

  /** Explicit quota handoff: switches runner and asks the new runner to continue where the limited one stopped. */
  const handleHandoffThread = async (threadId: string, runnerId: AgentModelId) => {
    const res = await call(() => post<WithChanges>(`/api/threads/${encodeURIComponent(threadId)}/handoff`, { runnerId }));
    if (res) showNotice(`Handed the thread to ${runners[runnerId]?.name ?? runnerId}`);
  };

  const handleCancelThreadMessage = async (threadId: string, messageId: string) => {
    const res = await call(() => post<WithChanges>(`/api/threads/${encodeURIComponent(threadId)}/cancel`, { messageId }));
    if (res) showNotice('Stopped agent run');
  };

  const handleAnswerQuestion = async (threadId: string, messageId: string, answer: string | { optionId?: string; text?: string }) => {
    const res = await call(() => inboxApi.answer(threadId, messageId, typeof answer === 'string' ? { optionId: answer } : answer, author));
    if (res) showNotice(`Answer recorded and sent to Context as a suggestion. ${outcomeText(res.resume) ?? ''}`.trim());
  };

  const handleCreateThread = async () => {
    const defaultRunner = activeDrawerThread?.runnerId ?? 'codex';
    const res = await call(() => post<{ thread: { id: string } } & WithChanges>('/api/threads', { projectId, runnerId: defaultRunner }));
    if (res) setActiveThreadId(res.thread.id);
  };

  const handleAskInDrawer = async (question: string, focus?: string) => {
    const res = await call(() =>
      post<{ threadId: string } & WithChanges>(`/api/projects/${pid}/ask`, {
        question,
        focus,
        threadId: activeDrawerThread?.id,
        author,
      })
    );
    if (res) {
      setActiveThreadId(res.threadId);
      setAgentDrawerOpen(true);
    }
  };

  // Context
  const handleUpdateContextDoc = (docId: string, patch: Partial<Pick<import('./types/strata').ContextDoc, 'title' | 'summary' | 'blocks'>>) => {
    setContextDocs((prev) =>
      prev.map((r) => (r.id === docId ? { ...r, ...patch, updatedAt: 'Just now', updatedBy: currentUser.name } : r))
    );
  };

  const handleResolveSuggestion = (docId: string, sugId: string, action: 'accepted' | 'rejected') => {
    setContextDocs((prev) =>
      prev.map((r) => {
        if (r.id !== docId) return r;
        const target = r.suggestions.find((s) => s.id === sugId);
        return {
          ...r,
          updatedAt: 'Just now',
          updatedBy: currentUser.name,
          blocks:
            action === 'accepted' && target ? [...r.blocks, { heading: 'Confirmed update', body: target.afterText }] : r.blocks,
          suggestions: r.suggestions.map((s) => (s.id === sugId ? { ...s, status: action } : s)),
        };
      })
    );
  };

  const handleAddComment = (docId: string, body: string) => {
    setContextDocs((prev) =>
      prev.map((r) =>
        r.id === docId
          ? {
              ...r,
              comments: [...r.comments, { id: `c-${Date.now()}`, author: currentUser.name, timestamp: 'Just now', body, resolved: false }],
            }
          : r
      )
    );
    // Notify any @mentioned teammate in Inbox.
    const matches = [...body.matchAll(/(?:^|[\s(])@([a-z0-9_-]{2,40})\b/gi)];
    const notified = new Set<string>();
    const newItems: InboxItem[] = [];
    for (const m of matches) {
      const tok = m[1].toLowerCase();
      const target = Object.values(members).find(
        (p) => p.id !== currentUser.id && (p.handle.toLowerCase().replace(/^@/, '') === tok || p.name.toLowerCase().split(/\s+/)[0] === tok)
      );
      if (target && !notified.has(target.id)) {
        notified.add(target.id);
        newItems.push({
          id: `ib-${Date.now()}-${target.id}`,
          projectId,
          recipientId: target.id,
          kind: 'mention',
          title: `${currentUser.name} mentioned you in Context`,
          body,
          contextId: docId,
          senderId: currentUser.id,
          senderName: currentUser.name,
          createdAt: Date.now(),
        });
      }
    }
    if (newItems.length) setInbox((prev) => [...newItems, ...prev]);
  };

  // Tasks
  const handleUpdateTaskStatus = (taskId: string, status: TaskStatus) => {
    setTasks((prev) => prev.map((w) => (w.id === taskId ? { ...w, status } : w)));
  };

  const handleUpdateTaskMeta = (
    taskId: string,
    patch: Partial<
      Pick<TaskItem, 'title' | 'description' | 'assigneeId' | 'dueDate' | 'reviewerId' | 'askBeforeResume' | 'sendTarget' | 'blockedBy' | 'autoRun'>
    >
  ) => {
    setTasks((prev) => prev.map((w) => (w.id === taskId ? { ...w, ...patch } : w)));
  };

  const handleToggleChecklistItem = (taskId: string, itemId: string) => {
    setTasks((prev) =>
      prev.map((w) =>
        w.id === taskId ? { ...w, checklist: w.checklist.map((c) => (c.id === itemId ? { ...c, done: !c.done } : c)) } : w
      )
    );
  };

  const handleAddChecklistItem = (taskId: string, text: string) => {
    setTasks((prev) =>
      prev.map((w) => (w.id === taskId ? { ...w, checklist: [...w.checklist, { id: `ck-${Date.now()}`, text, done: false }] } : w))
    );
  };

  const handleAddTaskComment = async (taskId: string, body: string, target: 'agent' | 'assignee' | 'none' = 'none') => {
    const res = await call(() => inboxApi.comment(taskId, body, target, author));
    if (!res) return;
    const said = outcomeText(res.agent);
    if (said) showNotice(said);
    else if (res.agent === 'no-agent') showNotice('Saved. No agent works on this task yet, so it was not sent to one.');
    else if (target === 'assignee') showNotice('Sent to the assignee');
  };

  const handleRequestChanges = async (taskId: string, note: string) => {
    const res = await call(() => inboxApi.requestChanges(taskId, note, author));
    if (res) showNotice(outcomeText(res.agent) ? `Changes requested. ${outcomeText(res.agent)}` : 'Changes requested');
  };

  const handleApproveTask = async (taskId: string): Promise<{ ok: boolean; error?: string }> => {
    try {
      const res = await inboxApi.approveTask(taskId, author);
      if (res?.changes?.length) ws.apply(res.changes);
      showNotice(res?.note || `Approved ${taskId} and merged`, undefined, 'success');
      return { ok: true };
    } catch (e) {
      const err = e as Error & { body?: { error?: string; changes?: Change[] } };
      if (err.body?.changes?.length) ws.apply(err.body.changes);
      const msg = err.body?.error || err.message || 'Could not approve task';
      showNotice(msg, undefined, 'error');
      return { ok: false, error: msg };
    }
  };

  const handleHeldRun = async (taskId: string, action: 'approve' | 'discard', prompt?: string) => {
    const res = await call(() => inboxApi.held(taskId, action, author, prompt));
    if (res) showNotice(action === 'discard' ? 'Dropped the waiting run' : (outcomeText(res.agent) ?? 'Approved'));
  };

  const handleCreateTask = (title: string, milestone: string, assigneeId: MemberId, dueDate?: string) => {
    if (live) {
      void call(() =>
        post<{ task: TaskItem } & WithChanges>('/api/tasks', {
          projectId,
          title,
          milestone,
          status: 'Ready',
          assigneeId,
          ...(dueDate ? { dueDate } : {}),
          description: 'Created on the Tasks board.',
          startWeek: 3,
          durationWeeks: 2,
        })
      );
      return;
    }
    const task: TaskItem = {
      id: nextTaskId(),
      projectId,
      title,
      milestone,
      status: 'Ready',
      assigneeId,
      dueDate,
      description: 'Created on the Tasks board.',
      checklist: [],
      comments: [],
      startWeek: 3,
      durationWeeks: 2,
    };
    setTasks((prev) => [task, ...prev]);
  };

  const handleDispatchTaskInChat = async (task: TaskItem, runnerId: AgentModelId) => {
    const existing = threads.find((t) => t.linkedTaskId === task.id);
    if (existing) {
      setActiveThreadId(existing.id);
      setActiveModule('agents');
      return;
    }
    const res = await call(() =>
      post<{ threadId: string } & WithChanges>(`/api/tasks/${encodeURIComponent(task.id)}/dispatch`, {
        runnerId,
        model: selectedModelFor(runnerId),
        accountId: selectedAccountFor(runnerId),
        author,
      })
    );
    if (res) {
      setActiveThreadId(res.threadId);
      setActiveModule('agents');
      const isLocal = runners[runnerId]?.available === false;
      showNotice(
        isLocal
          ? `Simulated local run for ${task.id} (no AI connected, no files changed)`
          : `${runners[runnerId]?.name ?? 'Agent'} started ${task.id} in an isolated worktree`
      );
    }
  };

  const handleSwitchTaskRunner = (taskId: string, runnerId: AgentModelId) => {
    const linked = threads.find((t) => t.linkedTaskId === taskId);
    if (linked && live) {
      void handleChangeThreadRunner(linked.id, runnerId);
      return;
    }
    setTasks((prev) =>
      prev.map((w) =>
        w.id === taskId ? { ...w, runnerId, handoffNote: w.handoffNote ? { ...w.handoffNote, switchedTo: runnerId } : undefined } : w
      )
    );
    showNotice(`Switched runner to ${runners[runnerId]?.name ?? runnerId}`);
  };

  const handleApprovePr = (taskId: string) => {
    setTasks((prev) =>
      prev.map((w) =>
        w.id === taskId && w.pr && !w.pr.approvedBy.includes(currentUserId)
          ? { ...w, pr: { ...w.pr, approvedBy: [...w.pr.approvedBy, currentUserId] } }
          : w
      )
    );
  };

  const handleMergePr = async (taskId: string) => {
    const res = await call(() => post<{ note: string } & WithChanges>(`/api/tasks/${encodeURIComponent(taskId)}/merge`, {}));
    if (res) showNotice(res.note);
  };

  // Feedback
  const handleUpdateFeedbackStatus = (id: string, status: FeedbackItem['status']) => {
    setFeedback((prev) => prev.map((f) => (f.id === id ? { ...f, status } : f)));
  };

  const handleCreateTaskFromFeedback = async (item: FeedbackItem) => {
    const res = await call(() =>
      post<{ taskId: string } & WithChanges>(`/api/feedback/${encodeURIComponent(item.id)}/create-task`, { assigneeId: currentUserId })
    );
    if (res) showNotice(`Created ${res.taskId} on the Tasks board`);
  };

  const handleAddFeedback = async (reporter: string, content: string) => {
    await call(() => post<WithChanges>('/api/feedback', { projectId, reporter, content }));
  };

  const markOnboarded = () => {
    if (!live) return;
    ws.setOnboardingComplete(true);
    post('/api/auth/onboarding', { complete: true }).catch(() => undefined);
  };

  /** Open the example canvas, only when someone asks for it. */
  const openExample = async () => {
    const res = await call(() => post<WithChanges & { project: Project }>('/api/example', {}));
    if (!res) return;
    ws.apply(res.changes);
    setProjectId(res.project.id);
    setActiveBoardId('brd-onb-main');
    setActiveModule('canvas');
  };

  /** End of onboarding: a named project with the idea as its first card. */
  const createFirstProject = async ({ name, idea, guide }: { name: string; idea: string; guide: boolean }) => {
    const res = await post<WithChanges & { project: Project; board: { id: string }; thread: { id: string } }>('/api/projects', { name });
    ws.apply(res.changes);
    setProjectId(res.project.id);
    setActiveBoardId(res.board.id);
    setActiveThreadId(res.thread.id);
    setActiveModule('canvas');
    markOnboarded();
    if (idea) {
      const gen = await post<WithChanges>(`/api/projects/${res.project.id}/canvas/generate`, { boardId: res.board.id, prompt: idea, kind: 'note', modelId: 'claude-opus', authorName: currentUser.name });
      ws.apply(gen.changes);
    }
    if (guide) setGuideAutoStart('canvas');
    await refreshSession?.();
  };

  const finishOnboarding = async (path: 'canvas' | 'import' | 'sample', enableGuide: boolean, driveUrl: string) => {
    setOnboardingOpen(false);
    markOnboarded();
    if (path === 'import') {
      setImportDriveUrl(driveUrl);
      setImportOpen(true);
      return;
    }
    let target: ProjectId = 'new-project';
    if (path === 'canvas') target = await startOnboardingDemo();
    else await openExample();
    if (enableGuide) setGuideAutoStart(path === 'canvas' ? 'canvas' : 'tasks');
    if (driveUrl && live) await linkMirror(target, driveUrl);
  };

  if (needsWelcome && ws.status !== 'loading') {
    return (
      <Welcome
        userName={signedIn?.name ?? ''}
        initialMode={session?.mode}
        modeLocked={session?.modeLocked}
        providers={providers}
        onConnect={connectProvider}
        onDisconnect={disconnectProvider}
        onFinish={createFirstProject}
        onImport={async () => {
          markOnboarded();
          await refreshSession?.();
          setImportOpen(true);
        }}
        onExample={async () => {
          markOnboarded();
          await openExample();
          await refreshSession?.();
        }}
      />
    );
  }

  if (!activeProject) {
    if (ws.status === 'loading') return <div className="h-screen w-screen bg-canvas text-muted flex items-center justify-center text-[13px]">Loading workspace</div>;
    return (
      <>
        <EmptyWorkspace
          name={currentUser?.name ?? ''}
          onNew={() => void startOnboardingDemo()}
          onImport={() => setImportOpen(true)}
          onExample={() => void openExample()}
        />
        {importOpen && (
          <Suspense fallback={null}>
            <ImportProjectModal
              open={importOpen}
              onClose={() => setImportOpen(false)}
              onCompleteImport={handleCompleteImport}
              loadPrompt={live ? () => api<{ prompt: string }>('/api/import/prompt').then((r) => r.prompt) : undefined}
              defaultDriveUrl={importDriveUrl}
            />
          </Suspense>
        )}
      </>
    );
  }

  return (
    <div className="h-screen w-screen flex overflow-hidden bg-canvas text-primary">
      {navOpen && <div className="md:hidden fixed inset-0 z-40 bg-black/50" onClick={() => setNavOpen(false)} />}
      <div
        className={`h-full shrink-0 max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-50 max-md:transition-transform ${navOpen ? '' : 'max-md:-translate-x-full'}`}
        onClick={(e) => {
          // Picking anything in the drawer closes it.
          if ((e.target as HTMLElement).closest('button')) setNavOpen(false);
        }}
      >
      <Sidebar
        projects={projects}
        activeProject={activeProject}
        onSelectProject={selectProject}
        onStartOnboardingDemo={() => setNewProjectOpen(true)}
        onOpenSetupGuide={() => {
          void refreshProviders();
          setOnboardingOpen(true);
        }}
        onOpenImportProject={() => setImportOpen(true)}
        onOpenConnectors={() => setConnectorsOpen(true)}
        activeModule={activeModule}
        onSelectModule={(mod) => {
          setReturnLink(null);
          setActiveModule(mod);
          setSelectedItemId(undefined);
          if (mod === 'agents' || mod === 'canvas') setAgentDrawerOpen(false);
        }}
        counts={counts}
        canvases={projBoards.map((b) => ({ id: b.id, name: b.name, state: boardState(b, canvasNodes) }))}
        activeCanvasId={activeBoard?.id}
        onSelectCanvas={(id) => {
          setActiveBoardId(id);
          setActiveModule('canvas');
        }}
        onNewCanvas={() => {
          setActiveModule('canvas');
          setTimeout(() => window.dispatchEvent(new Event(NEW_CANVAS_EVENT)), 0);
        }}
        onResetPlan={() => setResetOpen(true)}
        onDeleteProject={live && (!session?.user || session.user.role === 'owner') ? () => setDeleteOpen(true) : undefined}
        members={members}
        currentUser={currentUser}
        onSwitchUser={signedIn ? undefined : setCurrentUserId}
        onOpenShare={() => setShareOpen(true)}
        inbox={inboxCounts}
        onOpenInbox={() => setInboxOpen((v) => !v)}
        accessMode={session?.mode ?? 'local'}
        onSignOut={
          signedIn
            ? async () => {
                await accessApi.logout().catch(() => undefined);
                window.location.assign('/');
              }
            : undefined
        }
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
      />
      </div>

      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <TopBar
          project={activeProject}
          activeModule={activeModule}
          agentDrawerOpen={agentDrawerOpen}
          onToggleAgentDrawer={() => setAgentDrawerOpen((v) => !v)}
          onOpenCommand={() => setCommandOpen(true)}
          onStartOnboardingDemo={() => setNewProjectOpen(true)}
          onOpenImportProject={() => setImportOpen(true)}
          onRenameProject={(name) => void handleRenameProject(name)}
          onOpenNav={() => setNavOpen(true)}
          readOnly={session?.user?.role === 'viewer' || session?.user?.role === 'guest'}
          onSwitchToOngoing={() => {
            selectProject('teenyverse');
            setActiveModule('tasks');
          }}
        />


        {session?.secretsUnreadable && <SecretsBanner onOpenSettings={() => setShareOpen(true)} />}

        <div className="flex-1 flex min-h-0 overflow-hidden">
          <main className="flex-1 min-w-0 overflow-hidden">
            <Suspense fallback={VIEW_FALLBACK}>
            {activeModule === 'canvas' && activeBoard && (
              <CanvasView
                project={activeProject}
                boards={projBoards}
                activeBoard={activeBoard}
                onSelectBoard={setActiveBoardId}
                onCreateFeatureBoard={handleCreateFeatureBoard}
                nodes={projNodes}
                edges={projEdges}
                roomMessages={projRoomMessages}
                members={members}
                runners={runners}
                currentUser={currentUser}
                onMoveNode={handleMoveNode}
                onMoveNodes={handleMoveNodes}
                onResizeNode={handleResizeNode}
                onAddNode={handleAddNode}
                onAddFrame={handleAddFrame}
                onInsertTemplate={handleInsertTemplate}
                onUpdateNode={handleUpdateNode}
                onVoteNode={handleVoteNode}
                onCommentNode={handleCommentNode}
                onConnectNodes={handleConnectNodes}
                onDeleteEdge={handleDeleteEdge}
                onGenerateCanvasCard={handleGenerateCanvasCard}
                onSaveCardToFiles={handleSaveCardToFiles}
                onSendRoomMessage={handleSendRoomMessage}
                onCancelCanvasRun={handleCancelCanvasRun}
                onUploadChatFiles={handleUploadChatFiles}
                highlightTargetId={highlightCanvasTargetId}
                onClearCanvas={handleClearCanvas}
                onRestoreSampleCanvas={handleRestoreSampleCanvas}
                onDeleteRoomMessage={(id) => ws.setRoomMessages((prev) => prev.filter((m) => m.id !== id))}
                onUndo={() => stepHistory('undo')}
                onRedo={() => stepHistory('redo')}
                onCopyNode={(node, x, y) => {
                  const id = `node-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
                  editNodes((prev) => [...prev, { ...node, id, projectId, boardId: activeBoard.id, x, y, votes: 1, comments: [] }]);
                  return id;
                }}
                finalize={finalizeApi}
                projectTasks={projTasks}
                cursors={ws.cursors}
                onCursorMove={(x, y) => ws.sendCursor(x, y, currentUser.name)}
                here={ws.here}
                typingNames={ws.typing.filter((n) => n !== currentUser.name)}
                onTyping={ws.sendTyping}
                solo={(session?.mode ?? 'local') === 'local' || Object.keys(members).length < 2}
                onAddSuggestedCard={handleAddSuggestedCard}
                onDeleteNode={handleDeleteNode}
              />
            )}

            {activeModule === 'agents' && (
              <AgentsView
                threads={projThreads}
                activeThreadId={activeDrawerThread?.id || ''}
                onSelectThread={setActiveThreadId}
                onCreateThread={handleCreateThread}
                runners={runners}
                currentUser={currentUser}
                members={members}
                onSendMessage={handleSendMessage}
                onChangeThreadRunner={handleChangeThreadRunner}
                onHandoffThread={handleHandoffThread}
                onCancelMessage={handleCancelThreadMessage}
                onApplyChanges={(chs) => ws.apply(chs)}
                onAnswerQuestion={handleAnswerQuestion}
                onNavigate={navigate}
              />
            )}

            {activeModule === 'humans' && (
              <HumansView
                project={activeProject}
                channels={projChannels}
                members={members}
                runners={runners}
                currentUser={currentUser}
                selectedId={selectedItemId}
                onApplyChanges={ws.apply}
                onNavigate={navigate}
                onNotice={showNotice}
              />
            )}

            {activeModule === 'context' && (
              <ContextView
                docs={projContextDocs}
                selectedId={selectedItemId}
                members={members}
                currentUserId={currentUser.id}
                currentUserName={currentUser.name}
                live={live}
                tasks={projTasks}
                blueprints={projBps}
                canvasNodes={canvasNodes.filter((n) => n.projectId === projectId)}
                onNavigate={navigate}
                onUpdateDoc={handleUpdateContextDoc}
                onResolveSuggestion={handleResolveSuggestion}
                onAddComment={handleAddComment}
                exportHref={live ? (id) => `/api/context/${encodeURIComponent(id)}/export` : undefined}
                returnLink={
                  returnLink
                    ? {
                        label: returnLink.label,
                        onReturn: () => navigate(returnLink.module, returnLink.itemId),
                      }
                    : null
                }
              />
            )}

            {activeModule === 'blueprints' && (
              <BlueprintsView
                project={activeProject}
                blueprints={projBps}
                selectedId={selectedItemId}
                theme={theme}
                onAskAboutBlueprint={handleAskInDrawer}
                returnLink={
                  returnLink
                    ? {
                        label: returnLink.label,
                        onReturn: () => navigate(returnLink.module, returnLink.itemId),
                      }
                    : null
                }
              />
            )}

            {activeModule === 'tasks' && (
              <TasksView
                project={activeProject}
                tasks={projTasks}
                members={members}
                runners={runners}
                currentUser={currentUser}
                selectedId={selectedItemId}
                onUpdateStatus={handleUpdateTaskStatus}
                onUpdateTaskMeta={handleUpdateTaskMeta}
                onToggleChecklistItem={handleToggleChecklistItem}
                onAddChecklistItem={handleAddChecklistItem}
                onAddTaskComment={handleAddTaskComment}
                onRequestChanges={handleRequestChanges}
                onApproveTask={handleApproveTask}
                onApplyChanges={ws.apply}
                onHeldRun={handleHeldRun}
                isTeam={!!session && session.mode !== 'local'}
                onCreateTask={handleCreateTask}
                onDispatchInChat={handleDispatchTaskInChat}
                onSwitchRunner={handleSwitchTaskRunner}
                onApprovePr={handleApprovePr}
                onMergePr={handleMergePr}
                onNavigate={navigate}
                onSelectTask={setSelectedItemId}
              />
            )}

            {activeModule === 'files' && (
              <FilesView
                project={activeProject}
                files={projFiles}
                selectedId={selectedItemId}
                onUploadFiles={handleUploadFiles}
                onCreateFolder={handleCreateFolder}
                onMoveFileToFolder={handleMoveFileToFolder}
                onDeleteFile={(id) => void handleDeleteFile(id)}
                onRenameFile={handleRenameFile}
                onUpdateCloudMirror={(url) => void linkMirror(projectId, url)}
                onSyncNow={handleSyncCloudNow}
                onAskAboutFile={(file) =>
                  void handleAskInDrawer(`Read "${file.name}" from Files and summarize how it impacts our current Tasks.`, file.name)
                }
              />
            )}

            {activeModule === 'feedback' && (
              <FeedbackView
                feedback={projFeedback}
                themes={projThemes}
                onUpdateStatus={handleUpdateFeedbackStatus}
                onCreateTaskFromFeedback={handleCreateTaskFromFeedback}
                onAddFeedback={handleAddFeedback}
                onNavigate={navigate}
                reportingKey={reportingKey}
              />
            )}
            </Suspense>
          </main>

          {/* Persistent in-app Agent Chat Drawer */}
          {agentDrawerOpen && activeModule !== 'agents' && activeModule !== 'humans' && activeModule !== 'canvas' && activeDrawerThread && (
            <aside className="w-[400px] shrink-0 border-l border-hairline flex flex-col bg-canvas">
              <div className="h-10 px-4 border-b border-hairline flex items-center justify-between bg-surface/40">
                <span className="text-[12px] text-muted">Project agent</span>
                <button
                  type="button"
                  aria-label="Close project agent drawer"
                  onClick={() => setAgentDrawerOpen(false)}
                  className="text-muted hover:text-primary cursor-pointer"
                >
                  <X className="w-4 h-4" strokeWidth={1.5} />
                </button>
              </div>
              <div className="flex-1 min-h-0 flex">
                <Suspense fallback={VIEW_FALLBACK}>
                <AgentChatPane
                  thread={activeDrawerThread}
                  runners={runners}
                  currentUser={currentUser}
                  members={members}
                  compact
                  onSendMessage={handleSendMessage}
                  onChangeThreadRunner={handleChangeThreadRunner}
                  onHandoffThread={handleHandoffThread}
                  onCancelMessage={handleCancelThreadMessage}
                  onApplyChanges={(chs) => ws.apply(chs)}
                  onAnswerQuestion={handleAnswerQuestion}
                  onNavigate={navigate}
                />
                </Suspense>
              </div>
            </aside>
          )}
        </div>
      </div>

      {commandOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            open={commandOpen}
            onClose={() => setCommandOpen(false)}
            tasks={projTasks}
            files={projFiles}
            contextDocs={projContextDocs}
            blueprints={projBps}
            theme={theme}
            onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            onStartOnboarding={startOnboardingDemo}
            onOpenInbox={() => setInboxOpen(true)}
            onOpenSettings={() => setShareOpen(true)}
            onNavigate={navigate}
          />
        </Suspense>
      )}

      {connectorsOpen && (
        <Suspense fallback={null}>
          <ConnectorsModal
            open={connectorsOpen}
            onClose={() => setConnectorsOpen(false)}
            connectors={connectors}
            onToggleConnector={(id) => void handleToggleConnector(id)}
            onAddMcpUrl={(url, token) => void handleAddMcpUrl(url, token)}
            onRefreshConnector={(id) => void handleToggleConnector(id)}
            onRemoveConnector={(id) => void handleRemoveConnector(id)}
            onSaveComposioKey={async (apiKey) => {
              try {
                await post('/api/connectors/composio/key', { apiKey });
                await ws.reload();
                showNotice('Composio connected');
              } catch (e) {
                return (e as Error).message;
              }
            }}
            onRemoveComposioKey={async () => {
              await call(() => api<WithChanges>('/api/connectors/composio/key', { method: 'DELETE' }));
              await ws.reload();
            }}
          />
        </Suspense>
      )}

      {resetOpen && activeProject && (
        <ResetPlanModal
          projectId={activeProject.id}
          projectName={activeProject.name}
          onClose={() => setResetOpen(false)}
          onReset={async () => {
            const res = await post<WithChanges & { removed: { tasks: number } }>(`/api/projects/${activeProject.id}/reset-plan`, { confirm: true });
            ws.apply(res.changes);
            setActiveModule('canvas');
            showNotice(`Removed ${res.removed.tasks} tasks. Finalize a canvas to plan the project again.`);
          }}
        />
      )}

      {deleteOpen && activeProject && (
        <DeleteProjectModal
          projectId={activeProject.id}
          projectName={activeProject.name}
          onClose={() => setDeleteOpen(false)}
          onDelete={async () => {
            const name = activeProject.name;
            const res = await api<WithChanges>(`/api/projects/${activeProject.id}`, { method: 'DELETE', json: { confirm: true } });
            ws.apply(res.changes);
            showNotice(`Deleted ${name}`);
          }}
        />
      )}

      {importOpen && (
        <Suspense fallback={null}>
          <ImportProjectModal
            open={importOpen}
            onClose={() => setImportOpen(false)}
            onCompleteImport={handleCompleteImport}
            loadPrompt={live ? () => api<{ prompt: string }>('/api/import/prompt').then((r) => r.prompt) : undefined}
            defaultDriveUrl={importDriveUrl}
          />
        </Suspense>
      )}

      {onboardingOpen && (
        <Suspense fallback={null}>
          <OnboardingModal
            open={onboardingOpen}
            providers={providers}
            onConnect={connectProvider}
            onDisconnect={disconnectProvider}
            onFinishPath={(path, guide, driveUrl) => void finishOnboarding(path, guide, driveUrl)}
            onClose={() => {
              setOnboardingOpen(false);
              markOnboarded();
            }}
          />
        </Suspense>
      )}

      {inboxOpen && (
        <Suspense fallback={null}>
          <InboxPanel
            open={inboxOpen}
            items={myInbox}
            tasks={tasks}
            threads={threads}
            projects={projects}
            members={members}
            author={author}
            onClose={() => setInboxOpen(false)}
            onUpdate={updateInbox}
            onNotice={showNotice}
            onOpenTask={(pidTo, taskId) => {
              if (pidTo !== projectId) selectProject(pidTo);
              navigate('tasks', taskId);
              setInboxOpen(false);
            }}
            onOpenThread={(pidTo, threadId) => {
              if (pidTo !== projectId) selectProject(pidTo);
              setActiveThreadId(threadId);
              navigate('agents');
              setInboxOpen(false);
            }}
            onOpenChannel={(pidTo, channelId) => {
              if (pidTo !== projectId) selectProject(pidTo);
              navigate('humans', channelId);
              setInboxOpen(false);
            }}
            onApplyChanges={ws.apply}
            onOpenCanvas={(pidTo, boardId, targetId) => openCanvasTarget(pidTo, boardId, targetId)}
            onOpenContext={(pidTo, contextId) => {
              if (pidTo !== projectId) selectProject(pidTo);
              navigate('context', contextId);
              setInboxOpen(false);
            }}
          />
        </Suspense>
      )}

      {/* New Project Modal */}
      {newProjectOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Create new project"
          className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
          onClick={() => setNewProjectOpen(false)}
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const name = newProjectName.trim() || 'Untitled project';
              const idea = newProjectIdea.trim();
              setNewProjectOpen(false);
              setNewProjectName('');
              setNewProjectIdea('');
              await startOnboardingDemo(name, idea || undefined);
            }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[440px] rounded-[12px] bg-elevated border border-strong p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-medium text-primary">New project</h2>
              <button type="button" aria-label="Close new project modal" onClick={() => setNewProjectOpen(false)} className="text-muted hover:text-primary cursor-pointer">
                <X className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>
            <div className="space-y-2.5">
              <label className="block space-y-1">
                <span className="text-[12px] text-secondary">Project name</span>
                <input
                  autoFocus
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  placeholder="e.g. Field Notes"
                  className="w-full h-9 px-3 rounded-[8px] bg-canvas border border-hairline text-[13px] text-primary outline-none focus:border-strong"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[12px] text-secondary">Starting idea (optional)</span>
                <textarea
                  rows={3}
                  value={newProjectIdea}
                  onChange={(e) => setNewProjectIdea(e.target.value)}
                  placeholder="Describe what you're building in a sentence or two. Strata drops it on the canvas."
                  className="w-full p-3 rounded-[8px] bg-canvas border border-hairline text-[13px] text-primary outline-none focus:border-strong resize-none"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setNewProjectOpen(false)} className="h-8 px-3 rounded-[8px] text-[12px] text-secondary hover:text-primary cursor-pointer">
                Cancel
              </button>
              <button type="submit" className="h-8 px-3.5 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer">
                Create project
              </button>
            </div>
          </form>
        </div>
      )}

      {session && shareOpen && (
        <Suspense fallback={null}>
        <ShareModal
          open={shareOpen}
          session={session}
          onClose={() => setShareOpen(false)}
          projectPanel={
            <ProjectRepoPanel
              project={activeProject}
              isOwner={!session.user || session.user.role === 'owner'}
              githubProvider={providers.find((p) => p.key === 'github')}
              onApplyChanges={ws.apply}
              onOpenConnectors={() => {
                setShareOpen(false);
                setConnectorsOpen(true);
              }}
            />
          }
          agentsPanel={<InboxPrefsPanel isTeam={session.mode !== 'local'} />}
          emailPanel={<MailPanel isOwner={!session.user || session.user.role === 'owner'} ownerEmail={session.user?.email} />}
          accountsPanel={
            <AccountsPanel
              isTeam={session.mode !== 'local'}
              isOwner={!session.user || session.user.role === 'owner'}
              memberNames={Object.fromEntries(Object.values(members).map((m) => [m.id, m.name]))}
            />
          }
          onOpenAiSetup={() => {
            setShareOpen(false);
            setOnboardingOpen(true);
          }}
          onChanged={async () => {
            await refreshSession?.();
          }}
        />
        </Suspense>
      )}

      {notice && (
        <div
          role={noticeTone === 'error' ? 'alert' : 'status'}
          className={`fixed bottom-5 right-5 z-50 max-w-[440px] pl-3.5 pr-2 py-2.5 min-h-10 rounded-[10px] border text-[13px] flex items-center gap-2.5 shadow-2xl ${
            noticeTone === 'error'
              ? 'bg-red-950/95 border-red-500/80 text-red-50'
              : noticeTone === 'success'
                ? 'bg-emerald-950/95 border-emerald-500/70 text-emerald-50'
                : 'bg-elevated border-strong text-primary'
          }`}
        >
          {noticeTone === 'error' && <AlertCircle className="w-4 h-4 text-red-400 shrink-0" strokeWidth={2} />}
          {noticeTone === 'success' && <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" strokeWidth={2} />}
          <span className="leading-snug flex-1">{notice}</span>
          {noticeAction && (
            <button
              type="button"
              onClick={() => {
                noticeAction.run();
                setNotice(null);
                setNoticeAction(null);
              }}
              className="h-7 px-2.5 rounded-[6px] bg-white/10 hover:bg-white/20 text-[12px] font-medium cursor-pointer shrink-0"
            >
              {noticeAction.label}
            </button>
          )}
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => {
              setNotice(null);
              setNoticeAction(null);
            }}
            className="w-6 h-6 rounded-[6px] flex items-center justify-center opacity-70 hover:opacity-100 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" strokeWidth={1.75} />
          </button>
        </div>
      )}

      {!onboardingOpen && activeProject && (
        <AstroAssistant
          projectId={activeProject.id}
          boardId={activeBoard?.id}
          activeModule={activeModule}
          runners={runners}
          onApplyChanges={ws.apply}
        />
      )}

      {!onboardingOpen && (
        <Guide
          signals={{
            module: activeModule,
            nodes: projNodes.length,
            room: projRoomMessages.length,
            tasks: projTasks.length,
            agentMessages: projThreads.reduce((n, t) => n + t.messages.length, 0),
          }}
          onGoTo={(mod) => setActiveModule(mod)}
          autoStart={guideAutoStart}
          onAutoStarted={clearGuideAutoStart}
        />
      )}
    </div>
  );
}

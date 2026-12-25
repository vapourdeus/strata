import { PlanEditor } from '../canvas/PlanEditor';
import { VoiceButton } from '../canvas/VoiceButton';
import { ModelMenu } from '../ModelMenu';
import { MentionInput } from '../MentionInput';
import { MessageAttachments, PendingAttachments } from '../ChatAttachments';
import { confirmDialog } from '../../lib/confirm';
import { formatExactTime, formatRelativeTime, useRelativeTimeTick } from '../../lib/time';
import React, { useEffect, useRef, useState } from 'react';
import {
  Plus,
  ThumbsUp,
  MessageSquare,
  Link2,
  Mic,
  Trash2,
  ArrowUp,
  ArrowDown,
  X,
  RotateCcw,
  Eraser,
  Check,
  ChevronDown,
  Layout,
  Image as ImageIcon,
  StickyNote,
  FileText,
  PanelRight,
  FolderInput,
  Maximize2,
  Paperclip,
  Square,
  Reply,
  Unlink,
  Pencil,
  Frame,
  LayoutTemplate,
  AlignStartVertical,
  AlignStartHorizontal,
  AlignHorizontalSpaceAround,
  AlignVerticalSpaceAround,
  Copy,
} from 'lucide-react';
import { figmaCommand, fitView, stepZoom, zoomAt, type View } from '../../lib/keybinds';
import {
  alignNodes,
  computeAlignmentGuides,
  defaultNodeSize,
  distributeNodes,
  nodeRect,
  nodesInMarquee,
  nodesInsideFrame,
  normalizeRect,
  type GuideLine,
  type Rect,
} from '../../lib/canvasGeometry';
import { CANVAS_TEMPLATES, type CanvasTemplate } from '../../data/canvasTemplates';
import {
  AgentModelId,
  AgentRunner,
  AgentRunnerStatus,
  CanvasBoard,
  CanvasEdge,
  CanvasNode,
  CanvasNodeKind,
  CanvasRoomMessage,
  ChatAttachment,
  ClarifyQuestion,
  FinalizeBrief,
  FinalizePlan,
  PlanIssue,
  TaskItem,
  GeneratedFileFormat,
  Member,
  Project,
} from '../../types/strata';

interface CanvasViewProps {
  project: Project;
  boards: CanvasBoard[];
  activeBoard: CanvasBoard;
  onSelectBoard: (boardId: string) => void;
  onCreateFeatureBoard: (name: string) => void;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  roomMessages: CanvasRoomMessage[];
  members: Record<string, Member>;
  runners: Record<string, AgentRunner & Partial<AgentRunnerStatus>>;
  currentUser: Member;
  onMoveNode: (nodeId: string, x: number, y: number) => void;
  onMoveNodes?: (moves: { id: string; x: number; y: number }[], tag?: string) => void;
  onResizeNode?: (nodeId: string, width: number, height: number) => void;
  onAddNode: (title: string, note: string, kind?: CanvasNodeKind) => void;
  onAddFrame?: (rect: { x: number; y: number; width: number; height: number; title?: string }) => string;
  onInsertTemplate?: (nodes: CanvasNode[], edges: CanvasEdge[]) => void;
  onUpdateNode?: (nodeId: string, patch: Partial<Pick<CanvasNode, 'title' | 'note'>>) => void;
  onVoteNode: (nodeId: string) => void;
  onCommentNode: (nodeId: string, text: string, modelId?: AgentModelId) => void;
  onConnectNodes: (fromId: string, toId: string) => void;
  onDeleteEdge?: (edgeId: string) => void;
  onGenerateCanvasCard: (
    prompt: string,
    kind: CanvasNodeKind | undefined,
    modelId: AgentModelId,
    fileFormat?: GeneratedFileFormat,
    attachments?: ChatAttachment[]
  ) => Promise<'answered' | 'card' | undefined> | void;
  onSaveCardToFiles: (node: CanvasNode) => void;
  onSendRoomMessage: (
    text: string,
    askAi: boolean,
    modelId: AgentModelId,
    attachments?: ChatAttachment[],
    replyTo?: { id: string; senderName: string; text: string }
  ) => void;
  onCancelCanvasRun?: (target: { messageId?: string; nodeId?: string }) => void;
  onUploadChatFiles?: (files: File[]) => Promise<ChatAttachment[]>;
  highlightTargetId?: string;
  /** Solo: the AI answers every Room chat message. Team: only when asked. */
  solo: boolean;
  here: { clientId: string; name: string }[];
  typingNames: string[];
  onTyping: () => void;
  onAddSuggestedCard: (messageId: string) => void;
  onDeleteNode: (id: string) => void;
  onClearCanvas: () => void;
  onRestoreSampleCanvas: () => void;
  onDeleteRoomMessage: (messageId: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  /** Add a copy at x, y and return its id. */
  onCopyNode: (node: CanvasNode, x: number, y: number) => string;
  finalize: FinalizeApi;
  projectTasks: TaskItem[];
  cursors?: { clientId: string; name: string; x: number; y: number }[];
  onCursorMove?: (x: number, y: number) => void;
}

/** Opens the New canvas dialog from anywhere, such as the sidebar. */
export const NEW_CANVAS_EVENT = 'strata:new-canvas';

function pickPreferredRunner(runners: Record<string, AgentRunner & Partial<AgentRunnerStatus>>): AgentModelId {
  for (const id of ['claude-opus', 'codex', 'gemini'] as const) {
    if (runners[id]?.available) return id;
  }
  return 'claude-opus';
}

function parseCsvRows(text: string, maxRows = 200): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.replace(/\r$/, ''));
      if (row.some((v) => v.trim() !== '')) rows.push(row);
      if (rows.length >= maxRows) return rows;
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell || row.length) {
    row.push(cell.replace(/\r$/, ''));
    if (row.some((v) => v.trim() !== '')) rows.push(row);
  }
  return rows;
}

export type FinalizeAnswer = { question: string; answer: string };
export interface FinalizeApi {
  clarify: (modelId: AgentModelId) => Promise<{ questions: ClarifyQuestion[]; warnings?: string[]; mode?: 'setup' | 'add' | 'update'; isFeatureExpansion: boolean }>;
  brief: (modelId: AgentModelId, projectName: string, answers: FinalizeAnswer[]) => Promise<FinalizeBrief>;
  reviseBrief: (modelId: AgentModelId, brief: FinalizeBrief, instruction: string) => Promise<{ brief: FinalizeBrief; reply: string }>;
  plan: (modelId: AgentModelId, brief: FinalizeBrief) => Promise<{ plan: FinalizePlan; boardIds: string[] }>;
  revise: (modelId: AgentModelId, plan: FinalizePlan, instruction: string) => Promise<{ plan: FinalizePlan; reply: string }>;
  check: (modelId: AgentModelId, plan: FinalizePlan) => Promise<PlanIssue[]>;
  forge: (projectName: string, answers: FinalizeAnswer[], brief: FinalizeBrief, plan: FinalizePlan) => Promise<void>;
}

const AssetFrame: React.FC<{ url: string; title: string }> = ({ url, title }) => (
  <div className="rounded-[8px] bg-canvas border border-hairline overflow-hidden h-[132px] relative select-none">
    <iframe
      title={title}
      src={url}
      sandbox="allow-scripts"
      loading="lazy"
      className="absolute top-0 left-0 w-[400%] h-[400%] origin-top-left scale-[0.25] pointer-events-none border-0"
    />
  </div>
);

const GeneratingPreview: React.FC<{ label: string }> = ({ label }) => (
  <div className="rounded-[8px] bg-canvas border border-hairline p-2.5 space-y-2 select-none animate-pulse">
    <div className="text-[10px] font-mono text-muted">{label}</div>
    <div className="h-1.5 w-3/4 rounded bg-subtle" />
    <div className="h-1.5 w-full rounded bg-subtle/70" />
    <div className="h-1.5 w-2/3 rounded bg-subtle/70" />
  </div>
);

const WireframePreview: React.FC<{ variant?: CanvasNode['wireframeVariant']; title: string }> = ({
  variant,
  title,
}) => {
  if (variant === 'faction-map') {
    return (
      <div className="rounded-[8px] bg-canvas border border-hairline p-2.5 space-y-2 select-none">
        <div className="flex items-center justify-between text-[10px] font-mono text-muted">
          <span>map / ashen-reach</span>
          <span>3 factions</span>
        </div>
        <div className="grid grid-cols-12 gap-2 h-[84px]">
          <div className="col-span-8 rounded-[6px] bg-surface border border-hairline relative overflow-hidden p-2">
            <svg viewBox="0 0 180 76" className="w-full h-full">
              <path
                d="M 24 52 Q 70 18 118 38 T 162 24"
                fill="none"
                stroke="var(--border-strong)"
                strokeWidth="1.2"
                strokeDasharray="3 3"
              />
              <circle cx="28" cy="52" r="5" fill="var(--accent)" />
              <circle cx="96" cy="30" r="4" fill="var(--text-secondary)" />
              <circle cx="152" cy="28" r="4" fill="var(--text-muted)" />
              <text x="16" y="68" fill="var(--text-muted)" fontSize="8" fontFamily="var(--font-mono)">
                Salt Guild
              </text>
              <text x="82" y="18" fill="var(--text-muted)" fontSize="8" fontFamily="var(--font-mono)">
                Iron Ward
              </text>
            </svg>
          </div>
          <div className="col-span-4 rounded-[6px] bg-surface border border-hairline p-1.5 space-y-1.5">
            <div className="h-2 w-10 rounded bg-subtle" />
            <div className="h-1.5 w-full rounded bg-subtle/70" />
            <div className="h-1.5 w-4/5 rounded bg-subtle/70" />
            <div className="h-1.5 w-3/4 rounded bg-subtle/70" />
            <div className="h-1.5 w-full rounded bg-subtle/50" />
          </div>
        </div>
      </div>
    );
  }

  if (variant === 'arena-feed') {
    return (
      <div className="rounded-[8px] bg-canvas border border-hairline p-2.5 space-y-2 select-none">
        <div className="flex items-center justify-between text-[10px] font-mono text-muted">
          <span>feed / filter: scout-04</span>
          <span>tick 1420</span>
        </div>
        <div className="space-y-1.5">
          {[
            ['1418', 'Scout-04 traded 2 salt for cloak'],
            ['1419', 'Entered North Arena with Ally-09'],
            ['1420', 'Stunned at 1 HP (2 ticks left)'],
          ].map(([tick, line]) => (
            <div
              key={tick}
              className="flex items-center gap-2 px-2 py-1 rounded-[5px] bg-surface border border-hairline text-[10px]"
            >
              <span className="font-mono text-muted">{tick}</span>
              <span className="text-secondary truncate">{line}</span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-[8px] bg-canvas border border-hairline p-2.5 space-y-2 select-none">
      <div className="flex items-center justify-between text-[10px] font-mono text-muted">
        <span className="truncate">{title.toLowerCase().slice(0, 22)}</span>
        <span>html draft</span>
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        <div className="h-12 rounded-[6px] bg-surface border border-hairline p-1.5 space-y-1">
          <div className="h-1.5 w-8 rounded bg-subtle" />
          <div className="h-1.5 w-12 rounded bg-subtle/60" />
        </div>
        <div className="col-span-2 h-12 rounded-[6px] bg-surface border border-hairline p-1.5 space-y-1.5">
          <div className="flex items-center justify-between">
            <div className="h-1.5 w-16 rounded bg-subtle" />
            <div className="h-3 w-8 rounded bg-accent/40" />
          </div>
          <div className="h-1.5 w-full rounded bg-subtle/60" />
        </div>
      </div>
    </div>
  );
};

const VisualPreview: React.FC<{ title: string }> = ({ title }) => (
  <div className="rounded-[8px] bg-canvas border border-hairline p-2.5 space-y-1.5 select-none">
    <svg viewBox="0 0 220 82" className="w-full h-[82px]">
      <rect x="6" y="8" width="60" height="28" rx="6" fill="var(--bg-surface)" stroke="var(--border-strong)" strokeWidth="1" />
      <rect x="84" y="26" width="64" height="30" rx="6" fill="var(--bg-surface)" stroke="var(--accent)" strokeWidth="1.2" />
      <rect x="160" y="10" width="54" height="26" rx="6" fill="var(--bg-surface)" stroke="var(--border-strong)" strokeWidth="1" />
      <rect x="160" y="46" width="54" height="26" rx="6" fill="var(--bg-surface)" stroke="var(--border-strong)" strokeWidth="1" />
      <path d="M 66 22 C 75 22, 75 41, 84 41" fill="none" stroke="var(--text-muted)" strokeWidth="1.2" />
      <path d="M 148 36 C 154 36, 154 23, 160 23" fill="none" stroke="var(--text-muted)" strokeWidth="1.2" />
      <path d="M 148 46 C 154 46, 154 59, 160 59" fill="none" stroke="var(--text-muted)" strokeWidth="1.2" />
      <text x="16" y="25" fill="var(--text-secondary)" fontSize="8" fontFamily="var(--font-mono)">Input</text>
      <text x="95" y="44" fill="var(--text-primary)" fontSize="8" fontFamily="var(--font-mono)">Core</text>
      <text x="171" y="26" fill="var(--text-secondary)" fontSize="8" fontFamily="var(--font-mono)">View</text>
      <text x="171" y="62" fill="var(--text-secondary)" fontSize="8" fontFamily="var(--font-mono)">Sync</text>
    </svg>
    <div className="text-[10px] font-mono text-muted truncate">concept visual · {title.toLowerCase()}</div>
  </div>
);

const FileCardPreview: React.FC<{
  meta: NonNullable<CanvasNode['fileMeta']>;
  assetUrl?: string;
  onSave: () => void;
}> = ({ meta, assetUrl, onSave }) => (
  <div className="rounded-[8px] bg-canvas border border-hairline p-2.5 space-y-2 select-none">
    <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono">
      <span className="text-primary truncate">{meta.filename}</span>
      <span className="text-muted shrink-0">
        {meta.format} · {meta.sizeLabel}
      </span>
    </div>
    <p className="text-[11px] text-muted leading-relaxed line-clamp-2">{meta.excerpt}</p>
    {assetUrl && (
      <a
        href={assetUrl}
        target="_blank"
        rel="noreferrer"
        onClick={(e) => e.stopPropagation()}
        className="block text-[11px] text-secondary hover:text-primary underline underline-offset-2"
      >
        Open {meta.filename}
      </a>
    )}
    <button
      onClick={(e) => {
        e.stopPropagation();
        onSave();
      }}
      className="w-full h-7 rounded-[6px] bg-surface border border-hairline hover:border-strong flex items-center justify-center gap-1.5 text-[11px] text-secondary hover:text-primary cursor-pointer"
    >
      {meta.savedToFiles ? (
        <>
          <Check className="w-3 h-3" strokeWidth={1.5} />
          <span>Saved to Files</span>
        </>
      ) : (
        <>
          <FolderInput className="w-3 h-3" strokeWidth={1.5} />
          <span>Save to Files &amp; Drive</span>
        </>
      )}
    </button>
  </div>
);

export const CanvasView: React.FC<CanvasViewProps> = ({
  project,
  boards,
  activeBoard,
  onSelectBoard,
  onCreateFeatureBoard,
  nodes,
  edges,
  roomMessages,
  members,
  runners,
  currentUser,
  onMoveNode,
  onMoveNodes,
  onResizeNode,
  onAddNode,
  onAddFrame,
  onInsertTemplate,
  onUpdateNode,
  onVoteNode,
  onCommentNode,
  onConnectNodes,
  onDeleteEdge,
  onGenerateCanvasCard,
  onSaveCardToFiles,
  onSendRoomMessage,
  onCancelCanvasRun,
  onUploadChatFiles,
  highlightTargetId,
  onClearCanvas,
  onRestoreSampleCanvas,
  onDeleteRoomMessage,
  onCopyNode,
  onUndo,
  onRedo,
  finalize,
  projectTasks,
  solo,
  here,
  typingNames,
  onTyping,
  onAddSuggestedCard,
  onDeleteNode,
  cursors = [],
  onCursorMove,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [linkingFromId, setLinkingFromId] = useState<string | null>(null);
  // The pointerdown that finished a link is followed by a click; that click must not start a new link or open anything.
  const justLinkedRef = useRef(false);
  const [glowId, setGlowId] = useState<string | null>(null);
  const [replyingTo, setReplyingTo] = useState<{ id: string; senderName: string; text: string } | null>(null);
  const now = useRelativeTimeTick();
  // On narrow screens Room chat opens over the canvas, so it starts closed there.
  const [roomOpen, setRoomOpen] = useState(() => typeof window === 'undefined' || window.innerWidth >= 1024);
  const [roomWidth, setRoomWidth] = useState<number>(() => {
    const saved = Number(typeof window !== 'undefined' ? localStorage.getItem('strata.roomChatWidth') : 0);
    return Number.isFinite(saved) && saved >= 240 && saved <= 760 ? saved : 320;
  });
  const [resizingRoom, setResizingRoom] = useState(false);
  const [roomInput, setRoomInput] = useState('');
  const [roomAttachments, setRoomAttachments] = useState<ChatAttachment[]>([]);
  const [roomDragging, setRoomDragging] = useState(false);
  const [roomUploading, setRoomUploading] = useState(false);
  const roomFileRef = useRef<HTMLInputElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const [boardMenuOpen, setBoardMenuOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [newBoardOpen, setNewBoardOpen] = useState(false);
  const [newBoardName, setNewBoardName] = useState('');
  const [clearAsk, setClearAsk] = useState(false);
  useEffect(() => {
    const open = () => setNewBoardOpen(true);
    window.addEventListener(NEW_CANVAS_EVENT, open);
    return () => window.removeEventListener(NEW_CANVAS_EVENT, open);
  }, []);

  // Bottom generator composer state
  const [prompt, setPrompt] = useState('');
  const [promptAttachments, setPromptAttachments] = useState<ChatAttachment[]>([]);
  const [promptDragging, setPromptDragging] = useState(false);
  const [promptUploading, setPromptUploading] = useState(false);
  const promptFileRef = useRef<HTMLInputElement>(null);

  const handlePromptFiles = async (files: File[]) => {
    if (!files.length || !onUploadChatFiles) return;
    setPromptUploading(true);
    try {
      const uploaded = await onUploadChatFiles(files);
      if (uploaded.length) setPromptAttachments((prev) => [...prev, ...uploaded]);
    } finally {
      setPromptUploading(false);
    }
  };
  useEffect(() => {
    const el = promptRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [prompt]);

  const startRoomResize = (e: React.PointerEvent) => {
    e.preventDefault();
    setResizingRoom(true);
    const startX = e.clientX;
    const startW = roomWidth;
    let latestW = startW;
    const onMove = (ev: PointerEvent) => {
      const maxW = Math.min(760, Math.max(320, Math.floor(window.innerWidth * 0.65)));
      latestW = Math.max(240, Math.min(maxW, startW + (startX - ev.clientX)));
      setRoomWidth(latestW);
    };
    const onUp = () => {
      setResizingRoom(false);
      localStorage.setItem('strata.roomChatWidth', String(latestW));
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleRoomFiles = async (files: File[]) => {
    if (!files.length || !onUploadChatFiles) return;
    setRoomUploading(true);
    try {
      const uploaded = await onUploadChatFiles(files);
      if (uploaded.length) setRoomAttachments((prev) => [...prev, ...uploaded]);
    } finally {
      setRoomUploading(false);
    }
  };
  const roomScrollRef = useRef<HTMLDivElement>(null);
  const roomEndRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const prevRoomLenRef = useRef(roomMessages.length);
  const [scrolledUp, setScrolledUp] = useState(false);
  const [unreadBelow, setUnreadBelow] = useState(0);

  const scrollRoomToBottom = (smooth = false) => {
    const el = roomScrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    atBottomRef.current = true;
    setScrolledUp(false);
    setUnreadBelow(0);
  };

  const handleRoomScroll = () => {
    const el = roomScrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
    atBottomRef.current = nearBottom;
    setScrolledUp(!nearBottom);
    if (nearBottom) setUnreadBelow(0);
  };

  const jumpToTarget = (targetId: string) => {
    const isMsg = roomMessages.some((m) => m.id === targetId);
    const isNode = nodes.some((n) => n.id === targetId);
    if (isMsg) {
      setRoomOpen(true);
      setGlowId(targetId);
      requestAnimationFrame(() => {
        setTimeout(() => {
          const el = document.getElementById(`room-msg-${targetId}`);
          el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 60);
      });
    } else if (isNode) {
      setSelectedId(targetId);
      setGlowId(targetId);
    }
  };

  useEffect(() => {
    if (!glowId) return;
    const t = setTimeout(() => setGlowId(null), 3500);
    return () => clearTimeout(t);
  }, [glowId]);

  useEffect(() => {
    if (!highlightTargetId) return;
    jumpToTarget(highlightTargetId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightTargetId]);

  // Snap to bottom when switching boards or opening Room chat (unless jumping to a specific highlighted message).
  useEffect(() => {
    if (!roomOpen || highlightTargetId) return;
    prevRoomLenRef.current = roomMessages.length;
    requestAnimationFrame(() => scrollRoomToBottom(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBoard.id, roomOpen]);

  // WhatsApp-style smart scroll: only auto-scroll if already at the bottom; otherwise track unread count.
  const lastRoom = roomMessages[roomMessages.length - 1];
  useEffect(() => {
    const added = roomMessages.length - prevRoomLenRef.current;
    prevRoomLenRef.current = roomMessages.length;
    if (atBottomRef.current) {
      requestAnimationFrame(() => {
        const el = roomScrollRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      });
    } else if (added > 0) {
      setUnreadBelow((u) => u + added);
    }
  }, [roomMessages.length, lastRoom?.status]);
  const [genModel, setGenModel] = useState<AgentModelId>(() => pickPreferredRunner(runners));
  const userPickedGenModelRef = useRef(false);

  // Node feedback comment, inline edit & manual add modal
  const [commentText, setCommentText] = useState('');
  const [addingCard, setAddingCard] = useState(false);
  const [newCardTitle, setNewCardTitle] = useState('');
  const [newCardNote, setNewCardNote] = useState('');
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editNote, setEditNote] = useState('');
  const [expandedFileText, setExpandedFileText] = useState<string | null>(null);
  const [expandedFileLoading, setExpandedFileLoading] = useState(false);

  // 3-step Frontier Model Finalize flow
  const [finalizeOpen, setFinalizeOpen] = useState(false);
  const [finalizeStep, setFinalizeStep] = useState<'clarify' | 'brief' | 'milestones'>('clarify');
  const [plan, setPlan] = useState<FinalizePlan | null>(null);
  const [planBriefSig, setPlanBriefSig] = useState<string | null>(null);
  const [planBoards, setPlanBoards] = useState<string[]>([]);
  const [frontierModel, setFrontierModel] = useState<AgentModelId>(() => pickPreferredRunner(runners));

  // If runners finish loading asynchronously and the default model is unavailable, switch to the first connected one.
  useEffect(() => {
    if (userPickedGenModelRef.current) return;
    if (runners[genModel]?.available) return;
    const preferred = pickPreferredRunner(runners);
    if (preferred !== genModel && runners[preferred]?.available) {
      setGenModel(preferred);
    }
  }, [runners, genModel]);
  const [projectNameInput, setProjectNameInput] = useState(
    project.name
  );
  const [questions, setQuestions] = useState<ClarifyQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [customAnswers, setCustomAnswers] = useState<Record<string, string>>({});
  const [finalizeWarnings, setFinalizeWarnings] = useState<string[]>([]);
  const [brief, setBrief] = useState<FinalizeBrief | null>(null);
  const [briefChatInput, setBriefChatInput] = useState('');
  const [briefChatReply, setBriefChatReply] = useState<string | null>(null);
  const [finalizeBusy, setFinalizeBusy] = useState<string | null>(null);
  const [finalizeError, setFinalizeError] = useState<string | null>(null);
  const [serverFeature, setServerFeature] = useState<boolean | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);

  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [isPanning, setIsPanning] = useState(false);
  const [marqueeRect, setMarqueeRect] = useState<Rect | null>(null);
  const [activeGuides, setActiveGuides] = useState<GuideLine[]>([]);

  const dragRef = useRef<{
    id: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    shiftKey: boolean;
    group: { id: string; x: number; y: number }[];
    moved: boolean;
  } | null>(null);
  const panRef = useRef<{ startX: number; startY: number; origX: number; origY: number; moved: boolean } | null>(null);
  const marqueeRef = useRef<{ startWorldX: number; startWorldY: number } | null>(null);
  const resizeRef = useRef<{
    id: string;
    startX: number;
    startY: number;
    origW: number;
    origH: number;
  } | null>(null);

  const getNodeSize = (node: CanvasNode): { w: number; h: number } => {
    if (node.kind === 'frame') return defaultNodeSize(node);
    const el = surfaceRef.current?.querySelector<HTMLElement>(`[data-node-id="${node.id}"]`);
    if (el && el.offsetWidth > 0 && el.offsetHeight > 0) {
      return { w: el.offsetWidth, h: el.offsetHeight };
    }
    return defaultNodeSize(node);
  };

  const applyMoves = (moves: { id: string; x: number; y: number }[], tag?: string) => {
    if (onMoveNodes) {
      onMoveNodes(moves, tag);
    } else {
      for (const m of moves) onMoveNode(m.id, m.x, m.y);
    }
  };

  const createFrameAround = (targetNodes: CanvasNode[], title = 'Frame') => {
    if (!onAddFrame) {
      onAddNode(title, 'Group related cards inside this frame.', 'frame');
      return;
    }
    if (targetNodes.length > 0) {
      const rects = targetNodes.map((n) => nodeRect(n, getNodeSize));
      const padX = 28;
      const padTop = 52;
      const padBottom = 28;
      const minX = Math.min(...rects.map((r) => r.x)) - padX;
      const minY = Math.min(...rects.map((r) => r.y)) - padTop;
      const maxX = Math.max(...rects.map((r) => r.x + r.w)) + padX;
      const maxY = Math.max(...rects.map((r) => r.y + r.h)) + padBottom;
      const id = onAddFrame({
        x: Math.round(minX),
        y: Math.round(minY),
        width: Math.max(300, Math.round(maxX - minX)),
        height: Math.max(220, Math.round(maxY - minY)),
        title,
      });
      setSelectedId(id);
      setSelectedIds([id]);
      return;
    }
    const surface = surfaceRef.current;
    const cx = surface ? (surface.clientWidth / 2 - pan.x) / zoom - 240 : 120;
    const cy = surface ? (surface.clientHeight / 2 - pan.y) / zoom - 160 : 120;
    const id = onAddFrame({ x: Math.round(cx), y: Math.round(cy), width: 480, height: 320, title });
    setSelectedId(id);
    setSelectedIds([id]);
  };

  const insertTemplate = (tpl: CanvasTemplate) => {
    setTemplatesOpen(false);
    const surface = surfaceRef.current;
    const originX = nodes.length === 0 ? 80 : Math.round((surface ? (surface.clientWidth * 0.15 - pan.x) / zoom : 80));
    const originY = nodes.length === 0 ? 104 : Math.round((surface ? (surface.clientHeight * 0.18 - pan.y) / zoom : 104));
    const built = tpl.build({
      projectId: project.id,
      boardId: activeBoard.id,
      authorId: currentUser.id,
      originX,
      originY,
    });
    if (onInsertTemplate) {
      onInsertTemplate(built.nodes, built.edges);
    } else {
      for (const n of built.nodes) onAddNode(n.title, n.note, n.kind);
    }
    requestAnimationFrame(() => fit(built.nodes));
  };

  const selectedNode = nodes.find((n) => n.id === selectedId) || null;
  const expandedNode = nodes.find((n) => n.id === expandedId) || null;
  const isFeatureExpansion = serverFeature ?? (activeBoard.scope === 'feature' && !project.isOnboarding);
  const answerList = questions.map((q) => ({ question: q.question, answer: answers[q.id] ?? q.options[0] ?? '' }));
  const frontierIsLocal = runners[frontierModel]?.available === false;
  const frontierLabel = frontierIsLocal ? 'Local template (no AI connected)' : runners[frontierModel]?.name ?? 'The model';

  const startEditNode = (node: CanvasNode) => {
    setEditingNodeId(node.id);
    setEditTitle(node.title);
    setEditNote(node.note);
  };

  const cancelEditNode = () => {
    setEditingNodeId(null);
    setEditTitle('');
    setEditNote('');
  };

  const saveEditNode = () => {
    if (!editingNodeId || !onUpdateNode) return;
    const nextTitle = editTitle.trim();
    if (!nextTitle) return;
    onUpdateNode(editingNodeId, { title: nextTitle, note: editNote.trim() });
    cancelEditNode();
  };

  useEffect(() => {
    if (editingNodeId && editingNodeId !== selectedId && editingNodeId !== expandedId) {
      cancelEditNode();
    }
  }, [selectedId, expandedId, editingNodeId]);

  // Fetch plain-text/CSV/Markdown preview content when expanding a non-HTML/non-PDF file card.
  useEffect(() => {
    if (!expandedNode || expandedNode.kind !== 'file' || !expandedNode.assetUrl) {
      setExpandedFileText(null);
      setExpandedFileLoading(false);
      return;
    }
    const fmt = expandedNode.fileMeta?.format;
    const lowerUrl = expandedNode.assetUrl.toLowerCase();
    const isIframeNative = fmt === 'pdf' || fmt === 'html' || lowerUrl.endsWith('.pdf') || lowerUrl.endsWith('.html') || lowerUrl.endsWith('.htm');
    if (isIframeNative) {
      setExpandedFileText(null);
      setExpandedFileLoading(false);
      return;
    }
    const ctrl = new AbortController();
    setExpandedFileLoading(true);
    setExpandedFileText(null);
    fetch(expandedNode.assetUrl, { signal: ctrl.signal })
      .then((res) => (res.ok ? res.text() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((txt) => {
        if (!ctrl.signal.aborted) setExpandedFileText(txt);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setExpandedFileText(expandedNode.fileMeta?.excerpt ?? null);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setExpandedFileLoading(false);
      });
    return () => ctrl.abort();
  }, [expandedNode?.id, expandedNode?.kind, expandedNode?.assetUrl, expandedNode?.fileMeta?.format, expandedNode?.fileMeta?.excerpt]);

  useEffect(() => {
    setSelectedId(null);
    setSelectedIds([]);
    setSelectedEdgeId(null);
    setExpandedId(null);
    setLinkingFromId(null);
  }, [activeBoard.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (editingNodeId) cancelEditNode();
      else if (expandedId) setExpandedId(null);
      else if (finalizeOpen && !finalizeBusy) setFinalizeOpen(false);
      else if (newBoardOpen) setNewBoardOpen(false);
      else if (addingCard) setAddingCard(false);
      else if (selectedId || selectedIds.length) {
        setSelectedId(null);
        setSelectedIds([]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editingNodeId, expandedId, finalizeOpen, finalizeBusy, newBoardOpen, addingCard, selectedId, selectedIds.length]);

  const runFinalize = async (label: string, fn: () => Promise<void>) => {
    setFinalizeBusy(label);
    setFinalizeError(null);
    try {
      await fn();
    } catch (e) {
      setFinalizeError((e as Error).message);
    } finally {
      setFinalizeBusy(null);
    }
  };

  const loadQuestions = (modelId: AgentModelId) =>
    runFinalize(`${runners[modelId]?.name ?? 'The model'} is reading the canvas`, async () => {
      const res = await finalize.clarify(modelId);
      setQuestions(res.questions);
      setFinalizeWarnings(res.warnings ?? []);
      setServerFeature(res.isFeatureExpansion);
      setAnswers(Object.fromEntries(res.questions.map((q) => [q.id, q.options[0] ?? ''])));
      setCustomAnswers({});
      setBriefChatReply(null);
      setBriefChatInput('');
    });

  // Figma-style tools and shortcuts.
  const [tool, setTool] = useState<'move' | 'hand'>('move');
  const [spaceHeld, setSpaceHeld] = useState(false);
  const handMode = tool === 'hand' || spaceHeld;
  const clipboardRef = useRef<CanvasNode | null>(null);
  const deleteNode = (node: CanvasNode) => {
    onDeleteNode(node.id);
    setSelectedId(null);
  };

  const applyView = (v: View) => {
    setPan({ x: v.x, y: v.y });
    setZoom(v.zoom);
  };
  const zoomTo = (next: number) => {
    const r = surfaceRef.current?.getBoundingClientRect();
    applyView(zoomAt({ ...pan, zoom }, next, (r?.width ?? 0) / 2, (r?.height ?? 0) / 2));
  };
  const fit = (list: CanvasNode[]) => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const rects = list.map((n) => {
      const el = surface.querySelector<HTMLElement>(`[data-node-id="${n.id}"]`);
      return { x: n.x, y: n.y, w: el?.offsetWidth ?? 290, h: el?.offsetHeight ?? 200 };
    });
    applyView(fitView(rects, surface.clientWidth, surface.clientHeight));
  };

  useEffect(() => {
    const typing = (e: KeyboardEvent) =>
      !!(e.target as HTMLElement).closest('input, textarea, select, [contenteditable]') || !!document.querySelector('dialog[open], .fixed.inset-0');
    const onKey = (e: KeyboardEvent) => {
      if (typing(e)) return;
      if (e.code === 'Space') {
        if ((e.target as HTMLElement).closest('button')) return;
        e.preventDefault();
        setSpaceHeld(true);
        return;
      }
      const cmd = figmaCommand(e);
      if (!cmd) return;
      const node = nodes.find((n) => n.id === selectedId);
      const multi = selectedIds.length > 1 ? nodes.filter((n) => selectedIds.includes(n.id)) : node ? [node] : [];
      if (typeof cmd === 'object') {
        if (!multi.length) return;
        for (const n of multi) onMoveNode(n.id, n.x + cmd.nudge[0], n.y + cmd.nudge[1]);
      } else if (cmd === 'undo') onUndo();
      else if (cmd === 'redo') onRedo();
      else if (cmd === 'move' || cmd === 'hand') setTool(cmd);
      else if (cmd === 'zoomIn') zoomTo(stepZoom(zoom, 1));
      else if (cmd === 'zoomOut') zoomTo(stepZoom(zoom, -1));
      else if (cmd === 'zoom100') zoomTo(1);
      else if (cmd === 'zoomFit') fit(nodes);
      else if (cmd === 'zoomSelection') fit(multi.length ? multi : nodes);
      else if (cmd === 'text') setAddingCard(true);
      else if (cmd === 'deselect') {
        setSelectedId(null);
        setSelectedIds([]);
        setLinkingFromId(null);
        setTool('move');
      } else if (cmd === 'next' || cmd === 'previous') {
        if (!nodes.length) return;
        const at = nodes.findIndex((n) => n.id === selectedId);
        const to = nodes[at < 0 ? 0 : (at + (cmd === 'next' ? 1 : nodes.length - 1)) % nodes.length];
        setSelectedId(to.id);
        setSelectedIds([to.id]);
        fit([to]);
      } else if (cmd === 'paste') {
        const copied = clipboardRef.current;
        if (!copied) return;
        clipboardRef.current = { ...copied, x: copied.x + 24, y: copied.y + 24 };
        const id = onCopyNode(copied, copied.x + 24, copied.y + 24);
        setSelectedId(id);
        setSelectedIds([id]);
      } else {
        // The rest act on the selected card(s); leave the browser alone without one.
        if (!multi.length || (cmd === 'copy' && window.getSelection()?.toString())) return;
        if (cmd === 'delete') {
          if (multi.length > 1) {
            for (const n of multi) onDeleteNode(n.id);
            setSelectedId(null);
            setSelectedIds([]);
          } else if (node) {
            deleteNode(node);
            setSelectedIds([]);
          }
        } else if (!node) return;
        else if (cmd === 'comment') document.querySelector<HTMLElement>('[aria-label="Reply to card"]')?.focus();
        else if (cmd === 'duplicate') {
          const id = onCopyNode(node, node.x + 24, node.y + 24);
          setSelectedId(id);
          setSelectedIds([id]);
        } else {
          clipboardRef.current = node;
          if (cmd === 'cut') {
            onDeleteNode(node.id);
            setSelectedId(null);
            setSelectedIds([]);
          }
        }
      }
      e.preventDefault();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false);
    };
    const onBlur = () => setSpaceHeld(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  });

  // Wheel pans and Ctrl or Cmd plus wheel (or pinch) zooms at the pointer. Not React's onWheel:
  // that listener is passive, so the browser would zoom the whole page.
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('[data-no-canvas-zoom], aside, form, textarea, input, [role="dialog"]')) return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const r = surface.getBoundingClientRect();
        const factor = Math.exp(-Math.max(-50, Math.min(50, e.deltaY)) / 200);
        applyView(zoomAt({ ...pan, zoom }, zoom * factor, e.clientX - r.left, e.clientY - r.top));
      } else {
        const [dx, dy] = e.shiftKey && !e.deltaX ? [e.deltaY, 0] : [e.deltaX, e.deltaY];
        setPan((p) => ({ x: p.x - dx, y: p.y - dy }));
      }
    };
    surface.addEventListener('wheel', onWheel, { passive: false });
    return () => surface.removeEventListener('wheel', onWheel);
  });

  const handleCanvasPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return;
    if (e.button === 1) e.preventDefault();
    setBoardMenuOpen(false);
    setTemplatesOpen(false);

    // Shift+drag on empty canvas starts a marquee selection rectangle
    if (e.shiftKey && e.button === 0 && !handMode && surfaceRef.current) {
      const rect = surfaceRef.current.getBoundingClientRect();
      const worldX = (e.clientX - rect.left - pan.x) / zoom;
      const worldY = (e.clientY - rect.top - pan.y) / zoom;
      marqueeRef.current = { startWorldX: worldX, startWorldY: worldY };
      setMarqueeRect({ x: worldX, y: worldY, w: 0, h: 0 });
      return;
    }

    setIsPanning(true);
    panRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
      moved: false,
    };
  };

  const handleFrameResizeDown = (e: React.PointerEvent, frame: CanvasNode) => {
    e.stopPropagation();
    if (handMode || e.button !== 0) return;
    const size = defaultNodeSize(frame);
    resizeRef.current = {
      id: frame.id,
      startX: e.clientX,
      startY: e.clientY,
      origW: size.w,
      origH: size.h,
    };
  };

  const handlePointerDown = (e: React.PointerEvent, node: CanvasNode) => {
    justLinkedRef.current = false;
    if (handMode || e.button !== 0) return;
    // While linking, a click anywhere on the target card links it, including its text and buttons.
    if (linkingFromId) {
      e.stopPropagation();
      if (linkingFromId !== node.id) onConnectNodes(linkingFromId, node.id);
      setLinkingFromId(null);
      justLinkedRef.current = true;
      return;
    }
    if ((e.target as HTMLElement).closest('button, [data-selectable-text]')) return;
    e.stopPropagation();

    let activeGroup: { id: string; x: number; y: number }[];
    if (selectedIds.includes(node.id) && selectedIds.length > 1) {
      const byId = new Map<string, { id: string; x: number; y: number }>();
      for (const n of nodes) {
        if (selectedIds.includes(n.id)) {
          byId.set(n.id, { id: n.id, x: n.x, y: n.y });
          if (n.kind === 'frame') {
            for (const child of nodesInsideFrame(nodes, n, getNodeSize)) {
              byId.set(child.id, { id: child.id, x: child.x, y: child.y });
            }
          }
        }
      }
      activeGroup = Array.from(byId.values());
    } else if (node.kind === 'frame') {
      const inside = nodesInsideFrame(nodes, node, getNodeSize);
      activeGroup = [
        { id: node.id, x: node.x, y: node.y },
        ...inside.map((c) => ({ id: c.id, x: c.x, y: c.y })),
      ];
    } else {
      activeGroup = [{ id: node.id, x: node.x, y: node.y }];
    }

    dragRef.current = {
      id: node.id,
      startX: e.clientX,
      startY: e.clientY,
      origX: node.x,
      origY: node.y,
      shiftKey: e.shiftKey,
      group: activeGroup,
      moved: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (onCursorMove && surfaceRef.current) {
      const rect = surfaceRef.current.getBoundingClientRect();
      onCursorMove((e.clientX - rect.left - pan.x) / zoom, (e.clientY - rect.top - pan.y) / zoom);
    }

    if (resizeRef.current && onResizeNode) {
      const dx = (e.clientX - resizeRef.current.startX) / zoom;
      const dy = (e.clientY - resizeRef.current.startY) / zoom;
      const nextW = Math.max(240, Math.round(resizeRef.current.origW + dx));
      const nextH = Math.max(160, Math.round(resizeRef.current.origH + dy));
      onResizeNode(resizeRef.current.id, nextW, nextH);
      return;
    }

    if (marqueeRef.current && surfaceRef.current) {
      const rect = surfaceRef.current.getBoundingClientRect();
      const curWorldX = (e.clientX - rect.left - pan.x) / zoom;
      const curWorldY = (e.clientY - rect.top - pan.y) / zoom;
      const nextRect: Rect = {
        x: marqueeRef.current.startWorldX,
        y: marqueeRef.current.startWorldY,
        w: curWorldX - marqueeRef.current.startWorldX,
        h: curWorldY - marqueeRef.current.startWorldY,
      };
      setMarqueeRect(nextRect);
      const hits = nodesInMarquee(
        nodes.filter((n) => n.kind !== 'frame'),
        nextRect,
        getNodeSize
      );
      const ids = hits.map((n) => n.id);
      setSelectedIds(ids);
      setSelectedId(ids[ids.length - 1] ?? null);
      return;
    }

    if (dragRef.current) {
      const rawDx = e.clientX - dragRef.current.startX;
      const rawDy = e.clientY - dragRef.current.startY;
      if (Math.abs(rawDx) > 4 || Math.abs(rawDy) > 4) dragRef.current.moved = true;
      if (!dragRef.current.moved) return;
      let dx = rawDx / zoom;
      let dy = rawDy / zoom;

      const primary = nodes.find((n) => n.id === dragRef.current!.id);
      if (primary && !e.altKey) {
        const groupIds = new Set(dragRef.current.group.map((g) => g.id));
        const pSize = getNodeSize(primary);
        const movingRect: Rect = {
          x: dragRef.current.origX + dx,
          y: dragRef.current.origY + dy,
          w: pSize.w,
          h: pSize.h,
        };
        const otherRects = nodes
          .filter((n) => !groupIds.has(n.id))
          .map((n) => nodeRect(n, getNodeSize));
        const snap = computeAlignmentGuides(movingRect, otherRects, 6);
        dx += snap.dx;
        dy += snap.dy;
        setActiveGuides(snap.guides);
      } else if (activeGuides.length > 0) {
        setActiveGuides([]);
      }

      applyMoves(
        dragRef.current.group.map((item) => ({
          id: item.id,
          x: Math.round(item.x + dx),
          y: Math.round(item.y + dy),
        })),
        `move:${dragRef.current.id}`
      );
      return;
    }

    if (panRef.current) {
      const dx = e.clientX - panRef.current.startX;
      const dy = e.clientY - panRef.current.startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        panRef.current.moved = true;
      }
      setPan({ x: panRef.current.origX + dx, y: panRef.current.origY + dy });
    }
  };

  const handlePointerUp = () => {
    if (resizeRef.current) {
      resizeRef.current = null;
      return;
    }
    if (marqueeRef.current) {
      marqueeRef.current = null;
      setMarqueeRect(null);
      return;
    }
    if (activeGuides.length > 0) {
      setActiveGuides([]);
    }
    if (dragRef.current && !dragRef.current.moved) {
      const clickedId = dragRef.current.id;
      if (dragRef.current.shiftKey) {
        setSelectedIds((prev) => {
          const base = prev.length ? prev : selectedId ? [selectedId] : [];
          const next = base.includes(clickedId) ? base.filter((id) => id !== clickedId) : [...base, clickedId];
          setSelectedId(next[next.length - 1] ?? null);
          return next;
        });
      } else {
        setSelectedId(clickedId);
        setSelectedIds([clickedId]);
      }
    }
    if (panRef.current && !panRef.current.moved) {
      setSelectedId(null);
      setSelectedIds([]);
      setSelectedEdgeId(null);
      setLinkingFromId(null);
    }
    dragRef.current = null;
    panRef.current = null;
    setIsPanning(false);
  };

  const submitPrompt = async () => {
    const text = prompt.trim();
    if ((!text && !promptAttachments.length) || promptUploading) return;
    const atts = promptAttachments.length ? [...promptAttachments] : undefined;
    setPrompt('');
    setPromptAttachments([]);
    // Strata works out from the words whether this is a card (and which kind) or a question for chat.
    const out = await onGenerateCanvasCard(text, undefined, genModel, undefined, atts);
    if (out === 'answered') setRoomOpen(true);
  };

  const handlePromptSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitPrompt();
  };

  const sendRoom = () => {
    if (!roomInput.trim() && !roomAttachments.length) return;
    const text = roomInput.trim();
    const aiTag = text.match(/(?:^|\s)@(ai|claude|codex|gemini)\b/i)?.[1]?.toLowerCase();
    const taggedModel: AgentModelId | undefined =
      aiTag === 'claude' ? 'claude-opus' : aiTag === 'codex' ? 'codex' : aiTag === 'gemini' ? 'gemini' : undefined;
    const wantsAi = Boolean(aiTag);
    onSendRoomMessage(text, wantsAi, taggedModel ?? genModel, roomAttachments.length ? roomAttachments : undefined, replyingTo ?? undefined);
    setRoomInput('');
    setRoomAttachments([]);
    setReplyingTo(null);
    atBottomRef.current = true;
    setScrolledUp(false);
    setUnreadBelow(0);
    requestAnimationFrame(() => scrollRoomToBottom(true));
  };

  const handleRoomSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    sendRoom();
  };

  const handleAddIdeaSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCardTitle.trim()) return;
    onAddNode(newCardTitle.trim(), newCardNote.trim() || 'Added on the shared canvas.', 'note');
    setNewCardTitle('');
    setNewCardNote('');
    setAddingCard(false);
  };

  const handleCreateBoard = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBoardName.trim()) return;
    onCreateFeatureBoard(newBoardName.trim());
    setNewBoardName('');
    setNewBoardOpen(false);
  };

  const postComment = () => {
    if (!selectedNode || !commentText.trim()) return;
    onCommentNode(selectedNode.id, commentText.trim(), genModel);
    setCommentText('');
  };

  const handleCommentSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    postComment();
  };

  const openFinalizeFlow = () => {
    const chosenModel = genModel;
    setFrontierModel(chosenModel);
    setProjectNameInput(project.name);
    setFinalizeStep('clarify');
    setBrief(null);
    setQuestions([]);
    setServerFeature(null);
    setFinalizeOpen(true);
    void loadQuestions(chosenModel);
  };

  const groupedByMilestone = project.milestones.map((ms) => ({
    milestone: ms,
    items: nodes.filter((n) => n.milestone === ms),
  }));

  const starterPrompts = [
    { label: 'Write down what I want to build and who it is for', kind: 'note' as CanvasNodeKind },
    { label: 'Wireframe the main screen of my app', kind: 'wireframe' as CanvasNodeKind },
    { label: 'Draft a one-page product brief', kind: 'file' as CanvasNodeKind },
  ];

  return (
    <div className="h-full w-full flex overflow-hidden relative">
      {/* Main spatial dot-grid canvas (Obsidian-style pan & zoom) */}
      <div
        ref={surfaceRef}
        className={`@container flex-1 h-full relative overflow-hidden canvas-dots select-none ${
          isPanning ? 'cursor-grabbing' : handMode ? 'cursor-grab' : 'cursor-default'
        }`}
        style={{
          backgroundPosition: `${pan.x}px ${pan.y}px`,
          backgroundSize: `${20 * zoom}px ${20 * zoom}px`,
        }}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
      >
        {/* Top floating bar */}
        <div
          className="absolute top-4 left-5 right-5 z-20 flex items-center justify-between gap-2 max-md:flex-wrap max-md:items-start pointer-events-none"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center gap-2 pointer-events-auto flex-wrap relative">
            {/* Multi-canvas / Feature section switcher */}
            <button
              onClick={() => setBoardMenuOpen((v) => !v)}
              className="h-9 px-3 rounded-[8px] bg-surface border border-hairline hover:border-strong flex items-center gap-2 text-[12px] text-primary cursor-pointer whitespace-nowrap"
            >
              <span className="truncate max-w-[156px] font-medium">{activeBoard.name}</span>
              <ChevronDown className="w-3.5 h-3.5 text-muted shrink-0" strokeWidth={1.5} />
            </button>

            {boardMenuOpen && (
              <div className="absolute left-0 top-10 z-30 w-64 rounded-[10px] bg-elevated border border-strong p-1 space-y-0.5">
                {boards.map((b) => (
                  <button
                    key={b.id}
                    onClick={() => {
                      onSelectBoard(b.id);
                      setBoardMenuOpen(false);
                    }}
                    className="w-full h-8 px-2.5 rounded-[6px] hover-surface flex items-center justify-between text-left text-[12px] cursor-pointer"
                  >
                    <span className="text-primary truncate">{b.name}</span>
                    {b.id === activeBoard.id && <Check className="w-3.5 h-3.5 text-secondary shrink-0" strokeWidth={1.5} />}
                  </button>
                ))}
                <div className="border-t border-hairline my-1" />
                <button
                  onClick={() => {
                    setBoardMenuOpen(false);
                    setNewBoardOpen(true);
                  }}
                  className="w-full h-8 px-2.5 rounded-[6px] hover-surface flex items-center gap-1.5 text-left text-[12px] text-secondary hover:text-primary cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>New canvas</span>
                </button>
              </div>
            )}

            {/* Live synced presence */}
            <div className="h-9 px-3 rounded-[8px] bg-surface border border-hairline flex items-center gap-2">
              <div className="flex -space-x-1.5">
                {here.slice(0, 5).map((p) => (
                  <div
                    key={p.clientId}
                    title={`${p.name} is on this canvas`}
                    className="w-6 h-6 rounded-full bg-subtle border border-hairline flex items-center justify-center text-[10px] font-medium text-secondary"
                  >
                    {p.name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()}
                  </div>
                ))}
              </div>
              <span className="text-[12px] text-secondary tabular-nums">{here.length > 1 ? `${here.length} here` : 'Just you here'}</span>
            </div>

            <button
              data-guide="add-note"
              onClick={() => setAddingCard(true)}
              className="h-9 px-3 rounded-[8px] bg-surface border border-hairline hover:border-strong flex items-center gap-1.5 text-[12px] text-primary transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4 text-secondary" strokeWidth={1.5} />
              <span>Add card</span>
            </button>

            <button
              type="button"
              onClick={() => {
                const chosen = nodes.filter((n) => selectedIds.includes(n.id) && n.kind !== 'frame');
                createFrameAround(chosen, chosen.length > 0 ? 'Selection frame' : 'Frame');
              }}
              className="h-9 px-3 rounded-[8px] bg-surface border border-hairline hover:border-strong flex items-center gap-1.5 text-[12px] text-secondary hover:text-primary transition-colors cursor-pointer"
            >
              <Frame className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>{selectedIds.length > 0 ? 'Frame selection' : 'Frame'}</span>
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setTemplatesOpen((v) => !v);
                  setBoardMenuOpen(false);
                }}
                className={`h-9 px-3 rounded-[8px] border flex items-center gap-1.5 text-[12px] transition-colors cursor-pointer ${
                  templatesOpen
                    ? 'bg-selected border-strong text-primary'
                    : 'bg-surface border-hairline hover:border-strong text-secondary hover:text-primary'
                }`}
              >
                <LayoutTemplate className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>Templates</span>
              </button>

              {templatesOpen && (
                <div className="absolute left-0 top-10 z-30 w-72 rounded-[10px] bg-elevated border border-strong p-1.5 space-y-0.5 shadow-lg">
                  <div className="px-2.5 py-1.5 text-[11.5px] text-muted">Insert a starter layout</div>
                  {CANVAS_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => insertTemplate(tpl)}
                      className="w-full text-left px-2.5 py-2 rounded-[7px] hover-surface transition-colors cursor-pointer space-y-0.5"
                    >
                      <div className="text-[12.5px] font-medium text-primary">{tpl.name}</div>
                      <div className="text-[11.5px] text-muted leading-snug">{tpl.description}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {nodes.length > 0 ? (
              clearAsk ? (
                <div className="h-9 pl-3 pr-1 rounded-[8px] bg-surface border border-strong flex items-center gap-2 text-[12px] text-primary">
                  <span>Clear all {nodes.length} cards?</span>
                  <button
                    onClick={() => {
                      onClearCanvas();
                      setClearAsk(false);
                    }}
                    className="h-7 px-2.5 rounded-[6px] btn-primary text-[12px] font-medium cursor-pointer"
                  >
                    Clear
                  </button>
                  <button onClick={() => setClearAsk(false)} className="h-7 px-2 rounded-[6px] text-secondary hover:text-primary cursor-pointer">
                    Cancel
                  </button>
                </div>
              ) : (
              <button
                onClick={() => setClearAsk(true)}
                className="h-9 px-3 rounded-[8px] bg-surface border border-hairline hover:border-strong flex items-center gap-1.5 text-[12px] text-muted hover:text-primary transition-colors cursor-pointer"
              >
                <Eraser className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>Clear board</span>
              </button>
              )
            ) : null}

            {linkingFromId && (
              <div className="h-9 px-3 rounded-[8px] bg-accent-soft border border-strong flex items-center gap-2 text-[12px] text-primary">
                <span>Click another card to link</span>
                <button onClick={() => setLinkingFromId(null)} className="text-muted hover:text-primary cursor-pointer">
                  <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 pointer-events-auto shrink-0">
            <button
              data-guide="room"
              onClick={() => setRoomOpen((v) => !v)}
              className={`h-9 px-3 rounded-[8px] border flex items-center gap-1.5 text-[12px] whitespace-nowrap transition-colors cursor-pointer ${
                roomOpen
                  ? 'bg-selected border-strong text-primary'
                  : 'bg-surface border-hairline hover:border-strong text-secondary hover:text-primary'
              }`}
            >
              <PanelRight className="w-4 h-4 shrink-0" strokeWidth={1.5} />
              <span>Room chat</span>
              <span className="font-mono tabular-nums text-muted">{roomMessages.length}</span>
            </button>

            <button
              data-guide="finalize"
              onClick={openFinalizeFlow}
              disabled={nodes.length === 0}
              className="h-9 px-4 rounded-[8px] btn-primary text-[13px] font-medium whitespace-nowrap transition-colors cursor-pointer disabled:opacity-40"
            >
              Finalize design
            </button>
          </div>
        </div>

        {/* Empty state */}
        {nodes.length === 0 && (
          <div
            className="absolute inset-0 z-10 flex flex-col items-center justify-center px-6 pointer-events-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="max-w-[480px] text-center space-y-3 pointer-events-auto"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <h2 className="text-[20px] font-medium text-primary">Start with your idea</h2>
              <p className="text-[14px] text-secondary leading-relaxed">
                Type what you want to build in the bar below, or pick a starter. The AI drafts it as a card you can move, edit and discuss. Press the question mark at the bottom of the sidebar any time for a guided walkthrough.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-2" data-guide="starters">
                {starterPrompts.map((sp) => (
                  <button
                    key={sp.label}
                    onClick={() =>
                      onGenerateCanvasCard(sp.label, sp.kind, genModel, sp.kind === 'file' ? 'pdf' : undefined)
                    }
                    className="px-3 py-1.5 rounded-[8px] bg-surface border border-hairline hover:border-strong text-[12px] text-secondary hover:text-primary transition-colors cursor-pointer"
                  >
                    {sp.label}
                  </button>
                ))}
              </div>
              <div className="pt-3 border-t border-hairline space-y-2">
                <div className="text-[11.5px] text-muted">Or start from a board template</div>
                <div className="flex flex-wrap items-center justify-center gap-1.5">
                  {CANVAS_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => insertTemplate(tpl)}
                      className="h-8 px-3 rounded-[8px] bg-surface border border-hairline hover:border-strong text-[12px] text-primary flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <LayoutTemplate className="w-3.5 h-3.5 text-muted" strokeWidth={1.5} />
                      <span>{tpl.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Infinite Pan & Zoom World Layer */}
        <div
          className="absolute inset-0 origin-top-left"
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
        >
        {/* Frames rendered behind edges and cards */}
        {nodes
          .filter((n) => n.kind === 'frame')
          .map((frame) => {
            const isSelected = selectedId === frame.id || selectedIds.includes(frame.id);
            const size = defaultNodeSize(frame);
            const childCount = nodesInsideFrame(nodes, frame, getNodeSize).length;
            return (
              <div
                key={frame.id}
                data-node-id={frame.id}
                style={{
                  transform: `translate(${frame.x}px, ${frame.y}px)`,
                  width: `${size.w}px`,
                  height: `${size.h}px`,
                }}
                onPointerDown={(e) => handlePointerDown(e, frame)}
                onClick={(e) => e.stopPropagation()}
                className={`group absolute top-0 left-0 rounded-[12px] bg-surface/35 cursor-grab active:cursor-grabbing ${
                  isSelected
                    ? 'border-2 border-[var(--accent)]'
                    : 'border border-strong hover:border-strong'
                }`}
              >
                <div className="px-3.5 py-2 border-b border-hairline flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[12.5px] font-medium text-primary truncate">{frame.title}</span>
                    <span className="text-[11px] font-mono tabular-nums text-muted shrink-0">{childCount}</span>
                  </div>
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteNode(frame.id);
                      if (selectedId === frame.id) setSelectedId(null);
                      setSelectedIds((prev) => prev.filter((id) => id !== frame.id));
                    }}
                    title="Delete frame"
                    aria-label={`Delete ${frame.title}`}
                    className="w-5 h-5 rounded-[4px] flex items-center justify-center text-muted hover:text-primary hover-surface opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                  </button>
                </div>
                {onResizeNode && (
                  <div
                    role="separator"
                    aria-label={`Resize ${frame.title}`}
                    title="Drag to resize frame"
                    onPointerDown={(e) => handleFrameResizeDown(e, frame)}
                    className="absolute right-0 bottom-0 w-5 h-5 cursor-nwse-resize flex items-end justify-end p-1 text-muted hover:text-primary"
                  >
                    <svg width="10" height="10" viewBox="0 0 10 10" className="block">
                      <path d="M9 1 L1 9 M9 5 L5 9" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
                    </svg>
                  </div>
                )}
              </div>
            );
          })}

        {/* SVG Edges (click any link to highlight and delete) */}
        <svg className="absolute inset-0 w-full h-full pointer-events-none overflow-visible">
          {edges.map((edge) => {
            const from = nodes.find((n) => n.id === edge.from);
            const to = nodes.find((n) => n.id === edge.to);
            if (!from || !to) return null;
            const fromW = from.kind === 'note' ? 256 : 292;
            const x1 = from.x + fromW;
            const y1 = from.y + 64;
            const x2 = to.x;
            const y2 = to.y + 64;
            const midX = (x1 + x2) / 2;
            const d = `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`;
            const isEdgeSelected = selectedEdgeId === edge.id;
            return (
              <g key={edge.id}>
                <path
                  d={d}
                  fill="none"
                  stroke="transparent"
                  strokeWidth="16"
                  style={{ pointerEvents: 'stroke', cursor: 'pointer' }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedEdgeId(isEdgeSelected ? null : edge.id);
                    setSelectedId(null);
                  }}
                />
                <path
                  d={d}
                  fill="none"
                  stroke={isEdgeSelected ? 'var(--accent)' : 'var(--border-strong)'}
                  strokeWidth={isEdgeSelected ? '2.5' : '1.5'}
                  style={{ pointerEvents: 'none' }}
                />
              </g>
            );
          })}
        </svg>

        {/* Floating Delete link pill on selected edge midpoint */}
        {selectedEdgeId && (() => {
          const edge = edges.find((e) => e.id === selectedEdgeId);
          const from = edge ? nodes.find((n) => n.id === edge.from) : undefined;
          const to = edge ? nodes.find((n) => n.id === edge.to) : undefined;
          if (!edge || !from || !to) return null;
          const fromW = from.kind === 'note' ? 256 : 292;
          const mx = (from.x + fromW + to.x) / 2;
          const my = (from.y + 64 + to.y + 64) / 2;
          return (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onDeleteEdge?.(edge.id);
                setSelectedEdgeId(null);
              }}
              style={{ transform: `translate(${mx}px, ${my}px) translate(-50%, -50%)` }}
              className="absolute top-0 left-0 z-20 h-7 px-2.5 rounded-full bg-elevated border border-strong text-[11.5px] text-primary hover:border-red-500/70 hover:text-red-400 flex items-center gap-1 shadow-lg cursor-pointer"
            >
              <Unlink className="w-3 h-3" strokeWidth={1.6} />
              <span>Delete link</span>
            </button>
          );
        })()}

        {/* Spatial Cards (Notes + Wireframes + Visuals + Generated Files) */}
        {nodes.filter((n) => n.kind !== 'frame').map((node) => {
          const isSelected = selectedId === node.id || selectedIds.includes(node.id);
          const authorLabel =
            node.authorId === 'agent'
              ? runners[node.generatedByModel || 'claude-opus']?.name || 'Agent'
              : members[node.authorId]?.name || 'Teammate';
          const widthClass = node.kind === 'note' ? 'w-[256px]' : 'w-[292px]';

          return (
            <div
              key={node.id}
              data-guide="card"
              data-node-id={node.id}
              style={{ transform: `translate(${node.x}px, ${node.y}px)` }}
              onPointerDown={(e) => handlePointerDown(e, node)}
              onClickCapture={(e) => {
                if (!justLinkedRef.current) return;
                justLinkedRef.current = false;
                e.stopPropagation();
                e.preventDefault();
              }}
              onClick={(e) => e.stopPropagation()}
              className={`group absolute top-0 left-0 ${widthClass} rounded-[12px] bg-surface p-3.5 cursor-grab active:cursor-grabbing transition-all space-y-2.5 ${
                glowId === node.id
                  ? 'border-2 border-[var(--accent)] ring-4 ring-[var(--accent)]/35'
                  : isSelected
                    ? 'border-2 border-[var(--accent)]'
                    : 'border border-hairline hover:border-strong'
              }`}
            >
              <div className="flex items-center justify-between text-[11px] text-muted">
                <span>{authorLabel}</span>
                <span className="flex items-center gap-1.5">
                  <span className="capitalize">
                    {node.kind === 'file' && node.fileMeta ? node.fileMeta.format.toUpperCase() : node.kind === 'note' ? 'Card' : node.kind}
                  </span>
                  <button
                    data-guide="card-delete"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteNode(node.id);
                      if (selectedId === node.id) setSelectedId(null);
                    }}
                    title="Delete card"
                    aria-label={`Delete ${node.title}`}
                    className="w-5 h-5 -mr-1 rounded-[4px] flex items-center justify-center text-muted hover:text-primary hover-surface opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                  </button>
                </span>
              </div>

              <div
                data-selectable-text
                onClick={(e) => {
                  if (!window.getSelection()?.toString()) {
                    e.stopPropagation();
                    setSelectedId(node.id);
                  }
                }}
                className="text-[13.5px] font-medium text-primary leading-snug select-text cursor-text"
              >
                {node.title}
              </div>

              {node.status === 'generating' && node.kind !== 'note' && (
                <GeneratingPreview label={`Drafting ${node.kind === 'file' ? 'file' : node.kind}`} />
              )}

              {node.status === 'generating' && onCancelCanvasRun && (
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCancelCanvasRun({ nodeId: node.id });
                  }}
                  className="h-7 px-2.5 rounded-[6px] border border-red-500/50 bg-red-500/10 text-red-400 hover:bg-red-500/20 text-[11.5px] font-medium flex items-center gap-1.5 cursor-pointer"
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>Cancel run</span>
                </button>
              )}

              {node.status !== 'generating' && node.kind === 'wireframe' &&
                (node.assetUrl ? (
                  <AssetFrame url={node.assetUrl} title={node.title} />
                ) : (
                  <WireframePreview variant={node.wireframeVariant} title={node.title} />
                ))}

              {node.status !== 'generating' && node.kind === 'visual' &&
                (node.assetUrl ? (
                  <img
                    src={node.assetUrl}
                    alt={node.title}
                    draggable={false}
                    className="w-full h-[132px] object-contain rounded-[8px] bg-canvas border border-hairline select-none"
                  />
                ) : (
                  <VisualPreview title={node.title} />
                ))}

              {node.status !== 'generating' && node.kind === 'file' && node.fileMeta && (
                <FileCardPreview meta={node.fileMeta} assetUrl={node.assetUrl} onSave={() => onSaveCardToFiles(node)} />
              )}

              <p
                data-selectable-text
                onClick={(e) => {
                  if (!window.getSelection()?.toString()) {
                    e.stopPropagation();
                    setSelectedId(node.id);
                  }
                }}
                className="text-[12px] text-secondary leading-relaxed line-clamp-3 select-text cursor-text"
              >
                {node.status === 'generating' && node.kind === 'note' ? 'Drafting card' : node.note}
              </p>

              <div className="flex items-center justify-between pt-2 border-t border-hairline text-[12px] text-muted">
                <div className="flex items-center gap-3">
                  <button
                    onClick={() => onVoteNode(node.id)}
                    className="flex items-center gap-1 hover:text-primary transition-colors cursor-pointer tabular-nums"
                  >
                    <ThumbsUp className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>{node.votes}</span>
                  </button>
                  <button
                    onClick={() => setSelectedId(node.id)}
                    className="flex items-center gap-1 hover:text-primary transition-colors cursor-pointer tabular-nums"
                  >
                    <MessageSquare className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>{node.comments.length}</span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    aria-label={`Expand ${node.title}`}
                    title="Expand card & media"
                    onClick={(e) => {
                      e.stopPropagation();
                      setExpandedId(node.id);
                    }}
                    className="flex items-center gap-1 hover:text-primary transition-colors cursor-pointer"
                  >
                    <Maximize2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>Expand</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setLinkingFromId(node.id)}
                    className="flex items-center gap-1 hover:text-primary transition-colors cursor-pointer"
                  >
                    <Link2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>Link</span>
                  </button>
                </div>
              </div>
            </div>
          );
        })}

        {/* Alignment guides while dragging */}
        {activeGuides.length > 0 && (
          <svg className="absolute inset-0 w-full h-full pointer-events-none overflow-visible z-20">
            {activeGuides.map((g, i) =>
              g.orientation === 'vertical' ? (
                <line
                  key={`gv-${i}`}
                  x1={g.pos}
                  y1={g.start - 12}
                  x2={g.pos}
                  y2={g.end + 12}
                  stroke="var(--accent)"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                />
              ) : (
                <line
                  key={`gh-${i}`}
                  x1={g.start - 12}
                  y1={g.pos}
                  x2={g.end + 12}
                  y2={g.pos}
                  stroke="var(--accent)"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                />
              )
            )}
          </svg>
        )}

        {/* Shift+drag marquee selection rectangle */}
        {marqueeRect && (() => {
          const box = normalizeRect(marqueeRect);
          return (
            <div
              className="absolute top-0 left-0 pointer-events-none z-30 border border-[var(--accent)] bg-[var(--accent)]/10"
              style={{
                transform: `translate(${box.x}px, ${box.y}px)`,
                width: `${box.w}px`,
                height: `${box.h}px`,
              }}
            />
          );
        })()}

        {/* Teammate cursors */}
        {cursors.map((c) => (
          <div
            key={c.clientId}
            className="absolute top-0 left-0 pointer-events-none z-10 transition-transform duration-75"
            style={{ transform: `translate(${c.x}px, ${c.y}px)` }}
          >
            <svg width="14" height="14" viewBox="0 0 14 14" className="block">
              <path d="M1 1 L1 12 L4.5 8.5 L7 13 L9 12 L6.5 7.5 L11 7.5 Z" fill="var(--text-primary)" stroke="var(--bg-canvas)" strokeWidth="1" />
            </svg>
            <div className="ml-3 -mt-0.5 px-1.5 py-0.5 rounded-[4px] bg-elevated border border-strong text-[10.5px] text-primary whitespace-nowrap">
              {c.name}
            </div>
          </div>
        ))}
        </div>

        {/* Bulk multi-select floating toolbar */}
        {selectedIds.length >= 2 && (() => {
          const chosen = nodes.filter((n) => selectedIds.includes(n.id));
          if (chosen.length < 2) return null;
          return (
            <div
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              className="absolute top-16 left-1/2 -translate-x-1/2 z-30 h-9 px-1.5 rounded-[10px] bg-elevated border border-strong shadow-lg flex items-center gap-0.5 text-[12px]"
            >
              <span className="px-2 text-[11.5px] text-muted tabular-nums whitespace-nowrap">
                {chosen.length} selected
              </span>
              <span className="w-px h-4 bg-[var(--border-hairline)] mx-0.5" />
              <button
                type="button"
                title="Align left"
                aria-label="Align left"
                onClick={() => applyMoves(alignNodes(chosen, 'left', getNodeSize), 'align-left')}
                className="h-7 px-2 rounded-[6px] hover-surface text-secondary hover:text-primary flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <AlignStartVertical className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span className="hidden sm:inline">Left</span>
              </button>
              <button
                type="button"
                title="Align top"
                aria-label="Align top"
                onClick={() => applyMoves(alignNodes(chosen, 'top', getNodeSize), 'align-top')}
                className="h-7 px-2 rounded-[6px] hover-surface text-secondary hover:text-primary flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <AlignStartHorizontal className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span className="hidden sm:inline">Top</span>
              </button>
              <button
                type="button"
                title="Distribute horizontally"
                aria-label="Distribute horizontally"
                disabled={chosen.length < 3}
                onClick={() => applyMoves(distributeNodes(chosen, 'horizontal', getNodeSize), 'dist-h')}
                className="h-7 px-2 rounded-[6px] hover-surface text-secondary hover:text-primary flex items-center gap-1 cursor-pointer disabled:opacity-35 disabled:cursor-default whitespace-nowrap"
              >
                <AlignHorizontalSpaceAround className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span className="hidden md:inline">Dist H</span>
              </button>
              <button
                type="button"
                title="Distribute vertically"
                aria-label="Distribute vertically"
                disabled={chosen.length < 3}
                onClick={() => applyMoves(distributeNodes(chosen, 'vertical', getNodeSize), 'dist-v')}
                className="h-7 px-2 rounded-[6px] hover-surface text-secondary hover:text-primary flex items-center gap-1 cursor-pointer disabled:opacity-35 disabled:cursor-default whitespace-nowrap"
              >
                <AlignVerticalSpaceAround className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span className="hidden md:inline">Dist V</span>
              </button>
              <span className="w-px h-4 bg-[var(--border-hairline)] mx-0.5" />
              <button
                type="button"
                title="Frame selection"
                aria-label="Frame selection"
                onClick={() => createFrameAround(chosen.filter((n) => n.kind !== 'frame'), 'Selection frame')}
                className="h-7 px-2 rounded-[6px] hover-surface text-secondary hover:text-primary flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Frame className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span className="hidden sm:inline">Frame</span>
              </button>
              <button
                type="button"
                title="Duplicate selected"
                aria-label="Duplicate selected"
                onClick={() => {
                  const newIds = chosen.map((n) => onCopyNode(n, n.x + 24, n.y + 24));
                  setSelectedIds(newIds);
                  setSelectedId(newIds[newIds.length - 1] ?? null);
                }}
                className="h-7 px-2 rounded-[6px] hover-surface text-secondary hover:text-primary flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Copy className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span className="hidden sm:inline">Duplicate</span>
              </button>
              <button
                type="button"
                title="Delete selected"
                aria-label="Delete selected"
                onClick={() => {
                  for (const n of chosen) onDeleteNode(n.id);
                  setSelectedId(null);
                  setSelectedIds([]);
                }}
                className="h-7 px-2 rounded-[6px] hover-surface text-secondary hover:text-primary flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span className="hidden sm:inline">Delete</span>
              </button>
            </div>
          );
        })()}

        {/* Quiet Obsidian-style Zoom / Pan Reset Controls on the right, opposite Astro */}
        <div
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          className="absolute bottom-[122px] @min-[920px]:bottom-5 right-4 z-20 h-8 px-1 rounded-[8px] bg-surface border border-hairline flex items-center gap-0.5 text-[11.5px] font-mono tabular-nums text-secondary"
        >
          <button
            type="button"
            onClick={() => zoomTo(stepZoom(zoom, -1))}
            className="w-6 h-6 rounded-[5px] hover-surface hover:text-primary cursor-pointer"
            title="Zoom out"
          >
            -
          </button>
          <button
            type="button"
            onClick={() => zoomTo(1)}
            className="px-1.5 h-6 rounded-[5px] hover-surface hover:text-primary cursor-pointer"
            title="Zoom to 100% (Shift+0)"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => zoomTo(stepZoom(zoom, 1))}
            className="w-6 h-6 rounded-[5px] hover-surface hover:text-primary cursor-pointer"
            title="Zoom in"
          >
            +
          </button>
          <span className="w-px h-4 bg-[var(--border-hairline)] mx-0.5" />
          <button
            type="button"
            onClick={() => fit(nodes)}
            className="w-6 h-6 rounded-[5px] hover-surface hover:text-primary flex items-center justify-center cursor-pointer"
            title="Fit all (Shift+1)"
            aria-label="Fit all cards in view"
          >
            <Maximize2 className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        </div>

        {/* Floating Card Feedback Inspector — bounded height & scrollable so it never clips behind prompt bar */}
        {selectedNode && (
          <div
            data-no-canvas-zoom
            onWheel={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            className="absolute top-16 right-4 w-[310px] max-w-[calc(100%-32px)] max-h-[calc(100%-190px)] rounded-[12px] bg-elevated border border-strong z-30 flex flex-col overflow-hidden shadow-lg"
          >
            <div className="p-3.5 pb-2.5 border-b border-hairline flex items-start justify-between gap-2 shrink-0">
              <div className="min-w-0">
                <div className="text-[13.5px] font-medium text-primary leading-snug">{selectedNode.title}</div>
                {selectedNode.milestone && <div className="text-[11.5px] text-muted mt-0.5">{selectedNode.milestone}</div>}
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {onUpdateNode && (
                  <button
                    type="button"
                    aria-label="Edit card"
                    onClick={() => (editingNodeId === selectedNode.id ? cancelEditNode() : startEditNode(selectedNode))}
                    title="Edit card title and note"
                    className={`w-6 h-6 rounded-[6px] flex items-center justify-center hover-surface cursor-pointer ${
                      editingNodeId === selectedNode.id ? 'text-primary bg-subtle' : 'text-muted hover:text-primary'
                    }`}
                  >
                    <Pencil className="w-3.5 h-3.5" strokeWidth={1.5} />
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Expand card full screen"
                  onClick={() => setExpandedId(selectedNode.id)}
                  title="Expand full view"
                  className="w-6 h-6 rounded-[6px] flex items-center justify-center text-muted hover:text-primary hover-surface cursor-pointer"
                >
                  <Maximize2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
                <button
                  type="button"
                  aria-label="Delete card"
                  onClick={() => {
                    onDeleteNode(selectedNode.id);
                    setSelectedId(null);
                  }}
                  title="Delete card (Delete key)"
                  className="w-6 h-6 rounded-[6px] flex items-center justify-center text-muted hover:text-primary hover-surface cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" strokeWidth={1.5} />
                </button>
                <button
                  type="button"
                  aria-label="Close card inspector"
                  onClick={() => setSelectedId(null)}
                  className="w-6 h-6 flex items-center justify-center text-muted hover:text-primary cursor-pointer"
                >
                  <X className="w-4 h-4" strokeWidth={1.5} />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3.5 space-y-3 min-h-0">
              {selectedNode.assetUrl && selectedNode.kind === 'visual' && (
                <button
                  type="button"
                  onClick={() => setExpandedId(selectedNode.id)}
                  className="w-full block rounded-[8px] overflow-hidden border border-hairline hover:border-strong cursor-pointer"
                  title="Click to expand image"
                >
                  <img src={selectedNode.assetUrl} alt={selectedNode.title} className="w-full max-h-[160px] object-contain bg-canvas" />
                </button>
              )}

              {selectedNode.assetUrl && selectedNode.kind === 'wireframe' && (
                <button
                  type="button"
                  onClick={() => setExpandedId(selectedNode.id)}
                  className="w-full h-8 px-3 rounded-[8px] bg-surface border border-hairline hover:border-strong flex items-center justify-center gap-1.5 text-[12px] text-primary cursor-pointer"
                >
                  <Maximize2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>Open full-size wireframe</span>
                </button>
              )}

              {editingNodeId === selectedNode.id ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    saveEditNode();
                  }}
                  className="space-y-2"
                >
                  <input
                    autoFocus
                    aria-label="Card title"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    className="w-full h-8 px-2.5 rounded-[7px] bg-canvas border border-hairline text-[12.5px] font-medium text-primary outline-none focus:border-strong"
                  />
                  <textarea
                    aria-label="Card note"
                    value={editNote}
                    onChange={(e) => setEditNote(e.target.value)}
                    rows={5}
                    className="w-full p-2.5 rounded-[7px] bg-canvas border border-hairline text-[12.5px] text-primary leading-relaxed outline-none focus:border-strong resize-y"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={cancelEditNode}
                      className="h-7 px-2.5 rounded-[6px] text-[12px] text-secondary hover:text-primary cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={!editTitle.trim()}
                      className="h-7 px-3 rounded-[6px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40"
                    >
                      Save
                    </button>
                  </div>
                </form>
              ) : (
                <p className="text-[12.5px] text-secondary leading-relaxed whitespace-pre-wrap">{selectedNode.note}</p>
              )}

              <div className="border-t border-hairline pt-3 space-y-2">
                <div className="text-[12px] text-muted">Feedback</div>
                {selectedNode.comments.length === 0 ? (
                  <div className="text-[12px] text-muted">No comments yet</div>
                ) : (
                  <div className="space-y-2">
                    {selectedNode.comments.map((c) => (
                      <div key={c.id} className="p-2.5 rounded-[8px] bg-surface border border-hairline text-[12px]">
                        <div className="font-medium text-primary">{c.authorName}</div>
                        <div className="text-secondary mt-0.5 whitespace-pre-wrap break-words">{c.text}</div>
                        <MessageAttachments items={c.attachments} projectId={project.id} />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <form onSubmit={handleCommentSubmit} className="p-3 border-t border-hairline flex items-end gap-1.5 shrink-0 bg-elevated">
              <MentionInput
                multiline
                value={commentText}
                onChange={setCommentText}
                onSubmit={postComment}
                members={members}
                runners={runners}
                currentUserId={currentUser.id}
                includeAi
                ariaLabel="Reply to card"
                placeholder={`Reply as ${currentUser.name} (@ to tag teammate or AI)`}
                className="w-full min-h-8 max-h-[140px] px-2.5 py-1.5 rounded-[8px] bg-canvas border border-hairline text-[12px] text-primary placeholder:text-muted outline-none focus:border-strong"
              />
              <button
                type="submit"
                disabled={!commentText.trim()}
                className="h-8 px-2.5 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer shrink-0 disabled:opacity-35"
              >
                Post
              </button>
            </form>
          </div>
        )}

        {/* Bottom Generation Composer with Note / Wireframe / Visual / File (PDF/TXT/MD/CSV) + Media Attach + Model Picker */}
        <div
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          className="absolute bottom-5 left-1/2 -translate-x-1/2 w-full max-w-[660px] px-4 z-20"
        >
          <form
            data-guide="prompt"
            onSubmit={handlePromptSubmit}
            onDragOver={(e) => {
              if (e.dataTransfer?.types.includes('Files')) {
                e.preventDefault();
                e.stopPropagation();
                setPromptDragging(true);
              }
            }}
            onDragLeave={(e) => {
              if (e.currentTarget === e.target) setPromptDragging(false);
            }}
            onDrop={(e) => {
              if (!e.dataTransfer?.files?.length) return;
              e.preventDefault();
              e.stopPropagation();
              setPromptDragging(false);
              void handlePromptFiles(Array.from(e.dataTransfer.files));
            }}
            className={`relative rounded-[14px] bg-elevated border p-2.5 space-y-2 transition-colors ${
              promptDragging ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]' : 'border-strong'
            }`}
          >
            {promptDragging && (
              <div className="pointer-events-none absolute inset-1.5 z-10 rounded-[10px] border border-dashed border-[var(--accent)] bg-elevated/95 flex items-center justify-center text-[12.5px] font-medium text-primary">
                Drop images, PDFs or files to attach
              </div>
            )}
            <PendingAttachments
              items={promptAttachments}
              onRemove={(id) => setPromptAttachments((prev) => prev.filter((a) => a.id !== id))}
            />
            <input
              ref={promptFileRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? []);
                e.target.value = '';
                if (picked.length) void handlePromptFiles(picked);
              }}
            />
            <div className="flex items-end gap-2">
              {onUploadChatFiles && (
                <button
                  type="button"
                  disabled={promptUploading}
                  aria-label="Attach media or file to canvas prompt"
                  title="Attach image, PDF or file (or drag & drop)"
                  onClick={() => promptFileRef.current?.click()}
                  className="w-8 h-8 rounded-[8px] border border-hairline text-muted hover:text-primary hover:border-strong flex items-center justify-center cursor-pointer shrink-0 disabled:opacity-40"
                >
                  <Paperclip className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              )}
              <div className="pb-0.5">
                <VoiceButton onText={(text) => setPrompt((p) => (p ? `${p}\n${text}` : text))} />
              </div>
              <textarea
                ref={promptRef}
                rows={1}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onPaste={(e) => {
                  const files = Array.from(e.clipboardData?.files ?? []);
                  if (files.length && onUploadChatFiles) {
                    e.preventDefault();
                    void handlePromptFiles(files);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void submitPrompt();
                  }
                }}
                placeholder="Describe a card, ask a question, or drop files (Shift+Enter for new line)"
                className="flex-1 bg-transparent text-[13px] text-primary placeholder:text-muted outline-none resize-none overflow-y-auto leading-relaxed py-1 max-h-[200px]"
              />
              <button
                type="submit"
                disabled={(!prompt.trim() && !promptAttachments.length) || promptUploading}
                aria-label="Send prompt"
                className="w-8 h-8 rounded-[8px] btn-primary flex items-center justify-center transition-colors cursor-pointer disabled:opacity-35 shrink-0"
              >
                <ArrowUp className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>

            <div className="flex items-center justify-between pt-1.5 border-t border-hairline relative flex-wrap gap-2">
              <span className="text-[11.5px] text-muted px-1" data-guide="kinds">
                {promptUploading
                  ? 'Uploading attachment...'
                  : 'Say what you want: a note, a wireframe, a visual or a PDF. Questions get an answer in Room chat.'}
              </span>
              <ModelMenu
                value={genModel}
                onChange={(m) => {
                  userPickedGenModelRef.current = true;
                  setGenModel(m);
                }}
                runners={runners}
                dataGuide="model"
              />
            </div>
          </form>
        </div>
      </div>

      {/* Shared Canvas Group Chat Sidebar (resizable left edge + drag-and-drop media) */}
      {roomOpen && (
        <aside
          style={{ width: typeof window !== 'undefined' && window.innerWidth >= 1024 ? roomWidth : undefined }}
          onDragOver={(e) => {
            if (e.dataTransfer?.types.includes('Files')) {
              e.preventDefault();
              setRoomDragging(true);
            }
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setRoomDragging(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setRoomDragging(false);
            const dropped = Array.from(e.dataTransfer?.files ?? []);
            if (dropped.length) void handleRoomFiles(dropped);
          }}
          className="relative w-[320px] shrink-0 border-l border-hairline bg-surface/50 flex flex-col max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-30 max-lg:bg-elevated max-lg:max-w-full"
        >
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize room chat"
            title="Drag to resize chat"
            onPointerDown={startRoomResize}
            className={`hidden lg:flex items-center justify-center absolute -left-1.5 top-0 bottom-0 w-3 cursor-col-resize z-30 group ${
              resizingRoom ? 'bg-[var(--accent)]/20' : ''
            }`}
          >
            <div
              className={`w-[3px] h-10 rounded-full transition-colors ${
                resizingRoom ? 'bg-[var(--accent)]' : 'bg-transparent group-hover:bg-[var(--accent)]/70'
              }`}
            />
          </div>
          {roomDragging && (
            <div className="absolute inset-2 z-40 rounded-[12px] border-2 border-dashed border-[var(--accent)] bg-elevated/90 flex items-center justify-center pointer-events-none">
              <div className="text-center space-y-1">
                <Paperclip className="w-5 h-5 mx-auto text-[var(--accent)]" strokeWidth={1.5} />
                <div className="text-[13px] font-medium text-primary">Drop media or files to send in chat</div>
              </div>
            </div>
          )}
          <div className="h-11 px-4 border-b border-hairline flex items-center justify-between shrink-0">
            <span className="text-[13px] font-medium text-primary">Room chat</span>
            <span className="text-[11.5px] text-muted truncate">{solo ? `You and ${runners[genModel]?.name}` : `Team and ${runners[genModel]?.name}`}</span>
          </div>

          <div className="relative flex-1 min-h-0 flex flex-col">
            <div ref={roomScrollRef} onScroll={handleRoomScroll} className="flex-1 overflow-y-auto p-3.5 space-y-3">
              {roomMessages.length === 0 && (
                <p className="text-[12.5px] text-muted leading-relaxed">
                  {solo
                    ? 'Talk through your idea here. Tag @ai, @claude, @codex, or @gemini whenever you want an AI to weigh in.'
                    : 'Talk with your team here. Tag @ai, @claude, @codex, or @gemini whenever you want an AI to answer.'}
                </p>
              )}
            {roomMessages.map((msg) => {
              const cardExists = Boolean(msg.createdNodeId && nodes.some((n) => n.id === msg.createdNodeId));
              const isGlowing = glowId === msg.id;
              return (
              <div
                key={msg.id}
                id={`room-msg-${msg.id}`}
                className={`group space-y-1 rounded-[10px] transition-all duration-500 ${
                  isGlowing ? 'p-1.5 -m-1.5 ring-2 ring-[var(--accent)] bg-[var(--accent)]/12' : ''
                }`}
              >
                <div className="flex items-center justify-between text-[11.5px]">
                  <span className="font-medium text-primary">
                    {msg.senderName}
                    {msg.senderType === 'agent' && <span className="text-muted font-normal ml-1.5">AI</span>}
                  </span>
                  <div className="flex items-center gap-2">
                    {msg.status !== 'thinking' && (
                      <button
                        type="button"
                        onClick={() => setReplyingTo({ id: msg.id, senderName: msg.senderName, text: msg.text.slice(0, 140) })}
                        aria-label={`Reply to ${msg.senderName}`}
                        title="Reply to message"
                        className="opacity-0 group-hover:opacity-100 focus:opacity-100 text-muted hover:text-primary flex items-center gap-0.5 cursor-pointer transition-opacity"
                      >
                        <Reply className="w-3 h-3" strokeWidth={1.6} />
                        <span>Reply</span>
                      </button>
                    )}
                    {msg.status !== 'thinking' && (
                      <button
                        type="button"
                        onClick={async () => {
                          if (await confirmDialog('Delete this message for everyone in the room?', 'Delete')) onDeleteRoomMessage(msg.id);
                        }}
                        aria-label="Delete message"
                        title="Delete message"
                        className="opacity-0 group-hover:opacity-100 focus:opacity-100 text-muted hover:text-primary flex items-center cursor-pointer transition-opacity"
                      >
                        <Trash2 className="w-3 h-3" strokeWidth={1.6} />
                      </button>
                    )}
                    <span className="text-muted" title={formatExactTime(msg.timestamp, msg.id)}>
                      {formatRelativeTime(msg.timestamp, now, msg.id)}
                    </span>
                  </div>
                </div>
                {msg.status === 'thinking' ? (
                  <div className="p-2.5 rounded-[8px] bg-canvas border border-hairline text-[12.5px] text-muted flex items-center justify-between gap-2" data-guide="ai-thinking">
                    <span className="flex items-center gap-2 min-w-0">
                      <span className="flex gap-1 shrink-0">
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--text-muted)] animate-pulse" />
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--text-muted)] animate-pulse [animation-delay:150ms]" />
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--text-muted)] animate-pulse [animation-delay:300ms]" />
                      </span>
                      <span className="truncate">{msg.senderName} is thinking</span>
                    </span>
                    {onCancelCanvasRun && (
                      <button
                        type="button"
                        onClick={() => onCancelCanvasRun({ messageId: msg.id })}
                        className="h-6 px-2 rounded-[6px] border border-red-500/50 bg-red-500/10 text-red-400 hover:bg-red-500/20 text-[11px] font-medium flex items-center gap-1 cursor-pointer shrink-0"
                        title="Stop this AI run"
                      >
                        <Square className="w-2.5 h-2.5 fill-current" />
                        <span>Stop</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <div
                    className={`p-2.5 rounded-[8px] text-[12.5px] leading-relaxed whitespace-pre-wrap break-words ${
                      msg.status === 'error'
                        ? 'bg-canvas border border-red-500/60 text-primary'
                        : msg.senderType === 'agent'
                          ? 'bg-canvas border border-hairline text-secondary'
                          : 'bg-surface border border-hairline text-primary'
                    }`}
                  >
                    {msg.replyTo && (
                      <button
                        type="button"
                        onClick={() => jumpToTarget(msg.replyTo!.id)}
                        className="w-full text-left mb-2 pl-2 pr-2 py-1 rounded-[5px] bg-canvas/70 border-l-2 border-[var(--accent)] hover:bg-subtle transition-colors cursor-pointer"
                      >
                        <div className="text-[10.5px] font-medium text-primary truncate">{msg.replyTo.senderName}</div>
                        <div className="text-[11px] text-muted truncate">{msg.replyTo.text}</div>
                      </button>
                    )}
                    {msg.text}
                    <MessageAttachments items={msg.attachments} projectId={project.id} />
                  </div>
                )}
                {msg.status === 'error' && (
                  <button
                    onClick={() => {
                      const prev = roomMessages[roomMessages.findIndex((m) => m.id === msg.id) - 1];
                      if (prev?.senderType === 'human') onSendRoomMessage(prev.text, true, genModel);
                    }}
                    className="text-[11.5px] text-primary underline underline-offset-2 cursor-pointer"
                  >
                    Retry
                  </button>
                )}
                {msg.suggestedCard && !cardExists && (
                  <button
                    onClick={() => onAddSuggestedCard(msg.id)}
                    className="h-7 px-2.5 rounded-[6px] bg-surface border border-hairline hover:border-strong text-[11.5px] text-primary flex items-center gap-1.5 cursor-pointer"
                    title={msg.suggestedCard.note}
                  >
                    <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                    Add to canvas: {msg.suggestedCard.title}
                  </button>
                )}
                {cardExists && msg.createdNodeId && (
                  <button
                    onClick={() => setSelectedId(msg.createdNodeId || null)}
                    className="text-[11.5px] text-secondary hover:text-primary underline underline-offset-2 cursor-pointer"
                  >
                    Highlight card on canvas
                  </button>
                )}
              </div>
              );
            })}
            <div ref={roomEndRef} />
            </div>

            {(scrolledUp || unreadBelow > 0) && (
              <button
                type="button"
                onClick={() => scrollRoomToBottom(true)}
                aria-label="Scroll to latest messages"
                title="Jump to latest messages"
                className="absolute right-3 bottom-3 z-20 h-9 px-3 rounded-full bg-elevated border border-strong shadow-lg text-primary hover:bg-selected flex items-center gap-1.5 text-[12px] font-medium cursor-pointer transition-all"
              >
                {unreadBelow > 0 && (
                  <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[var(--accent)] text-white text-[11px] font-semibold flex items-center justify-center tabular-nums">
                    {unreadBelow}
                  </span>
                )}
                {typingNames.length > 0 && unreadBelow === 0 && (
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                )}
                <ArrowDown className="w-4 h-4" strokeWidth={1.75} />
              </button>
            )}
          </div>

          <div className="min-h-6 px-3.5 py-0.5 text-[11.5px] text-secondary flex items-center gap-2 truncate shrink-0" aria-live="polite">
            {roomUploading ? (
              <span className="text-muted">Uploading attachment...</span>
            ) : typingNames.length > 0 ? (
              <>
                <span className="flex gap-0.5 shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-bounce" />
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-bounce [animation-delay:120ms]" />
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-bounce [animation-delay:240ms]" />
                </span>
                <span className="truncate">
                  {typingNames.length === 1
                    ? `${typingNames[0]} is typing...`
                    : typingNames.length === 2
                      ? `${typingNames[0]} and ${typingNames[1]} are typing...`
                      : 'Several people are typing...'}
                </span>
              </>
            ) : null}
          </div>

          <form data-guide="room-input" onSubmit={handleRoomSubmit} className="px-3 pb-3 space-y-1.5">
            {replyingTo && (
              <div className="px-2.5 py-1.5 rounded-[7px] bg-canvas border border-hairline border-l-2 border-l-[var(--accent)] flex items-start justify-between gap-2 text-[11.5px]">
                <div className="min-w-0">
                  <div className="font-medium text-primary truncate">Replying to {replyingTo.senderName}</div>
                  <div className="text-muted truncate">{replyingTo.text}</div>
                </div>
                <button
                  type="button"
                  aria-label="Cancel reply"
                  onClick={() => setReplyingTo(null)}
                  className="text-muted hover:text-primary cursor-pointer shrink-0 mt-0.5"
                >
                  <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              </div>
            )}
            <PendingAttachments
              items={roomAttachments}
              onRemove={(id) => setRoomAttachments((prev) => prev.filter((a) => a.id !== id))}
            />
            <input
              ref={roomFileRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? []);
                e.target.value = '';
                if (picked.length) void handleRoomFiles(picked);
              }}
            />
            <div className="flex items-end gap-1.5">
              {onUploadChatFiles && (
                <button
                  type="button"
                  disabled={roomUploading}
                  aria-label="Attach media or file"
                  title="Attach image or file (or drag & drop into chat)"
                  onClick={() => roomFileRef.current?.click()}
                  className="h-8 w-8 rounded-[8px] border border-hairline text-muted hover:text-primary hover:border-strong flex items-center justify-center cursor-pointer shrink-0 disabled:opacity-40"
                >
                  <Paperclip className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              )}
              <MentionInput
                multiline
                value={roomInput}
                onChange={(val) => {
                  setRoomInput(val);
                  if (!solo && val) onTyping();
                }}
                onSubmit={sendRoom}
                onPasteFiles={(files) => void handleRoomFiles(files)}
                members={members}
                runners={runners}
                currentUserId={currentUser.id}
                includeAi
                ariaLabel="Canvas room chat message"
                placeholder="Message chat. Tag @ai, @claude, @codex, @gemini or @teammate"
                className="w-full min-h-8 max-h-[180px] px-2.5 py-1.5 rounded-[8px] bg-canvas border border-hairline text-[12px] text-primary placeholder:text-muted outline-none focus:border-strong"
              />
              <button
                type="submit"
                disabled={(!roomInput.trim() && !roomAttachments.length) || roomUploading}
                className="h-8 px-3 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-35 shrink-0"
              >
                Send
              </button>
            </div>
            <div className="text-[11px] text-muted px-0.5">
              Tag <span className="font-mono text-secondary">@ai</span>, <span className="font-mono text-secondary">@claude</span>, <span className="font-mono text-secondary">@codex</span>, or <span className="font-mono text-secondary">@gemini</span> to bring an AI in.
            </div>
          </form>
        </aside>
      )}

      {/* New Feature Canvas Modal */}
      {newBoardOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
          onClick={() => setNewBoardOpen(false)}
        >
          <form
            onSubmit={handleCreateBoard}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[400px] rounded-[12px] bg-elevated border border-strong p-5 space-y-4"
          >
            <div>
              <div className="text-[15px] font-medium text-primary">New canvas</div>
              <p className="text-[12.5px] text-secondary mt-1">
                {project.isOnboarding
                  ? `Another canvas for ${project.name}. It becomes part of the first plan when you finalize.`
                  : `Design a new feature for ${project.name}. Finalizing it adds tasks to the project and changes nothing else.`}
              </p>
            </div>
            <input
              autoFocus
              value={newBoardName}
              onChange={(e) => setNewBoardName(e.target.value)}
              placeholder="For example, Payments"
              className="w-full h-9 px-3 rounded-[8px] bg-canvas border border-hairline text-[13px] text-primary outline-none focus:border-strong"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setNewBoardOpen(false)}
                className="h-8 px-3 rounded-[8px] text-[12px] text-secondary hover:text-primary cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="h-8 px-3.5 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer"
              >
                Create canvas
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Manual Add Note Modal */}
      {addingCard && (
        <div
          className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
          onClick={() => setAddingCard(false)}
        >
          <form
            onSubmit={handleAddIdeaSubmit}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[400px] rounded-[12px] bg-elevated border border-strong p-5 space-y-4"
          >
            <div className="text-[15px] font-medium text-primary">Add card to canvas</div>
            <input
              autoFocus
              value={newCardTitle}
              onChange={(e) => setNewCardTitle(e.target.value)}
              placeholder="Idea title"
              className="w-full h-9 px-3 rounded-[8px] bg-canvas border border-hairline text-[13px] text-primary outline-none focus:border-strong"
            />
            <textarea
              value={newCardNote}
              onChange={(e) => setNewCardNote(e.target.value)}
              placeholder="Describe what you have in mind"
              rows={3}
              className="w-full p-3 rounded-[8px] bg-canvas border border-hairline text-[13px] text-primary outline-none focus:border-strong resize-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAddingCard(false)}
                className="h-8 px-3 rounded-[8px] text-[12px] text-secondary hover:text-primary cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="h-8 px-3.5 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer"
              >
                Add card
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 3-Step Frontier Model Finalize Flow */}
      {finalizeOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
          onClick={() => !finalizeBusy && setFinalizeOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            data-guide="finalize-modal"
            className="w-full max-w-[640px] rounded-[14px] bg-elevated border border-strong p-6 space-y-5 max-h-[88vh] overflow-y-auto"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1 min-w-0 flex-1">
                <div className="flex items-center gap-2 text-[12px] text-muted flex-wrap">
                  <span className="shrink-0">Step {finalizeStep === 'clarify' ? '1' : finalizeStep === 'brief' ? '2' : '3'} of 3</span>
                  <span>·</span>
                  <span>
                    {isFeatureExpansion
                      ? `Extending ${project.name} from ${nodes.length} cards`
                      : `Synthesizing ${nodes.length} canvas cards and ${roomMessages.length} messages`}
                  </span>
                </div>
                <h2 className="text-[18px] font-medium text-primary">
                  {finalizeStep === 'clarify' && 'Clarify open details'}
                  {finalizeStep === 'brief' && (isFeatureExpansion ? 'Review feature delta brief' : 'Review project brief')}
                  {finalizeStep === 'milestones' && (plan?.mode === 'update' ? 'Update this feature' : plan?.mode === 'add' ? 'Plan this feature' : 'Plan milestones and tasks')}
                </h2>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <ModelMenu
                  value={frontierModel}
                  disabled={!!finalizeBusy}
                  placement="down"
                  onChange={(m) => {
                    setFrontierModel(m);
                    if (finalizeStep === 'clarify') void loadQuestions(m);
                  }}
                  runners={runners}
                />
                <button
                  type="button"
                  aria-label="Close finalize wizard"
                  onClick={() => !finalizeBusy && setFinalizeOpen(false)}
                  className="text-muted hover:text-primary cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" strokeWidth={1.5} />
                </button>
              </div>
            </div>

            {finalizeWarnings.length > 0 && finalizeStep !== 'milestones' && (
              <div className="p-3.5 rounded-[10px] bg-surface border border-amber-500/40 space-y-1.5">
                <div className="text-[12px] font-medium text-primary">Existing build notice</div>
                {finalizeWarnings.map((w, idx) => (
                  <p key={idx} className="text-[12px] text-secondary leading-relaxed">
                    {w}
                  </p>
                ))}
              </div>
            )}

            {finalizeBusy && (
              <div className="p-3 rounded-[8px] bg-surface border border-hairline text-[12.5px] text-secondary animate-pulse">
                {finalizeBusy}
              </div>
            )}
            {finalizeError && (
              <div className="p-3 rounded-[8px] bg-surface border border-strong text-[12.5px] text-primary">
                {finalizeError}
              </div>
            )}

            {finalizeStep === 'clarify' && (
              <div className="space-y-4">
                <p className="text-[13px] text-secondary leading-relaxed">
                  {frontierLabel} reviews your canvas cards, generated files and room chat. Confirm these details before drafting the brief.
                </p>

                {!isFeatureExpansion && (
                  <div className="space-y-1.5">
                    <label className="text-[12px] text-secondary">Project name</label>
                    <input
                      value={projectNameInput}
                      onChange={(e) => setProjectNameInput(e.target.value)}
                      className="w-full h-9 px-3 rounded-[8px] bg-canvas border border-hairline text-[13px] text-primary outline-none focus:border-strong"
                    />
                  </div>
                )}

                {questions.map((q, qi) => {
                  const isCustom = !q.options.includes(answers[q.id] ?? '');
                  return (
                  <div key={q.id} className="p-4 rounded-[10px] bg-surface border border-hairline space-y-2.5">
                    <div className="text-[13px] font-medium text-primary">
                      {qi + 1}. {q.question}
                    </div>
                    <div className="space-y-1.5">
                      {q.options.map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => setAnswers((a) => ({ ...a, [q.id]: opt }))}
                          className={`w-full text-left px-3 py-2 rounded-[8px] border text-[12.5px] cursor-pointer transition-colors ${
                            answers[q.id] === opt
                              ? 'bg-selected border-strong text-primary font-medium'
                              : 'bg-canvas border-hairline text-secondary hover:text-primary'
                          }`}
                        >
                          {opt}
                        </button>
                      ))}
                      <div
                        className={`rounded-[8px] border px-3 py-2 transition-colors ${
                          isCustom ? 'bg-selected border-strong' : 'bg-canvas border-hairline'
                        }`}
                      >
                        <input
                          value={customAnswers[q.id] ?? ''}
                          onFocus={() => {
                            if (customAnswers[q.id]?.trim()) {
                              setAnswers((a) => ({ ...a, [q.id]: customAnswers[q.id] }));
                            }
                          }}
                          onChange={(e) => {
                            const val = e.target.value;
                            setCustomAnswers((prev) => ({ ...prev, [q.id]: val }));
                            if (val.trim()) setAnswers((a) => ({ ...a, [q.id]: val }));
                          }}
                          placeholder="Or write your own custom answer..."
                          className="w-full bg-transparent text-[12.5px] text-primary placeholder:text-muted outline-none"
                        />
                      </div>
                    </div>
                  </div>
                  );
                })}

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    onClick={() => setFinalizeOpen(false)}
                    className="h-9 px-3.5 rounded-[8px] text-[13px] text-secondary hover:text-primary cursor-pointer"
                  >
                    Back to canvas
                  </button>
                  <button
                    disabled={!!finalizeBusy}
                    onClick={() =>
                      void runFinalize(`${runners[frontierModel]?.name ?? 'The model'} is drafting the brief`, async () => {
                        setBrief(await finalize.brief(frontierModel, projectNameInput.trim() || project.name, answerList));
                        setFinalizeStep('brief');
                      })
                    }
                    className="h-9 px-4 rounded-[8px] btn-primary text-[13px] font-medium cursor-pointer disabled:opacity-40"
                  >
                    Generate brief
                  </button>
                </div>
              </div>
            )}

            {finalizeStep === 'brief' && brief && (
              <div className="space-y-4">
                <div className="p-4 rounded-[10px] bg-surface border border-hairline space-y-3">
                  <div className="flex items-center justify-between text-[12px] text-muted">
                    <span>Brief drafted by {frontierLabel}</span>
                    <span className="tabular-nums">{nodes.length} cards included</span>
                  </div>
                  <div className="text-[16px] font-medium text-primary">{brief.title}</div>
                  <p className="text-[13.5px] text-secondary leading-relaxed whitespace-pre-line">{brief.summary}</p>

                  <div className="pt-2 border-t border-hairline space-y-1.5">
                    <div className="text-[12px] text-muted">Confirmed scope</div>
                    {brief.scope.map((n) => (
                      <div key={n.title} className="flex items-start gap-2 text-[12.5px] text-secondary">
                        <Check className="w-3.5 h-3.5 text-muted mt-0.5 shrink-0" strokeWidth={1.5} />
                        <span>
                          <span className="text-primary font-medium">{n.title}:</span> {n.note}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Interactive chat to refine the brief freely before planning tasks */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const instruction = briefChatInput.trim();
                    if (!instruction || finalizeBusy) return;
                    setBriefChatInput('');
                    void runFinalize(`${frontierLabel} is updating the brief`, async () => {
                      const res = await finalize.reviseBrief(frontierModel, brief, instruction);
                      setBrief(res.brief);
                      setBriefChatReply(res.reply);
                    });
                  }}
                  className="space-y-1.5"
                >
                  <div className="flex items-center gap-2">
                    <input
                      value={briefChatInput}
                      onChange={(e) => setBriefChatInput(e.target.value)}
                      disabled={!!finalizeBusy}
                      placeholder="Chat to change this brief (e.g. drop a feature, clarify guests, add a requirement)..."
                      className="flex-1 h-9 px-3 rounded-[8px] bg-canvas border border-hairline text-[12.5px] text-primary placeholder:text-muted outline-none focus:border-strong"
                    />
                    <button
                      type="submit"
                      disabled={!!finalizeBusy || !briefChatInput.trim()}
                      className="h-9 px-3.5 rounded-[8px] bg-surface border border-hairline hover:border-strong text-[12.5px] text-primary cursor-pointer disabled:opacity-40"
                    >
                      Update brief
                    </button>
                  </div>
                  {briefChatReply && <p className="text-[12px] text-secondary">{briefChatReply}</p>}
                </form>

                <p className="text-[13px] text-secondary">
                  {isFeatureExpansion
                    ? 'Confirm to append this section to Context and add its milestone tasks onto your existing Tasks board.'
                    : 'Does this brief match what you want to build? Confirm to break it into milestones for your Tasks board.'}
                </p>

                <div className="flex justify-between items-center pt-1">
                  <button
                    onClick={() => setFinalizeStep('clarify')}
                    className="h-9 px-3.5 rounded-[8px] text-[13px] text-secondary hover:text-primary cursor-pointer"
                  >
                    Edit answers
                  </button>
                  <button
                    disabled={!!finalizeBusy}
                    onClick={async () => {
                      const sig = JSON.stringify(brief);
                      if (plan && planBriefSig === sig) {
                        setFinalizeStep('milestones');
                        return;
                      }
                      if (plan && planBriefSig && planBriefSig !== sig) {
                        const ok = await confirmDialog('The brief changed. Regenerate the milestone plan? Any manual edits in step 3 will be replaced.', 'Regenerate');
                        if (!ok) {
                          setFinalizeStep('milestones');
                          return;
                        }
                      }
                      await runFinalize(`${frontierLabel} is planning milestones and tasks`, async () => {
                        const res = await finalize.plan(frontierModel, brief);
                        setPlan(res.plan);
                        setPlanBriefSig(sig);
                        setPlanBoards(res.boardIds);
                        setFinalizeStep('milestones');
                      });
                    }}
                    className="h-9 px-4 rounded-[8px] btn-primary text-[13px] font-medium cursor-pointer disabled:opacity-40"
                  >
                    {plan && planBriefSig === JSON.stringify(brief) ? 'Return to edited plan' : 'Confirm and plan the tasks'}
                  </button>
                </div>
              </div>
            )}

            {finalizeStep === 'milestones' && brief && plan && (
              <PlanEditor
                plan={plan}
                onChange={setPlan}
                project={project}
                projectTasks={projectTasks}
                boardId={activeBoard.id}
                boardIds={planBoards}
                busy={!!finalizeBusy}
                modelName={frontierLabel}
                onBack={() => setFinalizeStep('brief')}
                onRevise={async (instruction) => {
                  let reply = '';
                  await runFinalize(`${runners[frontierModel]?.name ?? 'The model'} is changing the plan`, async () => {
                    const res = await finalize.revise(frontierModel, plan, instruction);
                    setPlan(res.plan);
                    reply = res.reply;
                  });
                  return reply || 'Something went wrong. Try again.';
                }}
                onCheck={async () => {
                  let found: PlanIssue[] = [];
                  await runFinalize(`${runners[frontierModel]?.name ?? 'The model'} is checking the plan`, async () => {
                    found = await finalize.check(frontierModel, plan);
                  });
                  return found;
                }}
                onCreate={() =>
                  runFinalize('Writing Context, Blueprints and Tasks', async () => {
                    await finalize.forge(projectNameInput.trim() || project.name, answerList, brief, plan);
                    setFinalizeOpen(false);
                  })
                }
              />
            )}
          </div>
        </div>
      )}
      {/* Full-size Card & Media Lightbox Modal */}
      {expandedNode && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={expandedNode.title}
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          onClick={() => setExpandedId(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[960px] max-h-[90vh] rounded-[14px] bg-elevated border border-strong flex flex-col overflow-hidden"
          >
            <div className="h-12 px-5 border-b border-hairline flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0 flex items-center gap-2">
                <h2 className="text-[15px] font-medium text-primary truncate">{expandedNode.title}</h2>
                <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-subtle text-muted shrink-0">{expandedNode.kind}</span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {onUpdateNode && (
                  <button
                    type="button"
                    onClick={() => (editingNodeId === expandedNode.id ? cancelEditNode() : startEditNode(expandedNode))}
                    className="h-7 px-2.5 rounded-[7px] bg-surface border border-hairline hover:border-strong text-[12px] text-secondary hover:text-primary flex items-center gap-1.5 cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>{editingNodeId === expandedNode.id ? 'Cancel edit' : 'Edit'}</span>
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Close expanded view"
                  onClick={() => setExpandedId(null)}
                  className="text-muted hover:text-primary cursor-pointer"
                >
                  <X className="w-4 h-4" strokeWidth={1.5} />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {expandedNode.kind === 'wireframe' && expandedNode.assetUrl && (
                <iframe
                  title={`${expandedNode.title} full wireframe`}
                  src={expandedNode.assetUrl}
                  sandbox="allow-scripts"
                  className="w-full h-[62vh] rounded-[10px] border border-hairline bg-canvas"
                />
              )}
              {expandedNode.kind === 'visual' && expandedNode.assetUrl && (
                <img
                  src={expandedNode.assetUrl}
                  alt={expandedNode.title}
                  className="w-full max-h-[65vh] object-contain rounded-[10px] border border-hairline bg-canvas"
                />
              )}
              {expandedNode.kind === 'file' && expandedNode.assetUrl && (() => {
                const fmt = expandedNode.fileMeta?.format;
                const lowerUrl = expandedNode.assetUrl.toLowerCase();
                const isPdf = fmt === 'pdf' || lowerUrl.endsWith('.pdf');
                const isHtml = fmt === 'html' || lowerUrl.endsWith('.html') || lowerUrl.endsWith('.htm');
                if (isPdf || isHtml) {
                  return (
                    <iframe
                      title={expandedNode.fileMeta?.filename ?? expandedNode.title}
                      src={expandedNode.assetUrl}
                      {...(isHtml ? { sandbox: 'allow-scripts' } : {})}
                      className="w-full h-[60vh] rounded-[10px] border border-hairline bg-canvas"
                    />
                  );
                }
                const isCsv = fmt === 'csv' || lowerUrl.endsWith('.csv') || (expandedNode.fileMeta?.filename?.toLowerCase().endsWith('.csv') ?? false);
                const csvRows = isCsv && expandedFileText ? parseCsvRows(expandedFileText) : [];
                return (
                  <div className="rounded-[10px] border border-hairline bg-canvas overflow-hidden">
                    <div className="px-3.5 py-2 border-b border-hairline bg-surface flex items-center justify-between gap-2 text-[12px]">
                      <span className="font-mono text-primary truncate">
                        {expandedNode.fileMeta?.filename ?? expandedNode.title}
                      </span>
                      <a
                        href={expandedNode.assetUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-secondary hover:text-primary underline underline-offset-2 shrink-0"
                      >
                        Download file
                      </a>
                    </div>
                    {expandedFileLoading ? (
                      <div className="p-4 text-[12.5px] text-muted">Loading preview...</div>
                    ) : isCsv && csvRows.length > 0 ? (
                      <div className="max-h-[55vh] overflow-auto">
                        <table className="w-full text-left border-collapse text-[12px]">
                          <thead className="sticky top-0 bg-surface border-b border-hairline">
                            <tr>
                              {csvRows[0].map((col, ci) => (
                                <th key={ci} className="px-3 py-2 font-medium text-primary whitespace-nowrap border-r border-hairline last:border-r-0">
                                  {col || `Column ${ci + 1}`}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border-hairline)]">
                            {csvRows.slice(1).map((r, ri) => (
                              <tr key={ri} className="hover:bg-subtle/40">
                                {csvRows[0].map((_, ci) => (
                                  <td key={ci} className="px-3 py-2 text-secondary align-top border-r border-hairline last:border-r-0 break-words">
                                    {r[ci] ?? ''}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <pre className="p-4 max-h-[55vh] overflow-auto text-[12px] font-mono text-secondary whitespace-pre-wrap break-words leading-relaxed">
                        {expandedFileText || expandedNode.fileMeta?.excerpt || 'No preview available.'}
                      </pre>
                    )}
                  </div>
                );
              })()}
              {editingNodeId === expandedNode.id ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    saveEditNode();
                  }}
                  className="space-y-3"
                >
                  <label className="block space-y-1">
                    <span className="text-[12px] text-muted">Title</span>
                    <input
                      autoFocus
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="w-full h-9 px-3 rounded-[8px] bg-canvas border border-hairline text-[13.5px] font-medium text-primary outline-none focus:border-strong"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[12px] text-muted">Content</span>
                    <textarea
                      value={editNote}
                      onChange={(e) => setEditNote(e.target.value)}
                      rows={8}
                      className="w-full p-3 rounded-[8px] bg-canvas border border-hairline text-[13.5px] text-primary leading-relaxed outline-none focus:border-strong resize-y"
                    />
                  </label>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={cancelEditNode}
                      className="h-8 px-3 rounded-[8px] text-[12.5px] text-secondary hover:text-primary cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={!editTitle.trim()}
                      className="h-8 px-3.5 rounded-[8px] btn-primary text-[12.5px] font-medium cursor-pointer disabled:opacity-40"
                    >
                      Save changes
                    </button>
                  </div>
                </form>
              ) : (
                <div className="text-[13.5px] text-secondary leading-relaxed whitespace-pre-wrap">{expandedNode.note}</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

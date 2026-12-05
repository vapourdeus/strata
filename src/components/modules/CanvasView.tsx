import { ModelMenu } from '../ModelMenu';
import React, { useEffect, useRef, useState } from 'react';
import {
  Plus,
  ThumbsUp,
  MessageSquare,
  Link2,
  Mic,
  ArrowUp,
  X,
  Trash2,
  Eraser,
  Check,
  ChevronDown,
  Layout,
  Image as ImageIcon,
  StickyNote,
  FileText,
  PanelRight,
  FolderInput,
} from 'lucide-react';
import {
  AgentModelId,
  AgentRunner,
  CanvasBoard,
  CanvasEdge,
  CanvasNode,
  CanvasNodeKind,
  CanvasRoomMessage,
  ClarifyQuestion,
  FinalizeBrief,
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
  runners: Record<string, AgentRunner>;
  currentUser: Member;
  onMoveNode: (nodeId: string, x: number, y: number) => void;
  onAddNode: (title: string, note: string, kind?: CanvasNodeKind) => void;
  onVoteNode: (nodeId: string) => void;
  onCommentNode: (nodeId: string, text: string) => void;
  onConnectNodes: (fromId: string, toId: string) => void;
  onGenerateCanvasCard: (
    prompt: string,
    kind: CanvasNodeKind,
    modelId: AgentModelId,
    fileFormat?: GeneratedFileFormat
  ) => void;
  onSaveCardToFiles: (node: CanvasNode) => void;
  onSendRoomMessage: (text: string, askModel?: AgentModelId, generateKind?: CanvasNodeKind) => void;
  onClearCanvas: () => void;
  onDeleteNode: (nodeId: string) => void;
  finalize: FinalizeApi;
  cursors?: { clientId: string; name: string; x: number; y: number }[];
  onCursorMove?: (x: number, y: number) => void;
}

export type FinalizeAnswer = { question: string; answer: string };
export interface FinalizeApi {
  clarify: (modelId: AgentModelId) => Promise<{ questions: ClarifyQuestion[]; isFeatureExpansion: boolean }>;
  brief: (modelId: AgentModelId, projectName: string, answers: FinalizeAnswer[]) => Promise<FinalizeBrief>;
  forge: (modelId: AgentModelId, projectName: string, answers: FinalizeAnswer[], brief: FinalizeBrief) => Promise<void>;
}

const AssetFrame: React.FC<{ url: string; title: string }> = ({ url, title }) => (
  <div className="rounded-[8px] bg-canvas border border-hairline overflow-hidden h-[132px] relative select-none">
    <iframe
      title={title}
      src={url}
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

const WireframePreview: React.FC<{ title: string }> = ({ title }) => {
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
      <span className="text-muted uppercase shrink-0">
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
  onAddNode,
  onVoteNode,
  onCommentNode,
  onConnectNodes,
  onGenerateCanvasCard,
  onSaveCardToFiles,
  onSendRoomMessage,
  onClearCanvas,
  onDeleteNode,
  finalize,
  cursors = [],
  onCursorMove,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [linkingFromId, setLinkingFromId] = useState<string | null>(null);
  // Room chat starts closed on narrow screens, where it covers the canvas.
  const [roomOpen, setRoomOpen] = useState(() => window.matchMedia('(min-width: 1024px)').matches);
  const [roomInput, setRoomInput] = useState('');
  const [boardMenuOpen, setBoardMenuOpen] = useState(false);
  const [newBoardOpen, setNewBoardOpen] = useState(false);
  const [newBoardName, setNewBoardName] = useState('');

  // Bottom generator composer state
  const [prompt, setPrompt] = useState('');
  const [genKind, setGenKind] = useState<CanvasNodeKind>('wireframe');
  const [fileFormat, setFileFormat] = useState<GeneratedFileFormat>('pdf');
  const [genModel, setGenModel] = useState<AgentModelId>('claude-opus');
  const [listening, setListening] = useState(false);

  const recognitionRef = useRef<{ stop: () => void } | null>(null);
  type SpeechCtor = new () => {
    lang: string;
    interimResults: boolean;
    onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
    onend: () => void;
    start: () => void;
    stop: () => void;
  };
  const SpeechRecognition = (window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor }).SpeechRecognition
    ?? (window as unknown as { webkitSpeechRecognition?: SpeechCtor }).webkitSpeechRecognition;
  const speechSupported = !!SpeechRecognition;
  const toggleListening = () => {
    if (listening) {
      recognitionRef.current?.stop();
      return;
    }
    if (!SpeechRecognition) return;
    const rec = new SpeechRecognition();
    rec.lang = navigator.language;
    rec.interimResults = false;
    rec.onresult = (e) => {
      const text = Array.from(e.results).map((r) => r[0].transcript).join(' ').trim();
      if (text) setPrompt((p) => (p ? `${p} ${text}` : text));
    };
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  // People on this board right now: you plus everyone whose cursor is here.
  const onBoard = [currentUser.name, ...cursors.map((c) => c.name).filter((n) => n && n !== currentUser.name)];

  const deleteNode = (node: CanvasNode) => {
    if (!window.confirm(`Delete "${node.title}"?`)) return;
    onDeleteNode(node.id);
    setSelectedId(null);
  };

  // Delete or Backspace removes the selected card, unless you are typing somewhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable]')) return;
      const node = nodes.find((n) => n.id === selectedId);
      if (node) {
        e.preventDefault();
        deleteNode(node);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Node feedback comment & manual add modal
  const [commentText, setCommentText] = useState('');
  const [addingCard, setAddingCard] = useState(false);
  const [newCardTitle, setNewCardTitle] = useState('');
  const [newCardNote, setNewCardNote] = useState('');

  // 3-step Frontier Model Finalize flow
  const [finalizeOpen, setFinalizeOpen] = useState(false);
  const [finalizeStep, setFinalizeStep] = useState<'clarify' | 'brief' | 'milestones'>('clarify');
  const [frontierModel, setFrontierModel] = useState<AgentModelId>('claude-opus');
  const [projectNameInput, setProjectNameInput] = useState(project.name);
  const [questions, setQuestions] = useState<ClarifyQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [brief, setBrief] = useState<FinalizeBrief | null>(null);
  const [finalizeBusy, setFinalizeBusy] = useState<string | null>(null);
  const [finalizeError, setFinalizeError] = useState<string | null>(null);
  const [serverFeature, setServerFeature] = useState<boolean | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);

  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [isPanning, setIsPanning] = useState(false);

  const dragRef = useRef<{ id: string; startX: number; startY: number; origX: number; origY: number } | null>(null);
  const panRef = useRef<{ startX: number; startY: number; origX: number; origY: number; moved: boolean } | null>(null);

  const selectedNode = nodes.find((n) => n.id === selectedId) || null;
  const isFeatureExpansion = serverFeature ?? (activeBoard.scope === 'feature' && !project.isOnboarding);
  const answerList = questions.map((q) => ({ question: q.question, answer: answers[q.id] ?? q.options[0] ?? '' }));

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
      setServerFeature(res.isFeatureExpansion);
      setAnswers(Object.fromEntries(res.questions.map((q) => [q.id, q.options[0] ?? ''])));
    });

  const handleCanvasPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    setBoardMenuOpen(false);
    setIsPanning(true);
    panRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
      moved: false,
    };
  };

  const handlePointerDown = (e: React.PointerEvent, node: CanvasNode) => {
    if ((e.target as HTMLElement).closest('button')) return;
    e.stopPropagation();

    if (linkingFromId) {
      if (linkingFromId !== node.id) {
        onConnectNodes(linkingFromId, node.id);
      }
      setLinkingFromId(null);
      return;
    }

    setSelectedId(node.id);
    dragRef.current = {
      id: node.id,
      startX: e.clientX,
      startY: e.clientY,
      origX: node.x,
      origY: node.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (onCursorMove && surfaceRef.current) {
      const rect = surfaceRef.current.getBoundingClientRect();
      onCursorMove((e.clientX - rect.left - pan.x) / zoom, (e.clientY - rect.top - pan.y) / zoom);
    }
    if (dragRef.current) {
      const dx = (e.clientX - dragRef.current.startX) / zoom;
      const dy = (e.clientY - dragRef.current.startY) / zoom;
      onMoveNode(
        dragRef.current.id,
        Math.round(dragRef.current.origX + dx),
        Math.round(dragRef.current.origY + dy)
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
    if (panRef.current && !panRef.current.moved) {
      setSelectedId(null);
      setLinkingFromId(null);
    }
    dragRef.current = null;
    panRef.current = null;
    setIsPanning(false);
  };

  const handleWheel = (e: React.WheelEvent) => {
    if ((e.target as HTMLElement).closest('aside, form, textarea, input')) return;
    const factor = e.deltaY < 0 ? 1.07 : 0.93;
    setZoom((z) => Math.min(1.6, Math.max(0.45, Number((z * factor).toFixed(2)))));
  };

  const handlePromptSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim()) return;
    onGenerateCanvasCard(prompt.trim(), genKind, genModel, genKind === 'file' ? fileFormat : undefined);
    setPrompt('');
  };

  const handleRoomSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!roomInput.trim()) return;
    const text = roomInput.trim();
    const mentionsAi =
      text.toLowerCase().startsWith('@ai') ||
      text.toLowerCase().includes('draft') ||
      text.toLowerCase().includes('wireframe') ||
      text.toLowerCase().includes('pdf');
    onSendRoomMessage(text, mentionsAi ? genModel : undefined, mentionsAi ? genKind : undefined);
    setRoomInput('');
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

  const handleCommentSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedNode || !commentText.trim()) return;
    onCommentNode(selectedNode.id, commentText.trim());
    setCommentText('');
  };

  const openFinalizeFlow = () => {
    setProjectNameInput(project.name);
    setFinalizeStep('clarify');
    setBrief(null);
    setQuestions([]);
    setServerFeature(null);
    setFinalizeOpen(true);
    void loadQuestions(frontierModel);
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
        className={`flex-1 h-full relative overflow-hidden canvas-dots select-none ${
          isPanning ? 'cursor-grabbing' : 'cursor-grab'
        }`}
        style={{
          backgroundPosition: `${pan.x}px ${pan.y}px`,
          backgroundSize: `${20 * zoom}px ${20 * zoom}px`,
        }}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
        onWheel={handleWheel}
      >
        {/* Top floating bar */}
        <div
          className="absolute top-4 left-5 right-5 z-20 flex items-center justify-between gap-2 pointer-events-none"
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
                  <span>New feature canvas</span>
                </button>
              </div>
            )}

            {/* Live synced presence */}
            <div className="h-9 px-3 rounded-[8px] bg-surface border border-hairline flex items-center gap-2">
              <div className="flex -space-x-1.5">
                {onBoard.map((name, i) => (
                  <div
                    key={`${name}-${i}`}
                    title={`${name} is on this canvas`}
                    className="w-6 h-6 rounded-full bg-subtle border border-hairline flex items-center justify-center text-[10px] font-medium text-secondary"
                  >
                    {name.slice(0, 2).toUpperCase()}
                  </div>
                ))}
              </div>
              <span className="w-1.5 h-1.5 rounded-full bg-accent ml-0.5" />
              <span className="text-[12px] text-secondary hidden sm:inline">{onBoard.length > 1 ? `${onBoard.length} here` : 'Live sync'}</span>
            </div>

            <button
              data-guide="add-note"
              onClick={() => setAddingCard(true)}
              className="h-9 px-3 rounded-[8px] bg-surface border border-hairline hover:border-strong flex items-center gap-1.5 text-[12px] text-primary transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4 text-secondary" strokeWidth={1.5} />
              <span>Add note</span>
            </button>

            {nodes.length > 0 && (
              <button
                onClick={() => {
                  if (window.confirm(`Remove all ${nodes.length} cards from this canvas?`)) onClearCanvas();
                }}
                className="h-9 px-3 rounded-[8px] bg-surface border border-hairline hover:border-strong flex items-center gap-1.5 text-[12px] text-muted hover:text-primary transition-colors cursor-pointer"
              >
                <Eraser className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>Clear</span>
              </button>
            )}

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
              <span className="hidden sm:inline">Room chat</span>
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
            className="absolute inset-0 flex flex-col items-center justify-center px-6 pointer-events-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="max-w-[480px] text-center space-y-3 pointer-events-auto">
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
            </div>
          </div>
        )}

        {/* Infinite Pan & Zoom World Layer */}
        <div
          className="absolute inset-0 origin-top-left"
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
        >
        {/* SVG Edges */}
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
            return (
              <path
                key={edge.id}
                d={`M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`}
                fill="none"
                stroke="var(--border-strong)"
                strokeWidth="1.5"
              />
            );
          })}
        </svg>

        {/* Spatial Cards (Notes + Wireframes + Visuals + Generated Files) */}
        {nodes.map((node) => {
          const isSelected = selectedId === node.id;
          const authorLabel =
            node.authorId === 'agent'
              ? runners[node.generatedByModel || 'claude-opus']?.name || 'Agent'
              : members[node.authorId]?.name || 'Teammate';
          const widthClass = node.kind === 'note' ? 'w-[256px]' : 'w-[292px]';

          return (
            <div
              key={node.id}
              data-guide="card"
              style={{ transform: `translate(${node.x}px, ${node.y}px)` }}
              onPointerDown={(e) => handlePointerDown(e, node)}
              onClick={(e) => e.stopPropagation()}
              className={`absolute top-0 left-0 ${widthClass} rounded-[12px] bg-surface p-3.5 cursor-grab active:cursor-grabbing transition-colors space-y-2.5 ${
                isSelected ? 'border-2 border-[var(--accent)]' : 'border border-hairline hover:border-strong'
              }`}
            >
              <div className="flex items-center justify-between text-[11px] text-muted">
                <span>{authorLabel}</span>
                <span className="capitalize">
                  {node.kind === 'file' && node.fileMeta ? node.fileMeta.format.toUpperCase() : node.kind}
                </span>
              </div>

              <div className="text-[13.5px] font-medium text-primary leading-snug">{node.title}</div>

              {node.status === 'generating' && node.kind !== 'note' && (
                <GeneratingPreview label={`Drafting ${node.kind === 'file' ? 'file' : node.kind}`} />
              )}

              {node.status !== 'generating' && node.kind === 'wireframe' &&
                (node.assetUrl ? (
                  <AssetFrame url={node.assetUrl} title={node.title} />
                ) : (
                  <WireframePreview title={node.title} />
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

              <p className="text-[12px] text-secondary leading-relaxed line-clamp-3">
                {node.status === 'generating' && node.kind === 'note' ? 'Drafting note' : node.note}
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

                <button
                  onClick={() => setLinkingFromId(node.id)}
                  className="flex items-center gap-1 hover:text-primary transition-colors cursor-pointer"
                >
                  <Link2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>Link</span>
                </button>
              </div>
            </div>
          );
        })}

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

        {/* Quiet Obsidian-style Zoom / Pan Reset Controls */}
        <div
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          className="absolute bottom-5 left-5 z-20 h-8 px-1 rounded-[8px] bg-surface border border-hairline flex items-center gap-0.5 text-[11.5px] font-mono tabular-nums text-secondary"
        >
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.45, Number((z - 0.1).toFixed(2))))}
            className="w-6 h-6 rounded-[5px] hover-surface hover:text-primary cursor-pointer"
            title="Zoom out"
          >
            -
          </button>
          <button
            type="button"
            onClick={() => {
              setPan({ x: 0, y: 0 });
              setZoom(1);
            }}
            className="px-1.5 h-6 rounded-[5px] hover-surface hover:text-primary cursor-pointer"
            title="Reset pan and zoom"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(1.6, Number((z + 0.1).toFixed(2))))}
            className="w-6 h-6 rounded-[5px] hover-surface hover:text-primary cursor-pointer"
            title="Zoom in"
          >
            +
          </button>
        </div>

        {/* Floating Card Feedback Inspector */}
        {selectedNode && (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            className="absolute top-16 right-3 left-3 sm:left-auto sm:right-5 sm:w-[280px] rounded-[12px] bg-elevated border border-strong p-4 z-20 space-y-3"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[13.5px] font-medium text-primary">{selectedNode.title}</div>
                <div className="text-[11.5px] text-muted mt-0.5">{selectedNode.milestone}</div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  onClick={() => deleteNode(selectedNode)}
                  title="Delete card (Delete key)"
                  aria-label="Delete card"
                  className="w-7 h-7 rounded-[6px] flex items-center justify-center text-muted hover:text-primary hover-surface cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" strokeWidth={1.5} />
                </button>
                <button onClick={() => setSelectedId(null)} aria-label="Close" className="w-7 h-7 rounded-[6px] flex items-center justify-center text-muted hover:text-primary hover-surface cursor-pointer">
                  <X className="w-4 h-4" strokeWidth={1.5} />
                </button>
              </div>
            </div>

            <p className="text-[12.5px] text-secondary leading-relaxed">{selectedNode.note}</p>

            <div className="border-t border-hairline pt-3 space-y-2">
              <div className="text-[12px] text-muted">Feedback</div>
              {selectedNode.comments.length === 0 ? (
                <div className="text-[12px] text-muted">No comments yet</div>
              ) : (
                <div className="space-y-2 max-h-[140px] overflow-y-auto">
                  {selectedNode.comments.map((c) => (
                    <div key={c.id} className="p-2.5 rounded-[8px] bg-surface border border-hairline text-[12px]">
                      <div className="font-medium text-primary">{c.authorName}</div>
                      <div className="text-secondary mt-0.5">{c.text}</div>
                    </div>
                  ))}
                </div>
              )}

              <form onSubmit={handleCommentSubmit} className="flex items-center gap-1.5 pt-1">
                <input
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  placeholder={`Reply as ${currentUser.name}`}
                  className="flex-1 h-8 px-2.5 rounded-[8px] bg-canvas border border-hairline text-[12px] text-primary outline-none focus:border-strong"
                />
                <button
                  type="submit"
                  className="h-8 px-2.5 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer"
                >
                  Post
                </button>
              </form>
            </div>
          </div>
        )}

        {/* Bottom Generation Composer with Note / Wireframe / Visual / File (PDF/TXT/MD/CSV) + Model Picker */}
        <div
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          className="absolute bottom-5 left-1/2 -translate-x-1/2 w-full max-w-[660px] px-4 z-20"
        >
          <form
            data-guide="prompt"
            onSubmit={handlePromptSubmit}
            className="rounded-[14px] bg-elevated border border-strong p-2.5 space-y-2"
          >
            <div className="flex items-center gap-2">
              {speechSupported && (
              <button
                type="button"
                onClick={toggleListening}
                aria-pressed={listening}
                title="Voice input"
                className={`w-8 h-8 rounded-[8px] flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                  listening ? 'bg-accent text-white' : 'text-muted hover:text-primary hover-surface'
                }`}
              >
                <Mic className="w-4 h-4" strokeWidth={1.5} />
              </button>
              )}

              <input
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder={`Ask ${runners[genModel]?.name} to draft a ${
                  genKind === 'file' ? fileFormat.toUpperCase() + ' file' : genKind
                } on the canvas...`}
                className="flex-1 bg-transparent text-[13px] text-primary placeholder:text-muted outline-none"
              />

              <button
                type="submit"
                disabled={!prompt.trim()}
                className="w-8 h-8 rounded-[8px] btn-primary flex items-center justify-center transition-colors cursor-pointer disabled:opacity-35 shrink-0"
              >
                <ArrowUp className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>

            <div className="flex items-center justify-between pt-1.5 border-t border-hairline relative flex-wrap gap-2">
              <div className="flex items-center gap-1" data-guide="kinds">
                {[
                  { id: 'note', label: 'Note', icon: <StickyNote className="w-3.5 h-3.5" strokeWidth={1.5} /> },
                  { id: 'wireframe', label: 'Wireframe', icon: <Layout className="w-3.5 h-3.5" strokeWidth={1.5} /> },
                  { id: 'visual', label: 'Visual', icon: <ImageIcon className="w-3.5 h-3.5" strokeWidth={1.5} /> },
                  { id: 'file', label: 'File', icon: <FileText className="w-3.5 h-3.5" strokeWidth={1.5} /> },
                ].map((k) => (
                  <button
                    key={k.id}
                    type="button"
                    onClick={() => setGenKind(k.id as CanvasNodeKind)}
                    className={`h-7 px-2.5 rounded-[6px] flex items-center gap-1.5 text-[12px] cursor-pointer transition-colors ${
                      genKind === k.id
                        ? 'bg-selected text-primary font-medium'
                        : 'text-muted hover:text-primary hover-surface'
                    }`}
                  >
                    {k.icon}
                    <span>{k.label}</span>
                  </button>
                ))}

                {genKind === 'file' && (
                  <select
                    value={fileFormat}
                    onChange={(e) => setFileFormat(e.target.value as GeneratedFileFormat)}
                    className="h-7 px-2 rounded-[6px] bg-subtle border border-hairline font-mono text-[11px] text-primary outline-none cursor-pointer uppercase"
                  >
                    <option value="pdf">PDF</option>
                    <option value="txt">TXT</option>
                    <option value="md">MD</option>
                    <option value="csv">CSV</option>
                    <option value="html">HTML</option>
                  </select>
                )}
              </div>

              <ModelMenu value={genModel} onChange={setGenModel} runners={runners} dataGuide="model" />
            </div>
          </form>
        </div>
      </div>

      {/* Shared Canvas Group Chat Sidebar */}
      {roomOpen && (
        <aside className="w-full max-w-[360px] lg:w-[312px] shrink-0 border-l border-hairline bg-canvas lg:bg-surface/50 flex flex-col absolute inset-y-0 right-0 z-30 lg:static">
          <div className="h-11 px-4 border-b border-hairline flex items-center justify-between gap-2 shrink-0">
            <span className="text-[13px] font-medium text-primary">Room chat</span>
            <span className="text-[11.5px] text-muted truncate flex-1 text-right">Team + {runners[genModel]?.name}</span>
            <button onClick={() => setRoomOpen(false)} aria-label="Close room chat" className="lg:hidden text-muted hover:text-primary cursor-pointer">
              <X className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
            {roomMessages.map((msg) => (
              <div key={msg.id} className="space-y-1">
                <div className="flex items-center justify-between text-[11.5px]">
                  <span className="font-medium text-primary">
                    {msg.senderName}
                    {msg.senderType === 'agent' && <span className="text-muted font-normal ml-1.5">AI</span>}
                  </span>
                  <span className="text-muted">{msg.timestamp}</span>
                </div>
                <div
                  className={`p-2.5 rounded-[8px] text-[12.5px] leading-relaxed ${
                    msg.senderType === 'agent'
                      ? 'bg-canvas border border-hairline text-secondary'
                      : 'bg-surface border border-hairline text-primary'
                  }`}
                >
                  {msg.text}
                </div>
                {msg.createdNodeId && (
                  <button
                    onClick={() => setSelectedId(msg.createdNodeId || null)}
                    className="text-[11.5px] text-secondary hover:text-primary underline underline-offset-2 cursor-pointer"
                  >
                    Highlight card on canvas
                  </button>
                )}
              </div>
            ))}
          </div>

          <form data-guide="room-input" onSubmit={handleRoomSubmit} className="p-3 border-t border-hairline space-y-2">
            <div className="flex items-center gap-1.5">
              <input
                value={roomInput}
                onChange={(e) => setRoomInput(e.target.value)}
                placeholder="Bounce an idea or type @ai to draft..."
                className="flex-1 h-8 px-2.5 rounded-[8px] bg-canvas border border-hairline text-[12px] text-primary placeholder:text-muted outline-none focus:border-strong"
              />
              <button
                type="submit"
                disabled={!roomInput.trim()}
                className="h-8 px-3 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-35"
              >
                Send
              </button>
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
              <div className="text-[15px] font-medium text-primary">New feature canvas</div>
              <p className="text-[12.5px] text-secondary mt-1">
                Design a new section on top of {project.name}. Agents will read existing Context and Blueprints automatically.
              </p>
            </div>
            <input
              autoFocus
              value={newBoardName}
              onChange={(e) => setNewBoardName(e.target.value)}
              placeholder="e.g. Billing and plans"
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
                Create board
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
            <div className="text-[15px] font-medium text-primary">Add note to canvas</div>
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
                Add note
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
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-[12px] text-muted">
                  <span>Step {finalizeStep === 'clarify' ? '1' : finalizeStep === 'brief' ? '2' : '3'} of 3</span>
                  <span>·</span>
                  <span>
                    {isFeatureExpansion
                      ? `Extending ${project.name} from ${nodes.length} cards`
                      : `Synthesizing ${nodes.length} canvas cards and ${roomMessages.length} messages`}
                  </span>
                </div>
                <h2 className="text-[18px] font-semibold text-primary">
                  {finalizeStep === 'clarify' && 'Clarify open details'}
                  {finalizeStep === 'brief' && (isFeatureExpansion ? 'Review feature delta brief' : 'Review project brief')}
                  {finalizeStep === 'milestones' && 'Milestones for Tasks'}
                </h2>
              </div>

              <div className="flex items-center gap-2">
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
                  onClick={() => !finalizeBusy && setFinalizeOpen(false)}
                  className="text-muted hover:text-primary cursor-pointer"
                >
                  <X className="w-4 h-4" strokeWidth={1.5} />
                </button>
              </div>
            </div>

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
                  {runners[frontierModel]?.name} reviews your canvas cards, generated files and room chat. Confirm these details before drafting the brief.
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

                {questions.map((q, qi) => (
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
                    </div>
                  </div>
                ))}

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
                    <span>Brief drafted by {runners[frontierModel]?.name}</span>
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
                    onClick={() => setFinalizeStep('milestones')}
                    className="h-9 px-4 rounded-[8px] btn-primary text-[13px] font-medium cursor-pointer"
                  >
                    Confirm and break into milestones
                  </button>
                </div>
              </div>
            )}

            {finalizeStep === 'milestones' && brief && (
              <div className="space-y-4">
                <p className="text-[13px] text-secondary">
                  {isFeatureExpansion
                    ? 'Adds a new Feature Context doc and appends these tasks to your existing board.'
                    : 'Populates Context documents, compiles an interactive Floorplan Blueprint and adds these tasks to your board.'}
                </p>

                <div className="space-y-3 max-h-[280px] overflow-y-auto">
                  {groupedByMilestone.map((group) => (
                    <div key={group.milestone} className="p-3.5 rounded-[10px] bg-surface border border-hairline space-y-2">
                      <div className="flex items-center justify-between text-[13px]">
                        <span className="font-medium text-primary">{group.milestone}</span>
                        <span className="text-[12px] font-mono tabular-nums text-muted">
                          {group.items.length} {group.items.length === 1 ? 'task' : 'tasks'}
                        </span>
                      </div>
                      {group.items.length > 0 ? (
                        <div className="space-y-1">
                          {group.items.map((item) => (
                            <div key={item.id} className="flex items-center gap-2 text-[12.5px] text-secondary">
                              <Check className="w-3.5 h-3.5 text-muted shrink-0" strokeWidth={1.5} />
                              <span>{item.title}</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-[12px] text-muted">Open for future tasks</div>
                      )}
                    </div>
                  ))}
                </div>

                <div className="flex justify-between items-center pt-1">
                  <button
                    onClick={() => setFinalizeStep('brief')}
                    className="h-9 px-3.5 rounded-[8px] text-[13px] text-secondary hover:text-primary cursor-pointer"
                  >
                    Back to brief
                  </button>
                  <button
                    disabled={!!finalizeBusy}
                    onClick={() =>
                      void runFinalize('Writing Context, Blueprints and Tasks', async () => {
                        await finalize.forge(frontierModel, projectNameInput.trim() || project.name, answerList, brief);
                        setFinalizeOpen(false);
                      })
                    }
                    className="h-9 px-4 rounded-[8px] btn-primary text-[13px] font-medium cursor-pointer disabled:opacity-40"
                  >
                    {isFeatureExpansion ? 'Append tasks and open board' : 'Create tasks and open board'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

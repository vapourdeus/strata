export type ModuleId =
  | 'canvas'
  | 'agents'
  | 'humans'
  | 'context'
  | 'blueprints'
  | 'tasks'
  | 'files'
  | 'feedback';

export type ProjectId = string;

/** Accounts created in the workspace get generated ids; legacy seeded fixtures use fixed ids. */
export type MemberId = string;

export type AgentModelId = 'claude-opus' | 'codex' | 'gemini' | 'fable';

export type ReasoningEffort = 'low' | 'medium' | 'high' | 'max';

export interface Member {
  id: MemberId;
  name: string;
  handle: string;
  role: string;
  initials: string;
}

export interface AgentRunner {
  id: AgentModelId;
  name: string;
  provider: string;
  quotaRemaining: number;
}

export interface CanvasComment {
  id: string;
  authorId: MemberId | 'agent';
  authorName: string;
  text: string;
  attachments?: ChatAttachment[];
}

export type CanvasNodeKind = 'note' | 'wireframe' | 'visual' | 'file' | 'frame';

export type GeneratedFileFormat = 'pdf' | 'txt' | 'md' | 'csv' | 'html';

export interface CanvasBoard {
  id: string;
  projectId: ProjectId;
  name: string;
  scope: 'initial' | 'feature';
  /** When this canvas was last finalized into the project plan. */
  finalizedAt?: string;
  /** Fingerprint of its cards at that moment, to tell when it has changed since. */
  finalizedHash?: string;
}

export interface CanvasNode {
  id: string;
  projectId: ProjectId;
  boardId: string;
  title: string;
  note: string;
  kind: CanvasNodeKind;
  authorId: MemberId | 'agent';
  generatedByModel?: AgentModelId;
  wireframeVariant?: 'faction-map' | 'arena-feed' | 'trade-board' | 'custom';
  fileMeta?: {
    filename: string;
    format: GeneratedFileFormat;
    sizeLabel: string;
    excerpt: string;
    savedToFiles?: boolean;
  };
  /** Served URL of the generated asset (HTML wireframe, SVG visual or file). */
  assetUrl?: string;
  status?: 'generating' | 'ready' | 'error';
  x: number;
  y: number;
  width?: number;
  height?: number;
  votes: number;
  milestone: string;
  comments: CanvasComment[];
}

export interface CanvasEdge {
  id: string;
  projectId: ProjectId;
  boardId: string;
  from: string;
  to: string;
}

export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  sizeLabel: string;
  url: string;
  /** True for AI-generated inline drafts kept out of Files until explicitly saved. */
  ephemeral?: boolean;
}

export interface CanvasRoomMessage {
  id: string;
  projectId: ProjectId;
  boardId: string;
  senderName: string;
  senderType: 'human' | 'agent';
  modelId?: AgentModelId;
  timestamp: string;
  text: string;
  replyTo?: { id: string; senderName: string; text: string };
  attachments?: ChatAttachment[];
  createdNodeId?: string;
  /** An AI reply still being written, or one that failed. */
  status?: 'thinking' | 'error';
  /** A card the AI thinks is worth adding; nothing is placed until someone presses Add to canvas. */
  suggestedCard?: { kind: Exclude<CanvasNodeKind, 'frame'>; title: string; note: string };
}

export interface DriveFileItem {
  id: string;
  projectId: ProjectId;
  parentId: string | null;
  name: string;
  kind: 'folder' | 'pdf' | 'txt' | 'md' | 'image' | 'html' | 'csv';
  sizeLabel: string;
  updatedAt: string;
  updatedBy: string;
  syncState: 'synced' | 'syncing' | 'local';
  previewText?: string;
  /** Bytes on disk for real uploads. */
  size?: number;
  mimeType?: string;
  /** Path relative to the project's file store. */
  storagePath?: string;
  remoteId?: string;
  remoteModified?: string;
  localModified?: string;
}

export interface CloudMirrorConfig {
  /** `local-folder` mirrors a folder that Google Drive for desktop or OneDrive already syncs. */
  provider: 'google-drive' | 'sharepoint' | 'local-folder' | 'none';
  /** For local-folder: which desktop app syncs the folder. */
  localSource?: 'google-drive' | 'onedrive' | 'sharepoint';
  folderName: string;
  folderUrl: string;
  twoWayEnabled: boolean;
  lastSynced: string;
  folderId?: string;
  driveId?: string;
  deltaToken?: string;
  lastError?: string;
  /** ISO time of the last completed two-way sync. */
  lastSyncedAt?: string;
}

export interface ConnectorItem {
  id: string;
  name: string;
  category: 'Core' | 'Storage' | 'MCP' | 'Bridge';
  status: 'connected' | 'available';
  detail: string;
  kind?: 'native' | 'mcp' | 'composio';
  url?: string;
  tools?: string[];
}

export interface ChatQuestionOption {
  id: string;
  label: string;
  summary: string;
}

export interface ChatMessage {
  id: string;
  role: 'human' | 'agent';
  senderName: string;
  senderHandle?: string;
  runnerId?: AgentModelId;
  timestamp: string;
  text: string;
  attachments?: ChatAttachment[];
  linkedTaskId?: string;
  filesTouched?: string[];
  question?: {
    id: string;
    prompt: string;
    options: ChatQuestionOption[];
    resolvedOptionId?: string;
    resolvedBy?: string;
    targetContextId?: string;
    unblocksTaskId?: string;
    /** Member id the question is for. Defaults to the task reviewer, then the owner. */
    to?: string;
    /** The person may answer in their own words instead of picking an option. */
    free?: boolean;
    answerText?: string;
    answeredById?: string;
    /** Answered by the person's AI on their behalf, never shown as their own words. */
    answeredByAi?: boolean;
  };
  streaming?: boolean;
  /** True when generated by the offline/local simulation runner with no real repo edits. */
  simulated?: boolean;
  quotaWarning?: {
    remainingPercent: number;
    branch: string;
    testsStatus: string;
    handedOffTo?: AgentModelId;
  };
}

export interface AgentThread {
  id: string;
  projectId: ProjectId;
  title: string;
  runnerId: AgentModelId;
  reasoning?: ReasoningEffort;
  linkedTaskId?: string;
  branch?: string;
  status: 'active' | 'waiting-input' | 'idle';
  updatedAt: string;
  messages: ChatMessage[];
}

export interface HumanMessage {
  id: string;
  role: 'human' | 'agent';
  senderId?: string;
  senderName: string;
  senderHandle?: string;
  runnerId?: AgentModelId;
  timestamp: string;
  text: string;
  attachments?: ChatAttachment[];
  mentions?: string[];
  /** Member name when an AI replied as someone's delegate. */
  byDelegateFor?: string;
  linkedTaskId?: string;
  linkedContextId?: string;
  streaming?: boolean;
}

export interface HumanChannel {
  id: string;
  projectId: ProjectId;
  name: string;
  topic?: string;
  updatedAt: string;
  messages: HumanMessage[];
}

export interface DocSuggestion {
  id: string;
  author: string;
  createdAt: string;
  beforeText: string;
  afterText: string;
  reason: string;
  status: 'pending' | 'accepted' | 'rejected';
}

export interface DocComment {
  id: string;
  author: string;
  timestamp: string;
  quote?: string;
  body: string;
  resolved: boolean;
}

export interface ContextDoc {
  id: string;
  projectId: ProjectId;
  section: 'Product Overview' | 'Feature Context';
  title: string;
  updatedAt: string;
  updatedBy: string;
  summary: string;
  blocks: { heading: string; body: string }[];
  suggestions: DocSuggestion[];
  comments: DocComment[];
  /** The canvas that produced this doc, when Finalize made it. */
  sourceBoardId?: string;
}

export interface BlueprintDoc {
  id: string;
  projectId: ProjectId;
  category: 'Containers' | 'Components' | 'Feature Blueprints';
  title: string;
  updatedAt: string;
  summary: string;
  files: string[];
  body: string;
  mermaidDiagram: {
    nodes: { id: string; label: string; sub: string; x: number; y: number }[];
    edges: { from: string; to: string; label?: string }[];
  };
  suggestions: DocSuggestion[];
  sourceBoardId?: string;
  /** A feature blueprint points at the project's main blueprint. */
  parentId?: string;
}

export type TaskStatus = 'Backlog' | 'Ready' | 'In progress' | 'In review' | 'Done';

export interface TaskChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface TaskComment {
  id: string;
  authorId: MemberId;
  timestamp: string;
  body: string;
}

export interface TaskAiReviewFinding {
  file?: string;
  line?: number;
  severity: 'high' | 'medium' | 'low';
  note: string;
}

export interface TaskAiReview {
  verdict: 'approve' | 'changes';
  summary: string;
  findings: TaskAiReviewFinding[];
  reviewerRunnerId: AgentModelId;
  reviewerName: string;
  reviewedAt: string;
  simulated?: boolean;
}

export interface TaskItem {
  id: string;
  projectId: ProjectId;
  title: string;
  milestone: string;
  status: TaskStatus;
  assigneeId: MemberId;
  dueDate?: string;
  runnerId?: AgentModelId;
  reasoning?: ReasoningEffort;
  description: string;
  checklist: TaskChecklistItem[];
  comments: TaskComment[];
  linkedContextId?: string;
  linkedBlueprintId?: string;
  /** The canvas whose Finalize created this task. */
  sourceBoardId?: string;
  /** Fingerprint of the task as Finalize wrote it; a mismatch means someone edited it by hand. */
  generatedHash?: string;
  blockedQuestion?: string;
  /** Reviews the agent's work and answers its questions. Falls back to the owner. */
  reviewerId?: MemberId;
  /** Hold the agent after an answer until the assignee approves. Unset uses the person's or team's default. */
  askBeforeResume?: boolean;
  /** Where the task's comment box sends by default. */
  sendTarget?: 'agent' | 'assignee' | 'none';
  /** Automatic resumes in a row since a person last ran the agent. */
  autoResumes?: number;
  /** A resume waiting for the assignee to approve. */
  heldRun?: { prompt: string; reason: string; createdAt: number };
  branch?: string;
  pr?: {
    number: number;
    title: string;
    url?: string;
    state?: 'open' | 'closed' | 'merged';
    checksPassing: boolean;
    checksStatus?: 'passing' | 'running' | 'failing';
    approvedBy: MemberId[];
    merged: boolean;
    mergeableState?: string;
    blockedReason?: string;
    syncedCommentIds?: string[];
  };
  handoffNote?: {
    fromRunner: AgentModelId;
    quotaRemaining: number;
    summary: string;
    switchedTo?: AgentModelId;
  };
  aiReview?: TaskAiReview;
  /** Task IDs that must reach Done before this task can be dispatched. */
  blockedBy?: string[];
  /** Automatically dispatch this task when Ready and unblocked. */
  autoRun?: boolean;
  githubIssue?: { number: number; url: string; state: 'open' | 'closed' };
  startWeek: number;
  durationWeeks: number;
}

export interface FeedbackItem {
  id: string;
  projectId: ProjectId;
  reporter: string;
  createdAt: string;
  status: 'To process' | 'Processed' | 'Ignored';
  content: string;
  quote?: string;
  themeId?: string;
  linkedTaskId?: string;
}

export interface FeedbackTheme {
  id: string;
  projectId: ProjectId;
  title: string;
  brief: string;
  status: 'Unresolved' | 'Planned' | 'Resolved';
  quotes: { id: string; text: string; reporter: string }[];
  linkedTaskId?: string;
}

export interface Project {
  id: ProjectId;
  name: string;
  summary: string;
  floorplanSlug: string;
  /** Set when the Floorplan was compiled at runtime (served by the Strata server). */
  floorplanUrl?: string;
  /** Optional scan notice (e.g. when a repo uses a server style without framework route detection). */
  floorplanNote?: string;
  repoUrl?: string;
  repoPath?: string;
  /** True when Strata created and manages the local git repo in dataDir/repos/. */
  repoManaged?: boolean;
  /** Saved start command for Preview when auto-detection cannot infer one. */
  previewCommand?: string;
  milestones: string[];
  isOnboarding: boolean;
  /** Appointed project head/lead who receives escalations by default; falls back to workspace owner. */
  leadMemberId?: MemberId;
  /** Run an automatic second-model AI review when a task enters In review (defaults to true). */
  aiReviewEnabled?: boolean;
  /** Maximum number of concurrent auto-run agent tasks for this project (defaults to 2). */
  maxConcurrentRuns?: number;
  /** Optional per-project access list; guests only see projects where they are listed. */
  access?: { memberId: string; role: 'editor' | 'viewer' }[];
  /** Two-way GitHub issues sync configuration. */
  issueSync?: { enabled: boolean; label?: string; lastSyncedAt?: string };
  cloudMirror: CloudMirrorConfig;
}

export type ScheduleCadence = 'hourly' | 'daily' | 'weekly';

export interface AgentSchedule {
  id: string;
  projectId: ProjectId;
  title: string;
  prompt: string;
  runnerId: AgentModelId;
  cadence: ScheduleCadence;
  hourUtc?: number;
  dayOfWeek?: number;
  enabled: boolean;
  lastRunAt?: string;
  nextRunAt: string;
}

export interface AgentRunnerStatus extends AgentRunner {
  available: boolean;
  /** The specific model this runner uses, chosen per provider in the model picker. */
  model?: string;
  /** Reasoning effort chosen per provider in the model picker. */
  reasoning?: ReasoningEffort;
  /** Set while every account for this provider has hit its usage limit. */
  limitedUntil?: string;
  /** How many accounts this provider can rotate through. */
  accounts?: number;
  backend: 'claude-cli' | 'codex-cli' | 'gemini-cli' | 'anthropic-api' | 'openai-api' | 'gemini-api' | 'local';
}

export type CollectionName =
  | 'projects'
  | 'boards'
  | 'nodes'
  | 'edges'
  | 'roomMessages'
  | 'files'
  | 'connectors'
  | 'threads'
  | 'channels'
  | 'contextDocs'
  | 'blueprints'
  | 'tasks'
  | 'feedback'
  | 'themes'
  | 'inbox';

export interface CollectionMap {
  projects: Project;
  boards: CanvasBoard;
  nodes: CanvasNode;
  edges: CanvasEdge;
  roomMessages: CanvasRoomMessage;
  files: DriveFileItem;
  connectors: ConnectorItem;
  threads: AgentThread;
  channels: HumanChannel;
  contextDocs: ContextDoc;
  blueprints: BlueprintDoc;
  tasks: TaskItem;
  feedback: FeedbackItem;
  themes: FeedbackTheme;
  inbox: InboxItem;
}

/** Something waiting on one person: an agent question, a held run, a review, a mention or a note. */
export interface InboxItem {
  id: string;
  projectId: ProjectId;
  recipientId: MemberId;
  kind: 'question' | 'held' | 'review' | 'note' | 'mention';
  title: string;
  body?: string;
  taskId?: string;
  threadId?: string;
  messageId?: string;
  channelId?: string;
  boardId?: string;
  contextId?: string;
  senderId?: string;
  senderName?: string;
  createdAt: number;
  readAt?: number;
  doneAt?: number;
  doneBy?: string;
  /** Set on notes that record an answer the person's AI gave. */
  aiAnswer?: boolean;
  /** Structured trace metadata for AI delegate briefings & overrides. */
  aiMeta?: {
    delegateModel?: string;
    matchedRule?: string;
    rationale?: string;
    overridden?: boolean;
    overriddenAt?: number;
    overrideText?: string;
    questionPrompt?: string;
  };
}

export type AutoApproveCategory = 'naming' | 'tests' | 'ui-polish' | 'docs' | 'tooling';
export type EscalateCategory = 'schema' | 'auth-security' | 'api-breaking' | 'billing' | 'scope';

/** Per-person Inbox & AI Delegate preferences. */
export interface InboxPrefs {
  askBeforeResume: 'team' | 'always' | 'never';
  autoAnswer: {
    enabled: boolean;
    rules: string;
    delegateRunnerId?: AgentModelId;
    delegateReasoning?: ReasoningEffort;
    autoApprove?: AutoApproveCategory[];
    escalate?: EscalateCategory[];
    handleTeammateQuestions?: boolean;
  };
  emailDigest?: 'off' | 'immediate' | 'daily';
  digestHourUtc?: number;
  slackChannel?: string;
}

export type Change =
  | { collection: CollectionName; op: 'upsert'; item: { id: string } }
  | { collection: CollectionName; op: 'delete'; id: string };

export type WorkspaceSnapshot = { [K in CollectionName]: CollectionMap[K][] } & {
  members: Member[];
  runners: AgentRunnerStatus[];
  onboardingComplete: boolean;
};

export type ProviderKey = 'claude' | 'codex' | 'gemini' | 'github' | 'google' | 'microsoft';

export interface ProviderStatus {
  key: ProviderKey;
  name: string;
  connected: boolean;
  /** How the connection is made: a detected CLI session, OAuth, or an API key. */
  method: 'cli' | 'oauth' | 'api-key' | 'none';
  cliDetected: boolean;
  oauthConfigured: boolean;
  detail: string;
  /** Google Drive for desktop or OneDrive folder found on this computer (no OAuth app needed). */
  syncFolder?: string;
}

export interface ClarifyQuestion {
  id: string;
  question: string;
  options: string[];
}

export interface FinalizeBrief {
  title: string;
  summary: string;
  scope: { title: string; note: string }[];
}

export interface PlanTask {
  /** Stable key inside one plan. */
  key: string;
  /** Set when this row is an existing task from the same canvas. */
  existingId?: string;
  title: string;
  description: string;
  checklist: string[];
  milestone: string;
  /** Started, assigned or edited by hand: kept as it is and flagged, never changed by Finalize. */
  locked?: boolean;
  lockReason?: string;
}

/** setup: the project's first plan. add: a new canvas adds a feature. update: the same canvas again. */
export type PlanMode = 'setup' | 'add' | 'update';

export interface FinalizePlan {
  mode: PlanMode;
  milestones: string[];
  tasks: PlanTask[];
}

export interface PlanImpact {
  adds: number;
  newMilestones: number;
  updates: number;
  removes: number;
  kept: number;
  untouched: number;
}

export interface PlanIssue {
  text: string;
  taskKey?: string;
}

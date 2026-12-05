export type ModuleId =
  | 'canvas'
  | 'agents'
  | 'context'
  | 'blueprints'
  | 'tasks'
  | 'files'
  | 'feedback';

export type ProjectId = string;

/** Seeded members are 'anan', 'jaime' and 'nuha'; accounts created in Team mode get generated ids. */
export type MemberId = string;

export type AgentModelId = 'claude-opus' | 'codex' | 'gemini' | 'fable';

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
}

export interface CanvasComment {
  id: string;
  authorId: MemberId | 'agent';
  authorName: string;
  text: string;
}

export type CanvasNodeKind = 'note' | 'wireframe' | 'visual' | 'file';

export type GeneratedFileFormat = 'pdf' | 'txt' | 'md' | 'csv' | 'html';

export interface CanvasBoard {
  id: string;
  projectId: ProjectId;
  name: string;
  scope: 'initial' | 'feature';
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
  wireframeVariant?: 'custom';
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

export interface CanvasRoomMessage {
  id: string;
  projectId: ProjectId;
  boardId: string;
  senderName: string;
  senderType: 'human' | 'agent';
  modelId?: AgentModelId;
  timestamp: string;
  text: string;
  createdNodeId?: string;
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
  };
  streaming?: boolean;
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
  linkedTaskId?: string;
  branch?: string;
  status: 'active' | 'waiting-input' | 'idle';
  updatedAt: string;
  messages: ChatMessage[];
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

export interface TaskItem {
  id: string;
  projectId: ProjectId;
  title: string;
  milestone: string;
  status: TaskStatus;
  assigneeId: MemberId;
  dueDate?: string;
  runnerId?: AgentModelId;
  description: string;
  checklist: TaskChecklistItem[];
  comments: TaskComment[];
  linkedContextId?: string;
  linkedBlueprintId?: string;
  blockedQuestion?: string;
  branch?: string;
  pr?: {
    number: number;
    title: string;
    checksPassing: boolean;
    approvedBy: MemberId[];
    merged: boolean;
  };
  handoffNote?: {
    fromRunner: AgentModelId;
    summary: string;
    switchedTo?: AgentModelId;
  };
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
  repoUrl?: string;
  repoPath?: string;
  milestones: string[];
  isOnboarding: boolean;
  cloudMirror: CloudMirrorConfig;
}

export interface AgentRunnerStatus extends AgentRunner {
  available: boolean;
  /** The specific model this runner uses, chosen per provider in the model picker. */
  model?: string;
  /** Connected accounts that can run this model right now. */
  accounts: number;
  /** Every connected account for this provider has hit a usage limit. */
  limited: boolean;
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
  | 'contextDocs'
  | 'blueprints'
  | 'tasks'
  | 'feedback'
  | 'themes';

export interface CollectionMap {
  projects: Project;
  boards: CanvasBoard;
  nodes: CanvasNode;
  edges: CanvasEdge;
  roomMessages: CanvasRoomMessage;
  files: DriveFileItem;
  connectors: ConnectorItem;
  threads: AgentThread;
  contextDocs: ContextDoc;
  blueprints: BlueprintDoc;
  tasks: TaskItem;
  feedback: FeedbackItem;
  themes: FeedbackTheme;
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
  /** Claude, Codex and Gemini can each have several accounts. */
  accounts?: AiAccountView[];
}

export interface AiAccountView {
  id: string;
  label: string;
  /** `token` is a Claude subscription token from `claude setup-token`. */
  method: 'cli' | 'api-key' | 'token';
  /** Shared with the whole workspace, rather than one person's own account. */
  shared: boolean;
  /** The viewer may remove it: their own account, or a shared one if they own the workspace. */
  canRemove: boolean;
  /** Codex browser sign-in in progress: open this link and enter the code. */
  device?: { url: string; code: string; expiresAt: number };
  /** For CLI accounts: the command that signs this account in. */
  signInCommand?: string;
  signedIn: boolean;
  /** Epoch ms until which this account is skipped after a usage limit. */
  limitedUntil?: number;
  keyHint?: string;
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

import { sqliteTable, text, integer, real, index } from 'drizzle-orm/sqlite-core';

const json = <T>(name: string) => text(name, { mode: 'json' }).$type<T>();

export const projects = sqliteTable('projects', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  summary: text('summary').notNull().default(''),
  floorplanSlug: text('floorplan_slug').notNull(),
  floorplanUrl: text('floorplan_url'),
  repoUrl: text('repo_url'),
  repoPath: text('repo_path'),
  milestones: json<string[]>('milestones').notNull(),
  isOnboarding: integer('is_onboarding', { mode: 'boolean' }).notNull().default(false),
  cloudMirror: json<Record<string, unknown>>('cloud_mirror').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const members = sqliteTable('members', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  handle: text('handle').notNull(),
  role: text('role').notNull(),
  initials: text('initials').notNull(),
});

export const canvasBoards = sqliteTable('canvas_boards', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull(),
  name: text('name').notNull(),
  scope: text('scope').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const canvasNodes = sqliteTable(
  'canvas_nodes',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id').notNull(),
    boardId: text('board_id').notNull(),
    title: text('title').notNull(),
    note: text('note').notNull().default(''),
    kind: text('kind').notNull(),
    authorId: text('author_id').notNull(),
    generatedByModel: text('generated_by_model'),
    wireframeVariant: text('wireframe_variant'),
    fileMeta: json<Record<string, unknown>>('file_meta'),
    assetUrl: text('asset_url'),
    status: text('status'),
    x: real('x').notNull(),
    y: real('y').notNull(),
    votes: integer('votes').notNull().default(0),
    milestone: text('milestone').notNull().default(''),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [index('canvas_nodes_board').on(t.boardId)]
);

export const canvasEdges = sqliteTable('canvas_edges', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull(),
  boardId: text('board_id').notNull(),
  fromId: text('from_id').notNull(),
  toId: text('to_id').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const canvasComments = sqliteTable('canvas_comments', {
  id: text('id').primaryKey(),
  nodeId: text('node_id').notNull(),
  authorId: text('author_id').notNull(),
  authorName: text('author_name').notNull(),
  text: text('text').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const canvasRoomMessages = sqliteTable('canvas_room_messages', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull(),
  boardId: text('board_id').notNull(),
  senderName: text('sender_name').notNull(),
  senderType: text('sender_type').notNull(),
  modelId: text('model_id'),
  timestamp: text('timestamp').notNull(),
  text: text('text').notNull(),
  createdNodeId: text('created_node_id'),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const driveFiles = sqliteTable('drive_files', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull(),
  parentId: text('parent_id'),
  name: text('name').notNull(),
  kind: text('kind').notNull(),
  sizeLabel: text('size_label').notNull(),
  updatedAt: text('updated_at').notNull(),
  updatedBy: text('updated_by').notNull(),
  syncState: text('sync_state').notNull(),
  previewText: text('preview_text'),
  size: integer('size'),
  mimeType: text('mime_type'),
  storagePath: text('storage_path'),
  remoteId: text('remote_id'),
  remoteModified: text('remote_modified'),
  localModified: text('local_modified'),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const connectors = sqliteTable('connectors', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  category: text('category').notNull(),
  status: text('status').notNull(),
  detail: text('detail').notNull(),
  kind: text('kind'),
  url: text('url'),
  tools: json<string[]>('tools'),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const agentThreads = sqliteTable('agent_threads', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull(),
  title: text('title').notNull(),
  runnerId: text('runner_id').notNull(),
  linkedTaskId: text('linked_task_id'),
  branch: text('branch'),
  worktreePath: text('worktree_path'),
  status: text('status').notNull(),
  updatedAt: text('updated_at').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const chatMessages = sqliteTable(
  'chat_messages',
  {
    id: text('id').primaryKey(),
    threadId: text('thread_id').notNull(),
    role: text('role').notNull(),
    senderName: text('sender_name').notNull(),
    senderHandle: text('sender_handle'),
    runnerId: text('runner_id'),
    timestamp: text('timestamp').notNull(),
    text: text('text').notNull(),
    linkedTaskId: text('linked_task_id'),
    filesTouched: json<string[]>('files_touched'),
    question: json<Record<string, unknown>>('question'),
    quotaWarning: json<Record<string, unknown>>('quota_warning'),
    streaming: integer('streaming', { mode: 'boolean' }),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [index('chat_messages_thread').on(t.threadId)]
);

export const contextDocs = sqliteTable('context_docs', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull(),
  section: text('section').notNull(),
  title: text('title').notNull(),
  updatedAt: text('updated_at').notNull(),
  updatedBy: text('updated_by').notNull(),
  summary: text('summary').notNull(),
  blocks: json<{ heading: string; body: string }[]>('blocks').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const blueprints = sqliteTable('blueprints', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull(),
  category: text('category').notNull(),
  title: text('title').notNull(),
  updatedAt: text('updated_at').notNull(),
  summary: text('summary').notNull(),
  files: json<string[]>('files').notNull(),
  body: text('body').notNull(),
  mermaidDiagram: json<Record<string, unknown>>('mermaid_diagram').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
});

/** Tracked suggestions belong to either a context doc or a blueprint (`docId`). */
export const docSuggestions = sqliteTable('doc_suggestions', {
  id: text('id').primaryKey(),
  docId: text('doc_id').notNull(),
  author: text('author').notNull(),
  createdAt: text('created_at').notNull(),
  beforeText: text('before_text').notNull(),
  afterText: text('after_text').notNull(),
  reason: text('reason').notNull(),
  status: text('status').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const docComments = sqliteTable('doc_comments', {
  id: text('id').primaryKey(),
  docId: text('doc_id').notNull(),
  author: text('author').notNull(),
  timestamp: text('timestamp').notNull(),
  quote: text('quote'),
  body: text('body').notNull(),
  resolved: integer('resolved', { mode: 'boolean' }).notNull().default(false),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const tasks = sqliteTable('tasks', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull(),
  title: text('title').notNull(),
  milestone: text('milestone').notNull(),
  status: text('status').notNull(),
  assigneeId: text('assignee_id').notNull(),
  dueDate: text('due_date'),
  runnerId: text('runner_id'),
  description: text('description').notNull(),
  checklist: json<{ id: string; text: string; done: boolean }[]>('checklist').notNull(),
  comments: json<{ id: string; authorId: string; timestamp: string; body: string }[]>('comments').notNull(),
  linkedContextId: text('linked_context_id'),
  linkedBlueprintId: text('linked_blueprint_id'),
  blockedQuestion: text('blocked_question'),
  branch: text('branch'),
  pr: json<Record<string, unknown>>('pr'),
  handoffNote: json<Record<string, unknown>>('handoff_note'),
  startWeek: integer('start_week').notNull(),
  durationWeeks: integer('duration_weeks').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const feedbackItems = sqliteTable('feedback_items', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull(),
  reporter: text('reporter').notNull(),
  createdAt: text('created_at').notNull(),
  status: text('status').notNull(),
  content: text('content').notNull(),
  quote: text('quote'),
  themeId: text('theme_id'),
  linkedTaskId: text('linked_task_id'),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const feedbackThemes = sqliteTable('feedback_themes', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull(),
  title: text('title').notNull(),
  brief: text('brief').notNull(),
  status: text('status').notNull(),
  quotes: json<{ id: string; text: string; reporter: string }[]>('quotes').notNull(),
  linkedTaskId: text('linked_task_id'),
  sortOrder: integer('sort_order').notNull().default(0),
});

/** Reporting API keys for `POST /v2/reporting-api/feedback`. */
export const apiKeys = sqliteTable('api_keys', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull(),
  label: text('label').notNull(),
  key: text('key').notNull().unique(),
  createdAt: text('created_at').notNull(),
});

/** OAuth tokens and provider API keys, stored locally on the self-hosted server. */
export const providerCredentials = sqliteTable('provider_credentials', {
  provider: text('provider').primaryKey(),
  method: text('method').notNull(),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  expiresAt: integer('expires_at'),
  account: text('account'),
  updatedAt: text('updated_at').notNull(),
});

/**
 * Several Claude, Codex or Gemini accounts. CLI accounts each sign in inside their own config
 * folder. `memberId` is the person the account belongs to; null means shared with everyone.
 */
export const aiAccounts = sqliteTable('ai_accounts', {
  id: text('id').primaryKey(),
  provider: text('provider').notNull(),
  memberId: text('member_id'),
  label: text('label').notNull(),
  method: text('method').notNull(),
  configDir: text('config_dir'),
  apiKey: text('api_key'),
  limitedUntil: integer('limited_until'),
  createdAt: text('created_at').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: json<unknown>('value'),
});

/** Workspace accounts. Only used in Team and Public modes; Just me mode needs no sign-in. */
export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  memberId: text('member_id').notNull(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: text('role').notNull(),
  createdAt: text('created_at').notNull(),
});

/** Signed-in browser sessions. `id` is the SHA-256 of the cookie token, never the token itself. */
export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
});

/** One-time invite links. `id` is the SHA-256 of the link token. */
export const invites = sqliteTable('invites', {
  id: text('id').primaryKey(),
  role: text('role').notNull(),
  createdBy: text('created_by').notNull(),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  usedAt: integer('used_at'),
  usedBy: text('used_by'),
});

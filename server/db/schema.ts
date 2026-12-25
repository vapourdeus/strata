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
  repoManaged: integer('repo_managed', { mode: 'boolean' }),
  previewCommand: text('preview_command'),
  milestones: json<string[]>('milestones').notNull(),
  isOnboarding: integer('is_onboarding', { mode: 'boolean' }).notNull().default(false),
  leadMemberId: text('lead_member_id'),
  aiReviewEnabled: integer('ai_review_enabled', { mode: 'boolean' }),
  maxConcurrentRuns: integer('max_concurrent_runs'),
  access: json<{ memberId: string; role: 'editor' | 'viewer' }[]>('access'),
  issueSync: json<{ enabled: boolean; label?: string; lastSyncedAt?: string }>('issue_sync'),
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
  finalizedAt: text('finalized_at'),
  finalizedHash: text('finalized_hash'),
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
    width: real('width'),
    height: real('height'),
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
  attachments: json<Record<string, unknown>[]>('attachments'),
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
  replyTo: json<{ id: string; senderName: string; text: string }>('reply_to'),
  attachments: json<Record<string, unknown>[]>('attachments'),
  createdNodeId: text('created_node_id'),
  status: text('status'),
  suggestedCard: json<Record<string, unknown>>('suggested_card'),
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
  reasoning: text('reasoning'),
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
    replyTo: json<{ id: string; senderName: string; text: string }>('reply_to'),
    attachments: json<Record<string, unknown>[]>('attachments'),
    linkedTaskId: text('linked_task_id'),
    filesTouched: json<string[]>('files_touched'),
    question: json<Record<string, unknown>>('question'),
    quotaWarning: json<Record<string, unknown>>('quota_warning'),
    streaming: integer('streaming', { mode: 'boolean' }),
    simulated: integer('simulated', { mode: 'boolean' }),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [index('chat_messages_thread').on(t.threadId)]
);

export const humanChannels = sqliteTable('human_channels', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull(),
  name: text('name').notNull(),
  topic: text('topic'),
  updatedAt: text('updated_at').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const humanMessages = sqliteTable(
  'human_messages',
  {
    id: text('id').primaryKey(),
    channelId: text('channel_id').notNull(),
    role: text('role').notNull(),
    senderId: text('sender_id'),
    senderName: text('sender_name').notNull(),
    senderHandle: text('sender_handle'),
    runnerId: text('runner_id'),
    timestamp: text('timestamp').notNull(),
    text: text('text').notNull(),
    replyTo: json<{ id: string; senderName: string; text: string }>('reply_to'),
    attachments: json<Record<string, unknown>[]>('attachments'),
    mentions: json<string[]>('mentions'),
    byDelegateFor: text('by_delegate_for'),
    linkedTaskId: text('linked_task_id'),
    linkedContextId: text('linked_context_id'),
    streaming: integer('streaming', { mode: 'boolean' }),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [index('human_messages_channel').on(t.channelId)]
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
  sourceBoardId: text('source_board_id'),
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
  sourceBoardId: text('source_board_id'),
  parentId: text('parent_id'),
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
  reasoning: text('reasoning'),
  description: text('description').notNull(),
  checklist: json<{ id: string; text: string; done: boolean }[]>('checklist').notNull(),
  comments: json<{ id: string; authorId: string; timestamp: string; body: string }[]>('comments').notNull(),
  linkedContextId: text('linked_context_id'),
  linkedBlueprintId: text('linked_blueprint_id'),
  sourceBoardId: text('source_board_id'),
  generatedHash: text('generated_hash'),
  blockedQuestion: text('blocked_question'),
  reviewerId: text('reviewer_id'),
  askBeforeResume: integer('ask_before_resume', { mode: 'boolean' }),
  sendTarget: text('send_target'),
  autoResumes: integer('auto_resumes'),
  heldRun: json<{ prompt: string; reason: string; createdAt: number }>('held_run'),
  branch: text('branch'),
  pr: json<Record<string, unknown>>('pr'),
  handoffNote: json<Record<string, unknown>>('handoff_note'),
  aiReview: json<Record<string, unknown>>('ai_review'),
  blockedBy: json<string[]>('blocked_by'),
  autoRun: integer('auto_run', { mode: 'boolean' }),
  githubIssue: json<{ number: number; url: string; state: 'open' | 'closed' }>('github_issue'),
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

export const inboxItems = sqliteTable('inbox_items', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull(),
  recipientId: text('recipient_id').notNull(),
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  body: text('body'),
  taskId: text('task_id'),
  threadId: text('thread_id'),
  messageId: text('message_id'),
  channelId: text('channel_id'),
  boardId: text('board_id'),
  contextId: text('context_id'),
  senderId: text('sender_id'),
  senderName: text('sender_name'),
  createdAt: integer('created_at').notNull(),
  readAt: integer('read_at'),
  doneAt: integer('done_at'),
  doneBy: text('done_by'),
  aiAnswer: integer('ai_answer', { mode: 'boolean' }),
  aiMeta: json<Record<string, unknown>>('ai_meta'),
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

/** Audit log of workspace mutations and authentication events. */
export const auditLog = sqliteTable(
  'audit_log',
  {
    id: text('id').primaryKey(),
    timestamp: integer('timestamp').notNull(),
    actorId: text('actor_id'),
    actorName: text('actor_name'),
    action: text('action').notNull(),
    collection: text('collection'),
    entityId: text('entity_id'),
    projectId: text('project_id'),
    detail: text('detail'),
  },
  (t) => [index('audit_log_ts').on(t.timestamp), index('audit_log_project').on(t.projectId)]
);

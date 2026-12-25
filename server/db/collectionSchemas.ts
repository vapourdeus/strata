/* Per-collection Zod schemas derived from src/types/strata.ts for typed collection writes. */
import { z } from 'zod';
import type { CollectionName } from '../../src/types/strata';

const idStr = z.string().min(1).max(200);
const modelId = z.enum(['claude-opus', 'codex', 'gemini', 'fable']);
const reasoning = z.enum(['low', 'medium', 'high', 'max']);
const canvasNodeKind = z.enum(['note', 'wireframe', 'visual', 'file', 'frame']);
const generatedFileFormat = z.enum(['pdf', 'txt', 'md', 'csv', 'html']);
const taskStatus = z.enum(['Backlog', 'Ready', 'In progress', 'In review', 'Done']);

const chatAttachment = z.object({
  id: idStr,
  name: z.string().max(400),
  mimeType: z.string().max(200),
  sizeLabel: z.string().max(80),
  url: z.string().max(2000),
  ephemeral: z.boolean().optional(),
});

const replyTo = z.object({
  id: z.string().max(200),
  senderName: z.string().max(200),
  text: z.string().max(4000),
});

const cloudMirror = z.object({
  provider: z.enum(['google-drive', 'sharepoint', 'local-folder', 'none']),
  localSource: z.enum(['google-drive', 'onedrive', 'sharepoint']).optional(),
  folderName: z.string().max(400),
  folderUrl: z.string().max(2000),
  twoWayEnabled: z.boolean(),
  lastSynced: z.string().max(200),
  folderId: z.string().max(400).optional(),
  driveId: z.string().max(400).optional(),
  deltaToken: z.string().max(2000).optional(),
  lastError: z.string().max(2000).optional(),
  lastSyncedAt: z.string().max(200).optional(),
});

const docSuggestion = z.object({
  id: idStr,
  author: z.string().max(200),
  createdAt: z.string().max(200),
  beforeText: z.string().max(50_000),
  afterText: z.string().max(50_000),
  reason: z.string().max(4000),
  status: z.enum(['pending', 'accepted', 'rejected']),
});

const docComment = z.object({
  id: idStr,
  author: z.string().max(200),
  timestamp: z.string().max(200),
  quote: z.string().max(4000).optional(),
  body: z.string().max(20_000),
  resolved: z.boolean(),
});

const canvasComment = z.object({
  id: idStr,
  authorId: z.string().max(200),
  authorName: z.string().max(200),
  text: z.string().max(20_000),
  attachments: z.array(chatAttachment).max(20).optional(),
});

const chatQuestionOption = z.object({
  id: idStr,
  label: z.string().max(200),
  summary: z.string().max(1000),
});

const chatMessage = z.object({
  id: idStr,
  role: z.enum(['human', 'agent']),
  senderName: z.string().max(200),
  senderHandle: z.string().max(200).optional(),
  runnerId: modelId.optional(),
  timestamp: z.string().max(200),
  text: z.string().max(100_000),
  attachments: z.array(chatAttachment).max(20).optional(),
  linkedTaskId: z.string().max(200).optional(),
  filesTouched: z.array(z.string().max(500)).max(200).optional(),
  question: z
    .object({
      id: idStr,
      prompt: z.string().max(2000),
      options: z.array(chatQuestionOption).max(12),
      resolvedOptionId: z.string().max(200).optional(),
      resolvedBy: z.string().max(200).optional(),
      targetContextId: z.string().max(200).optional(),
      unblocksTaskId: z.string().max(200).optional(),
      to: z.string().max(200).optional(),
      free: z.boolean().optional(),
      answerText: z.string().max(10_000).optional(),
      answeredById: z.string().max(200).optional(),
      answeredByAi: z.boolean().optional(),
    })
    .optional(),
  streaming: z.boolean().optional(),
  simulated: z.boolean().optional(),
  quotaWarning: z
    .object({
      remainingPercent: z.number(),
      branch: z.string().max(200),
      testsStatus: z.string().max(400),
      handedOffTo: modelId.optional(),
    })
    .optional(),
});

const humanMessage = z.object({
  id: idStr,
  role: z.enum(['human', 'agent']),
  senderId: z.string().max(200).optional(),
  senderName: z.string().max(200),
  senderHandle: z.string().max(200).optional(),
  runnerId: modelId.optional(),
  timestamp: z.string().max(200),
  text: z.string().max(100_000),
  attachments: z.array(chatAttachment).max(20).optional(),
  mentions: z.array(z.string().max(200)).max(50).optional(),
  byDelegateFor: z.string().max(200).optional(),
  linkedTaskId: z.string().max(200).optional(),
  linkedContextId: z.string().max(200).optional(),
  streaming: z.boolean().optional(),
});

export const COLLECTION_SCHEMAS: Record<CollectionName, z.ZodType<Record<string, unknown>>> = {
  projects: z.object({
    id: idStr,
    name: z.string().min(1).max(200),
    summary: z.string().max(4000).default(''),
    floorplanSlug: z.string().max(200).default(''),
    floorplanUrl: z.string().max(1000).optional(),
    floorplanNote: z.string().max(1000).optional(),
    repoUrl: z.string().max(1000).optional(),
    repoPath: z.string().max(1000).optional(),
    repoManaged: z.boolean().optional(),
    previewCommand: z.string().max(500).optional(),
    milestones: z.array(z.string().max(200)).max(100).default([]),
    isOnboarding: z.boolean().default(false),
    leadMemberId: z.string().max(200).optional(),
    maxConcurrentRuns: z.number().int().min(1).max(20).optional(),
    cloudMirror,
  }),

  boards: z.object({
    id: idStr,
    projectId: idStr,
    name: z.string().min(1).max(200),
    scope: z.enum(['initial', 'feature']),
    finalizedAt: z.string().max(200).optional(),
    finalizedHash: z.string().max(200).optional(),
  }),

  nodes: z.object({
    id: idStr,
    projectId: idStr,
    boardId: idStr,
    title: z.string().max(500),
    note: z.string().max(50_000).default(''),
    kind: canvasNodeKind,
    authorId: z.string().max(200),
    generatedByModel: modelId.optional(),
    wireframeVariant: z.enum(['faction-map', 'arena-feed', 'trade-board', 'custom']).optional(),
    fileMeta: z
      .object({
        filename: z.string().max(400),
        format: generatedFileFormat,
        sizeLabel: z.string().max(80),
        excerpt: z.string().max(10_000),
        savedToFiles: z.boolean().optional(),
      })
      .optional(),
    assetUrl: z.string().max(2000).optional(),
    status: z.enum(['generating', 'ready', 'error']).optional(),
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().positive().max(20_000).optional(),
    height: z.number().finite().positive().max(20_000).optional(),
    votes: z.number().int().min(0).default(0),
    milestone: z.string().max(200).default(''),
    comments: z.array(canvasComment).max(500).default([]),
  }),

  edges: z.object({
    id: idStr,
    projectId: idStr,
    boardId: idStr,
    from: idStr,
    to: idStr,
  }),

  roomMessages: z.object({
    id: idStr,
    projectId: idStr,
    boardId: idStr,
    senderName: z.string().max(200),
    senderType: z.enum(['human', 'agent']),
    modelId: modelId.optional(),
    timestamp: z.string().max(200),
    text: z.string().max(50_000),
    replyTo: replyTo.optional(),
    attachments: z.array(chatAttachment).max(20).optional(),
    createdNodeId: z.string().max(200).optional(),
    status: z.enum(['thinking', 'error']).optional(),
    suggestedCard: z
      .object({
        kind: canvasNodeKind,
        title: z.string().max(200),
        note: z.string().max(4000),
      })
      .optional(),
  }),

  files: z.object({
    id: idStr,
    projectId: idStr,
    parentId: z.string().max(200).nullable(),
    name: z.string().min(1).max(400),
    kind: z.enum(['folder', 'pdf', 'txt', 'md', 'image', 'html', 'csv']),
    sizeLabel: z.string().max(80),
    updatedAt: z.string().max(200),
    updatedBy: z.string().max(200),
    syncState: z.enum(['synced', 'syncing', 'local']),
    previewText: z.string().max(50_000).optional(),
    size: z.number().int().min(0).optional(),
    mimeType: z.string().max(200).optional(),
    storagePath: z.string().max(1000).optional(),
    remoteId: z.string().max(500).optional(),
    remoteModified: z.string().max(200).optional(),
    localModified: z.string().max(200).optional(),
  }),

  connectors: z.object({
    id: idStr,
    name: z.string().min(1).max(200),
    category: z.enum(['Core', 'Storage', 'MCP', 'Bridge']),
    status: z.enum(['connected', 'available']),
    detail: z.string().max(1000),
    kind: z.enum(['native', 'mcp', 'composio']).optional(),
    url: z.string().max(2000).optional(),
    tools: z.array(z.string().max(200)).max(200).optional(),
  }),

  threads: z.object({
    id: idStr,
    projectId: idStr,
    title: z.string().max(400),
    runnerId: modelId,
    reasoning: reasoning.optional(),
    linkedTaskId: z.string().max(200).optional(),
    branch: z.string().max(200).optional(),
    status: z.enum(['active', 'waiting-input', 'idle']),
    updatedAt: z.string().max(200),
    messages: z.array(chatMessage).max(2000).default([]),
  }),

  channels: z.object({
    id: idStr,
    projectId: idStr,
    name: z.string().min(1).max(200),
    topic: z.string().max(400).optional(),
    updatedAt: z.string().max(200),
    messages: z.array(humanMessage).max(2000).default([]),
  }),

  contextDocs: z.object({
    id: idStr,
    projectId: idStr,
    section: z.enum(['Product Overview', 'Feature Context']),
    title: z.string().min(1).max(400),
    updatedAt: z.string().max(200),
    updatedBy: z.string().max(200),
    summary: z.string().max(10_000),
    blocks: z.array(z.object({ heading: z.string().max(400), body: z.string().max(100_000) })).max(200),
    suggestions: z.array(docSuggestion).max(500).default([]),
    comments: z.array(docComment).max(500).default([]),
    sourceBoardId: z.string().max(200).optional(),
  }),

  blueprints: z.object({
    id: idStr,
    projectId: idStr,
    category: z.enum(['Containers', 'Components', 'Feature Blueprints']),
    title: z.string().min(1).max(400),
    updatedAt: z.string().max(200),
    summary: z.string().max(10_000),
    files: z.array(z.string().max(500)).max(500),
    body: z.string().max(200_000),
    mermaidDiagram: z.object({
      nodes: z.array(z.object({ id: z.string().max(200), label: z.string().max(400), sub: z.string().max(400), x: z.number(), y: z.number() })).max(200),
      edges: z.array(z.object({ from: z.string().max(200), to: z.string().max(200), label: z.string().max(400).optional() })).max(400),
    }),
    suggestions: z.array(docSuggestion).max(500).default([]),
    sourceBoardId: z.string().max(200).optional(),
    parentId: z.string().max(200).optional(),
  }),

  tasks: z.object({
    id: idStr,
    projectId: idStr,
    title: z.string().min(1).max(400),
    milestone: z.string().max(200).default(''),
    status: taskStatus,
    assigneeId: z.string().max(200),
    dueDate: z.string().max(80).optional(),
    runnerId: modelId.optional(),
    reasoning: reasoning.optional(),
    description: z.string().max(50_000).default(''),
    checklist: z.array(z.object({ id: idStr, text: z.string().max(1000), done: z.boolean() })).max(200).default([]),
    comments: z.array(z.object({ id: idStr, authorId: z.string().max(200), timestamp: z.string().max(200), body: z.string().max(20_000) })).max(500).default([]),
    linkedContextId: z.string().max(200).optional(),
    linkedBlueprintId: z.string().max(200).optional(),
    sourceBoardId: z.string().max(200).optional(),
    generatedHash: z.string().max(200).optional(),
    blockedQuestion: z.string().max(2000).optional(),
    reviewerId: z.string().max(200).optional(),
    askBeforeResume: z.boolean().optional(),
    sendTarget: z.enum(['agent', 'assignee', 'none']).optional(),
    autoResumes: z.number().int().min(0).optional(),
    heldRun: z.object({ prompt: z.string().max(20_000), reason: z.string().max(1000), createdAt: z.number() }).optional(),
    branch: z.string().max(200).optional(),
    pr: z
      .object({
        number: z.number().int(),
        title: z.string().max(400),
        url: z.string().max(2000).optional(),
        state: z.enum(['open', 'closed', 'merged']).optional(),
        checksPassing: z.boolean(),
        checksStatus: z.enum(['passing', 'running', 'failing']).optional(),
        approvedBy: z.array(z.string().max(200)).max(50),
        merged: z.boolean(),
        mergeableState: z.string().max(100).optional(),
        blockedReason: z.string().max(1000).optional(),
        syncedCommentIds: z.array(z.string().max(200)).max(500).optional(),
      })
      .optional(),
    handoffNote: z
      .object({
        fromRunner: modelId,
        quotaRemaining: z.number(),
        summary: z.string().max(4000),
        switchedTo: modelId.optional(),
      })
      .optional(),
    blockedBy: z.array(z.string().max(200)).max(50).optional(),
    autoRun: z.boolean().optional(),
    startWeek: z.number().int().min(0).max(520).default(1),
    durationWeeks: z.number().int().min(1).max(520).default(1),
  }),

  feedback: z.object({
    id: idStr,
    projectId: idStr,
    reporter: z.string().max(200),
    createdAt: z.string().max(200),
    status: z.enum(['To process', 'Processed', 'Ignored']),
    content: z.string().max(20_000),
    quote: z.string().max(4000).optional(),
    themeId: z.string().max(200).optional(),
    linkedTaskId: z.string().max(200).optional(),
  }),

  themes: z.object({
    id: idStr,
    projectId: idStr,
    title: z.string().min(1).max(400),
    brief: z.string().max(10_000),
    status: z.enum(['Unresolved', 'Planned', 'Resolved']),
    quotes: z.array(z.object({ id: idStr, text: z.string().max(4000), reporter: z.string().max(200) })).max(200).default([]),
    linkedTaskId: z.string().max(200).optional(),
  }),

  inbox: z.object({
    id: idStr,
    projectId: idStr,
    recipientId: idStr,
    kind: z.enum(['question', 'held', 'review', 'note', 'mention']),
    title: z.string().max(400),
    body: z.string().max(10_000).optional(),
    taskId: z.string().max(200).optional(),
    threadId: z.string().max(200).optional(),
    messageId: z.string().max(200).optional(),
    channelId: z.string().max(200).optional(),
    boardId: z.string().max(200).optional(),
    contextId: z.string().max(200).optional(),
    senderId: z.string().max(200).optional(),
    senderName: z.string().max(200).optional(),
    createdAt: z.number(),
    readAt: z.number().optional(),
    doneAt: z.number().optional(),
    doneBy: z.string().max(200).optional(),
    aiAnswer: z.boolean().optional(),
    aiMeta: z
      .object({
        delegateModel: z.string().max(200).optional(),
        matchedRule: z.string().max(400).optional(),
        rationale: z.string().max(2000).optional(),
        overridden: z.boolean().optional(),
        overriddenAt: z.number().optional(),
        overrideText: z.string().max(10_000).optional(),
        questionPrompt: z.string().max(2000).optional(),
      })
      .optional(),
  }),
};

/** Validate and strip unknown fields for a client collection PUT. */
export function parseCollectionEntity(name: CollectionName, raw: unknown): { ok: true; data: Record<string, unknown> & { id: string } } | { ok: false; error: string } {
  const schema = COLLECTION_SCHEMAS[name];
  const res = schema.safeParse(raw);
  if (!res.success) {
    const issue = res.error.issues[0];
    const path = issue?.path?.length ? `${issue.path.join('.')}: ` : '';
    return { ok: false, error: `Invalid ${name} entity (${path}${issue?.message ?? 'validation failed'})` };
  }
  return { ok: true, data: res.data as Record<string, unknown> & { id: string } };
}

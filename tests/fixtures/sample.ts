/*
 * Test fixture: the original sample workspace (a "Teenyverse" project plus a blank onboarding
 * project). The app itself ships with no premade projects; only tests load this, through loadSample().
 */
import type { Store } from '../../server/db/store';
import type {
  AgentThread,
  CollectionName,
  BlueprintDoc,
  CanvasBoard,
  CanvasEdge,
  CanvasNode,
  CanvasRoomMessage,
  ContextDoc,
  DriveFileItem,
  FeedbackItem,
  FeedbackTheme,
  Member,
  Project,
  TaskItem,
} from '../../src/types/strata';

export const MEMBERS: Record<string, Member> = {
  anan: { id: 'anan', name: 'Anan', handle: '@anan', role: 'Systems', initials: 'AN' },
  jaime: { id: 'jaime', name: 'Jaime', handle: '@jaime', role: 'Product', initials: 'JM' },
  nuha: { id: 'nuha', name: 'Nuha', handle: '@nuha', role: 'Engineering', initials: 'NH' },
};

export const INITIAL_PROJECTS: Project[] = [
  {
    id: 'teenyverse',
    name: 'Teenyverse',
    summary: 'Persistent multi-agent micro-world with deterministic ticks and live spectator view.',
    floorplanSlug: 'teenyverse',
    milestones: ['Milestone 1: Core engine', 'Milestone 2: Launch cut', 'Milestone 3: Replay polish'],
    isOnboarding: false,
    cloudMirror: {
      provider: 'google-drive',
      folderName: 'Teenyverse',
      folderUrl: 'https://drive.google.com/drive/folders/1lzF62nKUa9Z5FPz9ggaFFPeQpkr3nEC_',
      twoWayEnabled: true,
      lastSynced: '18s ago',
    },
  },
  {
    id: 'new-project',
    name: 'Example canvas',
    summary: 'Shared creative canvas. Sketch ideas, wireframes and files with teammates and AI before forging milestones.',
    floorplanSlug: 'canvas-forge',
    milestones: ['Milestone 1: Foundation', 'Milestone 2: Core workflow', 'Milestone 3: Polish'],
    isOnboarding: true,
    cloudMirror: {
      provider: 'none',
      folderName: '',
      folderUrl: '',
      twoWayEnabled: false,
      lastSynced: 'Not linked',
    },
  },
];

export const INITIAL_CANVAS_BOARDS: CanvasBoard[] = [
  { id: 'brd-onb-main', projectId: 'new-project', name: 'Initial concept', scope: 'initial' },
  { id: 'brd-tv-core', projectId: 'teenyverse', name: 'Core simulation (shipped)', scope: 'initial' },
  { id: 'brd-tv-weather', projectId: 'teenyverse', name: 'New section: Arena weather & trading', scope: 'feature' },
];

export const INITIAL_CANVAS_NODES: CanvasNode[] = [
  // Teenyverse - Core board
  {
    id: 'cn-1',
    projectId: 'teenyverse',
    boardId: 'brd-tv-core',
    title: 'Persistent micro-world',
    note: 'Autonomous characters trade, form alliances and remember past encounters across ticks.',
    kind: 'note',
    authorId: 'jaime',
    x: 48,
    y: 120,
    votes: 3,
    milestone: 'Milestone 1: Core engine',
    comments: [
      { id: 'cc-1', authorId: 'anan', authorName: 'Anan', text: 'Keep ticks deterministic so replays match.' },
    ],
  },
  {
    id: 'cn-2',
    projectId: 'teenyverse',
    boardId: 'brd-tv-core',
    title: 'Spectator arena feed draft',
    note: 'Quick HTML wireframe for following a single character story live.',
    kind: 'wireframe',
    wireframeVariant: 'custom',
    authorId: 'agent',
    generatedByModel: 'gemini',
    x: 364,
    y: 72,
    votes: 4,
    milestone: 'Milestone 3: Replay polish',
    comments: [
      { id: 'cc-2', authorId: 'nuha', authorName: 'Nuha', text: 'Playtesters asked for character filtering in Discord.' },
    ],
  },
  {
    id: 'cn-3',
    projectId: 'teenyverse',
    boardId: 'brd-tv-core',
    title: '10-tick atomic snapshots',
    note: 'Save verified world checkpoints to Postgres with isolated per-worktree test databases.',
    kind: 'note',
    authorId: 'anan',
    x: 364,
    y: 386,
    votes: 3,
    milestone: 'Milestone 2: Launch cut',
    comments: [],
  },

  // Teenyverse - New feature expansion board (post-build design workflow)
  {
    id: 'cn-w1',
    projectId: 'teenyverse',
    boardId: 'brd-tv-weather',
    title: 'Weather shifts affect strike range',
    note: 'Fog lowers visibility to 1 tile; storms boost lightning damage. Plugs into existing engine/combat/resolver.py.',
    kind: 'note',
    authorId: 'jaime',
    x: 48,
    y: 120,
    votes: 3,
    milestone: 'Milestone 3: Replay polish',
    comments: [],
  },
  {
    id: 'cn-w2',
    projectId: 'teenyverse',
    boardId: 'brd-tv-weather',
    title: 'Weather ruleset draft (PDF)',
    note: 'Generated mechanics table ready to save into the shared Teenyverse Drive folder.',
    kind: 'file',
    authorId: 'agent',
    generatedByModel: 'claude-opus',
    fileMeta: {
      filename: 'arena-weather-mechanics.pdf',
      format: 'pdf',
      sizeLabel: '184 KB',
      excerpt: 'Section 1: Tick weather cycle (Clear, Fog, Storm). Section 2: Modifier table for resolver.py.',
    },
    x: 364,
    y: 96,
    votes: 2,
    milestone: 'Milestone 3: Replay polish',
    comments: [],
  },

  // Onboarding demo starter canvas
  {
    id: 'onb-1',
    projectId: 'new-project',
    boardId: 'brd-onb-main',
    title: 'Shared co-op world builder',
    note: 'Friends sketch regions, factions and rules together while agents turn them into playable scenes.',
    kind: 'note',
    authorId: 'jaime',
    x: 48,
    y: 120,
    votes: 3,
    milestone: 'Milestone 1: Foundation',
    comments: [
      { id: 'oc-1', authorId: 'nuha', authorName: 'Nuha', text: 'Love this. Every region should keep its own lore memory.' },
    ],
  },
  {
    id: 'onb-2',
    projectId: 'new-project',
    boardId: 'brd-onb-main',
    title: 'Faction territory map wireframe',
    note: 'Draft layout showing live faction borders, trade lines and active regional events.',
    kind: 'wireframe',
    wireframeVariant: 'custom',
    authorId: 'agent',
    generatedByModel: 'claude-opus',
    x: 364,
    y: 72,
    votes: 4,
    milestone: 'Milestone 2: Core workflow',
    comments: [
      { id: 'oc-3', authorId: 'jaime', authorName: 'Jaime', text: 'This layout feels right. Keep the event log quiet on the right.' },
    ],
  },
  {
    id: 'onb-3',
    projectId: 'new-project',
    boardId: 'brd-onb-main',
    title: 'Lore bible starter (PDF)',
    note: 'Draft world charter covering faction treaties, trade embargoes and continuity checks.',
    kind: 'file',
    authorId: 'agent',
    generatedByModel: 'fable',
    fileMeta: {
      filename: 'ashen-reach-charter.pdf',
      format: 'pdf',
      sizeLabel: '240 KB',
      excerpt: 'Salt Guild controls coastal routes; Iron Ward governs highland gates; all scenes check active treaties.',
    },
    x: 364,
    y: 386,
    votes: 3,
    milestone: 'Milestone 2: Core workflow',
    comments: [],
  },
];

export const INITIAL_CANVAS_EDGES: CanvasEdge[] = [
  { id: 'ce-1', projectId: 'teenyverse', boardId: 'brd-tv-core', from: 'cn-1', to: 'cn-2' },
  { id: 'ce-2', projectId: 'teenyverse', boardId: 'brd-tv-core', from: 'cn-1', to: 'cn-3' },
  { id: 'ce-w1', projectId: 'teenyverse', boardId: 'brd-tv-weather', from: 'cn-w1', to: 'cn-w2' },
  { id: 'oe-1', projectId: 'new-project', boardId: 'brd-onb-main', from: 'onb-1', to: 'onb-2' },
  { id: 'oe-2', projectId: 'new-project', boardId: 'brd-onb-main', from: 'onb-1', to: 'onb-3' },
];

export const INITIAL_CANVAS_MESSAGES: CanvasRoomMessage[] = [
  {
    id: 'crm-1',
    projectId: 'new-project',
    boardId: 'brd-onb-main',
    senderName: 'Jaime',
    senderType: 'human',
    timestamp: '6m ago',
    text: 'I dropped the core co-op world builder note on the left. Can we see a wireframe of the faction map and a starter PDF lore charter?',
  },
  {
    id: 'crm-2',
    projectId: 'new-project',
    boardId: 'brd-onb-main',
    senderName: 'Claude Opus 5.5',
    senderType: 'agent',
    modelId: 'claude-opus',
    timestamp: '5m ago',
    text: 'Placed the faction territory map wireframe on the canvas. Fable also drafted ashen-reach-charter.pdf below it.',
    createdNodeId: 'onb-2',
  },
  {
    id: 'crm-3',
    projectId: 'new-project',
    boardId: 'brd-onb-main',
    senderName: 'Nuha',
    senderType: 'human',
    timestamp: '2m ago',
    text: 'Looks clean. Once we add any last ideas we can hit Finalize design so Opus asks clarifying questions and locks the brief.',
  },
  {
    id: 'crm-4',
    projectId: 'teenyverse',
    boardId: 'brd-tv-core',
    senderName: 'Gemini 3.1 Pro',
    senderType: 'agent',
    modelId: 'gemini',
    timestamp: '14m ago',
    text: 'Added a spectator feed wireframe showing single-character story filtering next to the micro-world node.',
    createdNodeId: 'cn-2',
  },
  {
    id: 'crm-5',
    projectId: 'teenyverse',
    boardId: 'brd-tv-weather',
    senderName: 'Claude Opus 5.5',
    senderType: 'agent',
    modelId: 'claude-opus',
    timestamp: '8m ago',
    text: 'Read existing Teenyverse Context and Blueprints. Drafted arena-weather-mechanics.pdf so it plugs cleanly into engine/combat/resolver.py without breaking snapshots.',
    createdNodeId: 'cn-w2',
  },
];

export const INITIAL_DRIVE_FILES: DriveFileItem[] = [
  {
    id: 'fl-1',
    projectId: 'teenyverse',
    parentId: null,
    name: 'Specs & Rulings',
    kind: 'folder',
    sizeLabel: '3 items',
    updatedAt: '18m ago',
    updatedBy: 'Jaime',
    syncState: 'synced',
  },
  {
    id: 'fl-2',
    projectId: 'teenyverse',
    parentId: null,
    name: 'Playtest Assets',
    kind: 'folder',
    sizeLabel: '2 items',
    updatedAt: '2h ago',
    updatedBy: 'Nuha',
    syncState: 'synced',
  },
  {
    id: 'fl-3',
    projectId: 'teenyverse',
    parentId: null,
    name: 'launch-cut-checklist.md',
    kind: 'md',
    sizeLabel: '14 KB',
    updatedAt: '12m ago',
    updatedBy: 'Anan',
    syncState: 'synced',
    previewText: '# Teenyverse Launch Cut\n\n- Deterministic tick clock verified\n- Migrate gpt-5-mini-2025-08-07 to semantic alias (PR #74)\n- Finalize 0 HP strike lethality rule',
  },
  {
    id: 'fl-4',
    projectId: 'teenyverse',
    parentId: null,
    name: 'combat-balance-table.csv',
    kind: 'csv',
    sizeLabel: '8 KB',
    updatedAt: '1h ago',
    updatedBy: 'Jaime',
    syncState: 'synced',
    previewText: 'action,base_damage,range,stun_ticks\nstrike,4,1,2\nfinisher,9,1,0\nparry,0,0,1',
  },
  {
    id: 'fl-5',
    projectId: 'teenyverse',
    parentId: 'fl-1',
    name: 'arena-weather-mechanics.pdf',
    kind: 'pdf',
    sizeLabel: '184 KB',
    updatedAt: '8m ago',
    updatedBy: 'Claude Opus 5.5',
    syncState: 'synced',
    previewText: 'Arena Weather Mechanics Draft\n\nClear: default range\nFog: visibility capped at 1 tile\nStorm: +2 lightning damage, 20% tick probability',
  },
  {
    id: 'fl-6',
    projectId: 'teenyverse',
    parentId: 'fl-1',
    name: 'model-deprecation-notes.txt',
    kind: 'txt',
    sizeLabel: '4 KB',
    updatedAt: '35m ago',
    updatedBy: 'Gemini 3.1 Pro',
    syncState: 'synced',
    previewText: 'All hardcoded dated model snapshots replaced by config/models.ts tier aliases ahead of Dec 11 shutdown.',
  },
  {
    id: 'fl-7',
    projectId: 'teenyverse',
    parentId: 'fl-2',
    name: 'spectator-feed-wireframe.html',
    kind: 'html',
    sizeLabel: '22 KB',
    updatedAt: '2h ago',
    updatedBy: 'Gemini 3.1 Pro',
    syncState: 'synced',
    previewText: '<section class="feed">Single-character timeline filter prototype</section>',
  },
  {
    id: 'fl-onb-1',
    projectId: 'new-project',
    parentId: null,
    name: 'ashen-reach-charter.pdf',
    kind: 'pdf',
    sizeLabel: '240 KB',
    updatedAt: '5m ago',
    updatedBy: 'Fable',
    syncState: 'local',
    previewText: 'Ashen Reach World Charter\n\nFactions: Salt Guild, Iron Ward, Ash Cartographers.\nRule: Every new scene validates against active treaties.',
  },
];

export const INITIAL_THREADS: AgentThread[] = [
  {
    id: 'th-1',
    projectId: 'teenyverse',
    title: 'Combat strike lethality & T-42',
    runnerId: 'codex',
    linkedTaskId: 'T-42',
    branch: 'feat/strike-resolution',
    status: 'waiting-input',
    updatedAt: '4m ago',
    messages: [
      {
        id: 'm-1',
        role: 'human',
        senderName: 'Nuha',
        senderHandle: '@nuha',
        timestamp: '18m ago',
        text: 'Implement deterministic strike resolution from the Combat Blueprint and wire up the acceptance tests.',
      },
      {
        id: 'm-2',
        role: 'agent',
        senderName: 'GPT-6.2 Sol',
        runnerId: 'codex',
        timestamp: '4m ago',
        text: 'Damage calculation and tick ordering are ready in engine/combat/resolver.py, but the Combat Context and earlier notes disagree on 0 HP behavior. Pick the rule you want and I will update Context and finish T-42.',
        linkedTaskId: 'T-42',
        filesTouched: ['engine/combat/resolver.py', 'tests/test_strikes.py'],
        question: {
          id: 'q-strike',
          prompt: 'How should basic strikes behave when a character reaches 0 HP?',
          targetContextId: 'CTX-02',
          unblocksTaskId: 'T-42',
          options: [
            {
              id: 'non-lethal',
              label: 'Cap at 1 HP and stun for 2 ticks',
              summary: 'Basic strikes leave characters at 1 HP with a 2-tick stun; only finishers eliminate.',
            },
            {
              id: 'lethal',
              label: 'Eliminate immediately at 0 HP',
              summary: 'Any strike reducing HP to 0 removes the character from the arena.',
            },
          ],
        },
      },
    ],
  },
  {
    id: 'th-2',
    projectId: 'teenyverse',
    title: 'World snapshot persistence (T-41)',
    runnerId: 'claude-opus',
    linkedTaskId: 'T-41',
    branch: 'wp6/world-persistence',
    status: 'active',
    updatedAt: '2m ago',
    messages: [
      {
        id: 'm-3',
        role: 'human',
        senderName: 'Anan',
        senderHandle: '@anan',
        timestamp: '42m ago',
        text: 'Build atomic 10-tick snapshots and isolate the Postgres test harness per git worktree.',
      },
      {
        id: 'm-4',
        role: 'agent',
        senderName: 'Claude Opus 5.5',
        runnerId: 'claude-opus',
        timestamp: '2m ago',
        text: 'Snapshot serializer and isolated per-worktree Postgres fixtures are committed on wp6/world-persistence (14 of 16 tests passing). My Claude plan is down to 4% remaining before reset. Switch this thread to Codex or Gemini to finish the final 2 rollback tests with full context.',
        linkedTaskId: 'T-41',
        filesTouched: ['engine/db/snapshots.py', 'tests/conftest.py', 'tests/test_snapshots.py'],
        quotaWarning: {
          remainingPercent: 4,
          branch: 'wp6/world-persistence',
          testsStatus: '14/16 tests passing',
        },
      },
    ],
  },
  {
    id: 'th-3',
    projectId: 'teenyverse',
    title: 'Model alias migration (T-43)',
    runnerId: 'gemini',
    linkedTaskId: 'T-43',
    branch: 'fix/model-aliases',
    status: 'idle',
    updatedAt: '12m ago',
    messages: [
      {
        id: 'm-5',
        role: 'human',
        senderName: 'Anan',
        senderHandle: '@anan',
        timestamp: '35m ago',
        text: 'Replace hardcoded gpt-5-mini-2025-08-07 strings before the Dec 11 shutdown.',
      },
      {
        id: 'm-6',
        role: 'agent',
        senderName: 'Gemini 3.1 Pro',
        runnerId: 'gemini',
        timestamp: '12m ago',
        text: 'Replaced all dated model strings with semantic aliases in config/models.ts and opened PR #74. All checks passed and T-43 is ready to merge.',
        linkedTaskId: 'T-43',
        filesTouched: ['config/models.ts', 'workers/npc_pool.py'],
      },
    ],
  },
  {
    id: 'th-onb',
    projectId: 'new-project',
    title: 'Design studio partner',
    runnerId: 'claude-opus',
    status: 'active',
    updatedAt: 'Just now',
    messages: [
      {
        id: 'm-onb-1',
        role: 'agent',
        senderName: 'Claude Opus 5.5',
        runnerId: 'claude-opus',
        timestamp: 'Just now',
        text: 'Jam with your team on the Canvas using notes, wireframes, visuals and generated files. When you are ready, click Finalize design and I will ask clarifying questions, summarize the brief and break it into milestones.',
      },
    ],
  },
];

export const INITIAL_CONTEXT_DOCS: ContextDoc[] = [
  {
    id: 'CTX-01',
    projectId: 'teenyverse',
    section: 'Product Overview',
    title: 'Product Description & Launch Scope',
    updatedAt: '18m ago',
    updatedBy: 'Jaime',
    summary:
      'Teenyverse is a persistent micro-world where autonomous characters trade, form alliances and resolve conflicts in deterministic ticks.',
    blocks: [
      {
        heading: 'Core Behavior',
        body: 'The world advances in deterministic ticks and streams state updates under 200ms to connected spectators. Model calls use semantic aliases so provider deprecations never interrupt live worlds.',
      },
      {
        heading: 'Quality & Isolation',
        body: 'Every agent run executes against an isolated worktree and disposable test database so multiple teammates and agents can build in parallel without collisions.',
      },
    ],
    suggestions: [
      {
        id: 'sug-1',
        author: 'Gemini 3.1 Pro',
        createdAt: '12m ago',
        beforeText: 'Fast worker calls use gpt-5-mini-2025-08-07.',
        afterText: 'Fast worker calls resolve through the models.fast_tier alias in config/models.ts.',
        reason: 'Keeps context aligned with PR #74 ahead of the Dec 11 model deprecation.',
        status: 'pending',
      },
    ],
    comments: [
      {
        id: 'com-1',
        author: 'Anan',
        timestamp: '25m ago',
        quote: 'semantic aliases',
        body: 'PR #74 implements this cleanly and is ready for review in Tasks.',
        resolved: false,
      },
    ],
  },
  {
    id: 'CTX-02',
    projectId: 'teenyverse',
    section: 'Feature Context',
    title: 'Combat & Strike Mechanics',
    updatedAt: '1h ago',
    updatedBy: 'Jaime',
    summary:
      'Defines turn order, strike damage calculation, status durations and elimination rules during encounters.',
    blocks: [
      {
        heading: 'Strike Resolution',
        body: 'When a character declares a strike within range 1, damage equals base attack minus target defense, applied atomically at tick close.',
      },
      {
        heading: 'Zero HP Behavior',
        body: 'Pending confirmation in the Combat thread (T-42): choose whether basic strikes floor HP at 1 with a 2-tick stun or eliminate immediately.',
      },
    ],
    suggestions: [],
    comments: [],
  },
  {
    id: 'CTX-03',
    projectId: 'teenyverse',
    section: 'Feature Context',
    title: 'World Snapshots & Recovery',
    updatedAt: '3h ago',
    updatedBy: 'Anan',
    summary: 'Atomic 10-tick checkpoints with checksum verification for sub-500ms cold recovery.',
    blocks: [
      {
        heading: 'Snapshot Cadence',
        body: 'Every 10th tick writes a compressed state snapshot and SHA-256 digest to Postgres. Cold starts restore from the latest verified checkpoint.',
      },
    ],
    suggestions: [],
    comments: [],
  },
];

export const INITIAL_BLUEPRINTS: BlueprintDoc[] = [
  {
    id: 'BP-01',
    projectId: 'teenyverse',
    category: 'Containers',
    title: 'Simulation Server & Worker Pool',
    updatedAt: '20m ago',
    summary: 'Coordinates deterministic world ticks, async NPC model calls and live spectator broadcasts.',
    files: ['engine/tick_loop.py', 'engine/api/routes.py', 'workers/npc_pool.py', 'config/models.ts'],
    body: 'The simulation server separates deterministic tick execution from model latency. Workers submit turn intents asynchronously and read model names through config/models.ts.',
    mermaidDiagram: {
      nodes: [
        { id: 'ui', label: 'Spectator Client', sub: 'web/src/WorldCanvas.tsx', x: 36, y: 120 },
        { id: 'api', label: 'Simulation Server', sub: 'engine/tick_loop.py', x: 335, y: 120 },
        { id: 'wrk', label: 'NPC Worker Pool', sub: 'workers/npc_pool.py', x: 634, y: 50 },
        { id: 'db', label: 'Postgres Store', sub: 'engine/db/snapshots.py', x: 634, y: 195 },
      ],
      edges: [
        { from: 'ui', to: 'api', label: 'WebSocket deltas' },
        { from: 'api', to: 'wrk', label: 'Turn intents' },
        { from: 'api', to: 'db', label: '10-tick snapshot' },
      ],
    },
    suggestions: [],
  },
  {
    id: 'BP-02',
    projectId: 'teenyverse',
    category: 'Feature Blueprints',
    title: 'Combat Resolver Pipeline',
    updatedAt: '1h ago',
    summary: 'Pure-function strike calculator and status counter tied to CTX-02.',
    files: ['engine/combat/resolver.py', 'tests/test_strikes.py'],
    body: 'Validates range and cooldowns, computes damage deterministically from the tick seed and emits structured combat events for the spectator feed.',
    mermaidDiagram: {
      nodes: [
        { id: 'val', label: 'Intent Validator', sub: 'range & cooldowns', x: 36, y: 120 },
        { id: 'res', label: 'Strike Resolver', sub: 'engine/combat/resolver.py', x: 335, y: 120 },
        { id: 'evt', label: 'Story Feed Emitter', sub: 'web/src/EventFeed.tsx', x: 634, y: 120 },
      ],
      edges: [
        { from: 'val', to: 'res', label: 'Validated action' },
        { from: 'res', to: 'evt', label: 'Combat event' },
      ],
    },
    suggestions: [],
  },
];

export const INITIAL_TASKS: TaskItem[] = [
  {
    id: 'T-41',
    projectId: 'teenyverse',
    title: 'Atomic 10-tick world snapshots & isolated worktree tests',
    milestone: 'Milestone 2: Launch cut',
    status: 'In progress',
    assigneeId: 'anan',
    dueDate: '2026-12-08',
    runnerId: 'claude-opus',
    description: 'Write verified snapshots every 10 ticks and isolate Postgres test databases per git worktree.',
    checklist: [
      { id: 'ck-1', text: 'Atomic 10-tick snapshot serializer in snapshots.py', done: true },
      { id: 'ck-2', text: 'Isolated per-worktree Postgres fixture in conftest.py', done: true },
      { id: 'ck-3', text: 'Fix 2 partial-tick rollback edge cases in test_snapshots.py', done: false },
    ],
    comments: [
      {
        id: 'tc-1',
        authorId: 'anan',
        timestamp: '14m ago',
        body: 'Claude hit 4% usage after getting 14 of 16 tests green. Switching runner to Codex for the last two rollback assertions.',
      },
    ],
    linkedContextId: 'CTX-03',
    linkedBlueprintId: 'BP-01',
    branch: 'wp6/world-persistence',
    handoffNote: {
      fromRunner: 'claude-opus',
      quotaRemaining: 4,
      summary: '14/16 tests passing on wp6/world-persistence. 2 rollback edge cases left.',
    },
    startWeek: 2,
    durationWeeks: 3,
  },
  {
    id: 'T-42',
    projectId: 'teenyverse',
    title: 'Deterministic strike lethality & combat acceptance tests',
    milestone: 'Milestone 2: Launch cut',
    status: 'Ready',
    assigneeId: 'nuha',
    dueDate: '2026-12-09',
    runnerId: 'codex',
    description: 'Finish 0 HP strike behavior and run independent acceptance tests once the rule is confirmed.',
    checklist: [
      { id: 'ck-4', text: 'Confirm 0 HP strike behavior in Agents thread', done: false },
      { id: 'ck-5', text: 'Run independent strike and stun acceptance suite', done: false },
    ],
    comments: [
      {
        id: 'tc-2',
        authorId: 'jaime',
        timestamp: '35m ago',
        body: 'Leaning toward non-lethal 1 HP stun so arena stories play out longer.',
      },
    ],
    linkedContextId: 'CTX-02',
    linkedBlueprintId: 'BP-02',
    blockedQuestion: 'Waiting on 0 HP strike choice in Agents thread',
    branch: 'feat/strike-resolution',
    startWeek: 3,
    durationWeeks: 2,
  },
  {
    id: 'T-43',
    projectId: 'teenyverse',
    title: 'Migrate dated model strings to semantic config aliases',
    milestone: 'Milestone 2: Launch cut',
    status: 'In review',
    assigneeId: 'anan',
    dueDate: '2026-12-06',
    runnerId: 'gemini',
    description: 'Replace gpt-5-mini-2025-08-07 ahead of Dec 11 deprecation with semantic model aliases.',
    checklist: [
      { id: 'ck-6', text: 'Replace all hardcoded dated model strings', done: true },
      { id: 'ck-7', text: 'Verify CI checks green on PR #74', done: true },
    ],
    comments: [
      {
        id: 'tc-3',
        authorId: 'nuha',
        timestamp: '10m ago',
        body: 'Reviewed diff and approved PR #74. Good to merge whenever.',
      },
    ],
    linkedContextId: 'CTX-01',
    linkedBlueprintId: 'BP-01',
    branch: 'fix/model-aliases',
    pr: {
      number: 74,
      title: 'Use semantic model aliases in config/models.ts',
      checksPassing: true,
      approvedBy: ['nuha'],
      merged: false,
    },
    startWeek: 1,
    durationWeeks: 2,
  },
  {
    id: 'T-44',
    projectId: 'teenyverse',
    title: 'Single-character story filter in spectator feed',
    milestone: 'Milestone 3: Replay polish',
    status: 'Backlog',
    assigneeId: 'jaime',
    dueDate: '2026-12-14',
    description: 'Allow spectators to filter the live event stream to follow one character arc.',
    checklist: [
      { id: 'ck-8', text: 'Add character selector pill to EventFeed.tsx', done: false },
      { id: 'ck-9', text: 'Persist selected character in URL query', done: false },
    ],
    comments: [],
    linkedContextId: 'CTX-01',
    startWeek: 5,
    durationWeeks: 2,
  },
  {
    id: 'T-40',
    projectId: 'teenyverse',
    title: 'Deterministic tick clock & seedable RNG core',
    milestone: 'Milestone 1: Core engine',
    status: 'Done',
    assigneeId: 'anan',
    dueDate: '2026-12-01',
    runnerId: 'claude-opus',
    description: 'Core deterministic simulation loop with reproducible tick seeds.',
    checklist: [
      { id: 'ck-10', text: 'Seedable RNG wrapper across tick loop', done: true },
      { id: 'ck-11', text: '1,000-tick replay matches bit-for-bit', done: true },
    ],
    comments: [],
    linkedBlueprintId: 'BP-01',
    startWeek: 1,
    durationWeeks: 2,
  },
];

export const INITIAL_FEEDBACK: FeedbackItem[] = [
  {
    id: 'FB-101',
    projectId: 'teenyverse',
    reporter: 'kai@playtest.gg',
    createdAt: '3h ago',
    status: 'Processed',
    content:
      'During the arena match my scout took one basic strike at 2 HP and disappeared right away instead of getting stunned.',
    quote: 'took one basic strike at 2 HP and disappeared right away instead of getting stunned',
    themeId: 'THM-1',
    linkedTaskId: 'T-42',
  },
  {
    id: 'FB-102',
    projectId: 'teenyverse',
    reporter: 'mira@beta.io',
    createdAt: '28m ago',
    status: 'To process',
    content:
      'Would love a simple filter on the spectator feed so I can follow just one character across a whole match.',
    quote: 'filter on the spectator feed so I can follow just one character',
    themeId: 'THM-2',
  },
];

export const INITIAL_THEMES: FeedbackTheme[] = [
  {
    id: 'THM-1',
    projectId: 'teenyverse',
    title: 'Basic strike elimination feels abrupt',
    brief: 'Playtesters expect standard strikes to stun at 1 HP rather than immediately eliminate characters.',
    status: 'Planned',
    quotes: [
      {
        id: 'FB-101',
        text: 'took one basic strike at 2 HP and disappeared right away instead of getting stunned',
        reporter: 'kai@playtest.gg',
      },
    ],
    linkedTaskId: 'T-42',
  },
  {
    id: 'THM-2',
    projectId: 'teenyverse',
    title: 'Character-focused spectator filtering',
    brief: 'Spectators want to isolate a single character timeline in busy worlds.',
    status: 'Unresolved',
    quotes: [
      {
        id: 'FB-102',
        text: 'filter on the spectator feed so I can follow just one character',
        reporter: 'mira@beta.io',
      },
    ],
  },
];

const SAMPLE = {
  projects: INITIAL_PROJECTS,
  boards: INITIAL_CANVAS_BOARDS,
  nodes: INITIAL_CANVAS_NODES,
  edges: INITIAL_CANVAS_EDGES,
  roomMessages: INITIAL_CANVAS_MESSAGES,
  files: INITIAL_DRIVE_FILES,
  threads: INITIAL_THREADS,
  contextDocs: INITIAL_CONTEXT_DOCS,
  blueprints: INITIAL_BLUEPRINTS,
  tasks: INITIAL_TASKS,
  feedback: INITIAL_FEEDBACK,
  themes: INITIAL_THEMES,
} satisfies Partial<{ [K in CollectionName]: unknown[] }>;

/** Collections whose new items sort first; load them in reverse so the fixture order holds. */
const PREPEND = new Set<string>(['files', 'threads', 'tasks', 'feedback']);

/**
 * Load the fixture. Its people are story characters, not accounts, so assignees, authors and
 * approvals are pointed at `memberId` (a real signed-in member).
 */
export async function loadSample(store: Store, memberId: string): Promise<void> {
  const sampleIds = new Set(Object.keys(MEMBERS));
  const remapField = (key: string, v: unknown): unknown => {
    if ((key === 'authorId' || key === 'assigneeId') && typeof v === 'string' && sampleIds.has(v)) return memberId;
    if (key === 'approvedBy' && Array.isArray(v)) return v.length ? [memberId] : [];
    return remap(v);
  };
  const remap = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(remap);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, remapField(k, v)]));
    return value;
  };
  for (const [name, items] of Object.entries(SAMPLE) as [CollectionName, { id: string }[]][]) {
    const ordered = PREPEND.has(name) ? [...items].reverse() : items;
    for (const item of ordered) await store.save(name, remap(item) as { id: string });
  }
}

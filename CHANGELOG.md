# Changelog

Every change to Strata, newest first. Add an entry with every commit or feature, and move items from Planned to a dated section when they ship.

Sources: this branch (`fix/model-menu`, pushed to `github.com/reivering/strata`) and upstream `github.com/vapourdeus/strata` `main`. The two split after `438418d` on 2026-12-05.

## Planned

- Undo for votes, comments and AI-generated cards (currently not undoable; see 2026-12-05 undo entry).
- Describe the upstream features in `FEATURES.md`.

## 2026-12-10

- Delete a project (issue #19; `server/routes/projects.ts`, `server/agents/projectRuns.ts`, `src/components/DeleteProjectModal.tsx`, `src/components/Sidebar.tsx`): the owner can delete a project from the project menu after typing its name. `DELETE /api/projects/:projectId` stops its agent, Canvas, Room, Humans and Astro runs and its Previews, drops its schedules and feedback key, removes every row that belongs to it, and deletes its repo, worktrees, env files, stored files and Floorplan output under the data dir. A repo linked from outside the data dir, or shared with another project, is kept. The generic `DELETE /api/collections/projects/:id` now refuses, since it left everything else behind.
- Heading weight (`src/components/EmptyWorkspace.tsx`, `src/components/AccountsPanel.tsx`, `src/components/access/AccessGate.tsx`, `src/components/access/Welcome.tsx`, `src/components/canvas/ResetPlanModal.tsx`): restored weight 500 on nine headings and labels that a later change had set back to 600.
- Desktop app v0.2.0 (`desktop/`, `.github/workflows/release-desktop.yml`): bumped version to `0.2.0`, added recent-server quick switching on the connect screen, and added a GitHub Actions workflow to build and publish Linux and Windows installers to GitHub Releases.
- Onboarding polish (`src/components/access/Welcome.tsx`, `src/components/OnboardingModal.tsx`): locked `STRATA_MODE` cards now render clearly disabled with a "Locked" badge and unlock hint; the "Connect your AI" step maps providers dynamically from `/api/auth/status` + `/api/ai-accounts` and offers an **OAuth / API key** button alongside **Use CLI session**.
- Preview proxy & real terminal:
  - Preview proxy (`server/preview/manager.ts`, `server/app.ts`, `server/index.ts`, `src/components/PreviewPanel.tsx`, `src/components/SurfacePanel.tsx`): injects Vite `--base /preview/<id>/`, routes sub-resources via Referer and `strata_preview` cookie without clobbering Strata routes, proxies authenticated HMR WebSockets, rewrites redirect `Location` headers, and prefers same-origin `proxyPath` for remote browsers.
  - Real PTY + xterm.js terminal (`server/runners/pty.ts`, `server/routes/surfaces.ts`, `src/components/SurfacePanel.tsx`): interactive PTY shell with `TIOCSWINSZ` resize, xterm.js + FitAddon themed to Strata's graphite tokens, `Ctrl+C`, `Clear`, `Restart`, and 30-minute idle timeout, with `/exec` fallback.
- Agent workflow:
  - Task dependencies, auto-run queue & scheduler (`server/agents/queue.ts`, `server/agents/scheduler.ts`, `server/routes/schedules.ts`, `src/components/modules/TasksView.tsx`, `src/components/ProjectRepoPanel.tsx`): cycle-checked `blockedBy` dependencies (409 on blocked dispatch unless forced by owner), `autoRun` queue with owner-configurable `maxConcurrentRuns` cap, and recurring scheduled agents (`hourly`/`daily`/`weekly`) with a Schedules modal in Tasks.
  - Second-model AI review, run timeline & usage tracking (`server/agents/review.ts`, `server/agents/timeline.ts`, `server/runners/pricing.ts`, `server/routes/agentInsights.ts`, `src/components/AiReviewCard.tsx`, `src/components/RunTimeline.tsx`, `src/components/UsagePanel.tsx`): automatic/manual cross-provider PR review, structured per-run timeline surface (`R` in Surfaces), and token/cost telemetry with a Usage tab in Settings and per-account summaries.
- Team & collaboration:
  - Email/Slack digests (`server/notify/digest.ts`, `src/components/InboxPrefsPanel.tsx`): per-member digest preferences (`off`/`immediate`/`daily`), hourly UTC schedule, owner test-send, and Slack channel setting when Composio Slack is connected.
  - Audit log (`server/audit.ts`, `server/routes/audit.ts`, `src/components/AuditPanel.tsx`): `audit_log` SQLite table recording entity commits and auth events (50k row cap, secret redaction) with an owner-only Audit tab in Settings.
  - Roles & per-project permissions (`server/access/service.ts`, `server/access/routes.ts`, `server/events.ts`, `src/components/ShareModal.tsx`, `src/components/TopBar.tsx`): added `viewer` and `guest` read-only roles, project-level access filtering on snapshots and WebSocket broadcasts, invite role picker, and TopBar "View only" indicator.
  - Two-way GitHub issues sync (`server/integrations/issueSync.ts`, `server/integrations/github.ts`): imports open issues as tasks, closes/completes across GitHub and Strata, pushes new tasks when enabled, and runs on the 60s sync loop + `POST /api/projects/:projectId/issues/sync`.
- Canvas, Context & Blueprints:
  - Canvas (`src/lib/canvasGeometry.ts`, `src/data/canvasTemplates.ts`, `src/components/modules/CanvasView.tsx`): Shift+drag marquee select, 6px snapping alignment guides (`Alt` to disable), resizable `frame` containers that move contained cards, 4 built-in board templates, and a multi-select bulk action bar (align, distribute, frame, duplicate, delete).
  - Context (`src/lib/diff.ts`, `server/routes/designExtras.ts`, `src/components/modules/ContextView.tsx`): automatic version history (50 snapshots/doc) with inline LCS line diff and one-click restore, plus Backlinks panel linking Tasks, Blueprints, Canvas cards, and Context docs.
  - Blueprints (`server/floorplan/drift.ts`, `server/routes/designExtras.ts`, `src/components/modules/BlueprintsView.tsx`): drift detection comparing blueprint paths against `git ls-files` with missing paths, unmapped source directories, and "Ask agent to update the blueprint".
- Platform & storage:
  - Bundle splitting (`vite.config.ts`, `src/App.tsx`): `React.lazy` module views and manual vendor chunks brought the main chunk down to 252 KB with zero >500 KB warnings.
  - Browser E2E (`playwright.config.ts`, `tests/e2e/smoke.spec.ts`): Playwright Chromium suite covering project creation, Canvas note, Finalize, Board task edit, local agent dispatch, and Command Palette (`npm run test:e2e`).
  - Workspace backup/restore & key UX (`server/backup.ts`, `server/backup-cli.ts`, `server/routes/backup.ts`, `src/components/BackupPanel.tsx`, `src/components/SecretsBanner.tsx`, `docs/deploy.md`): owner-only `.tar.gz` backup/restore via UI and CLI (`npm run backup` / `npm run restore`) plus startup decryption check and owner warning banner.
  - Incremental message rows & typed collection writes (`server/db/store.ts`, `server/db/collectionSchemas.ts`, `server/routes/workspace.ts`): single-row `appendChild`/`updateChild` for chat/comments and strict per-collection Zod schemas on `PUT /api/collections/:collection/:id`.

## 2026-12-09

- Hardening and feature upgrades:
  - Secrets at rest (`server/crypto.ts`): API keys, OAuth tokens, AI account secrets, and SMTP passwords are now encrypted with AES-256-GCM in SQLite (using `STRATA_SECRET_KEY` or `<dataDir>/.secret.key`), while remaining backwards-compatible with existing plaintext rows.
  - Authenticated previews (`server/app.ts`, `server/preview/manager.ts`): added `/preview/:targetId/*` behind `accessGuard` for single-port tunnel access, and enforced `strata_session` authentication on Team-mode preview proxy ports (`5300-5399`).
  - Interactive Surfaces terminal (`server/routes/surfaces.ts`, `server/index.ts`, `src/components/SurfacePanel.tsx`): upgraded Terminal to a live streaming WebSocket shell (`/ws/terminal/:threadId`, owner-only) with `Ctrl+C` interrupt and fallback to `/exec`.
  - Team-mode host guards & atomicity: gated custom preview commands, local-folder imports, and MCP server registration (with cloud-metadata SSRF blocking) to workspace owners; made single-use invite acceptance and owner claim atomic; flushed pending debounced writes on tab unload and WS reconnect (`src/lib/useWorkspace.ts`).
  - UX upgrades: expanded `CommandPalette` with all modules, Inbox, Settings, and keyboard `scrollIntoView`; added task search, assignee filter, and inline title/description editing in `TasksView`; added Shift-click multi-select and a Fit-all zoom button in `CanvasView`; added full nested folder breadcrumbs and filename search in `FilesView`.
- Security and reliability pass:
  - Surfaces (`server/routes/surfaces.ts`, `src/components/SurfacePanel.tsx`): reject symlink escapes and case-insensitive `.git` paths, hide `.env` and git-ignored files from non-owners, run terminal commands in a detached process group with bounded output and stripped server secrets, pass git env/author on pull, guard git actions while an agent is running, sandbox Browser iframes, and fix keyboard/async race bugs.
  - Backend access and data integrity: block path traversal in Canvas `save-to-files` and `/api/assets`, protect server-controlled fields (`worktreePath`, `storagePath`, `repoPath`, `repoManaged`, `previewCommand`, `cloudMirror`) from generic `PUT /collections` overwrites while allowing server-side `worktreePath` clearing on merge, require owner for workspace OAuth and shared AI account mutations/polling, disconnect active WebSockets on logout or user removal with WS `Origin` validation, serialize concurrent `PreviewManager.start()` calls, fix `memberGitAuthor` user matching, and fix Feedback default assignee and reporting-key race.
  - Finalize and Agents: Finalize now deduplicates existing and locked tasks by normalized title as well as ID, and agents can tick task checklist items via `update_task` (`checkItems`/`uncheckItems`).
  - Frontend fixes: Inbox actions now apply returned changes immediately without reload and link to Context mentions; fixed `selectedId` hijacking navigation in Context, Blueprints, and Files; protected unsaved Context edits from live WS resets; sandboxed HTML iframes in Canvas and Files; fixed Canvas undo removing added fields and toast Undo duplicating cards; fixed PreviewPanel stale state, TasksView modal/Escape/handoff bugs, AccountsPanel render-phase state update, `fitView` zero-dimension NaN, and remaining em dashes and uppercase labels.
- Agents: a surfaces panel beside a thread (panel button in the thread header). Open Browser (B), Terminal (T), Files (F), Diff (D), Pull request (P) or Linked items (L). Above them a git bar shows the branch, the pull request and Changes +n -n, with Pull (merges the base branch in, aborts on conflict) and Push (commits and pushes the branch). Routes in `server/routes/surfaces.ts`. The terminal runs one command at a time in the task worktree and is owner only.
- Desktop app: Server, then Reload (Ctrl+R) reloads the page, since the webview has no reload shortcut of its own. Needed to pick up a server update without restarting the app.
- Canvas: linking cards works. After Link, clicking anywhere on the other card (its title, text or buttons) links it; before, only the card's empty edges counted.
- Dropdowns (like All milestones in Tasks) use the app's dark or light theme instead of showing up white in the Linux desktop app.
- Open sign-up: the owner can let anyone who reaches the server create a member account from the sign-in page. Off by default, switched in Settings, Team.
- Desktop app in `desktop/` (Tauri, Rust). It asks for your Strata server address, checks it answers as a Strata server, then opens it so you sign in there. It remembers the server and connects on the next launch. Switch with Server, then Change server (Ctrl+Shift+K). `npm run desktop:dev` runs it, `npm run desktop:build` makes installers.
- Branch moved onto `fork/fix/model-menu`, which already holds upstream `main` and every earlier commit of this branch. Old local history kept on `backup/model-menu-local`.
- Room chat: delete a message for everyone, with a confirmation dialog. The delete is saved on the server and reaches every client.
- Tasks: a save can no longer overwrite a task that belongs to another project when two clients pick the same new task ID (409 instead).
- Tasks created together, for example by Finalize, keep their order on the board. Row sort order is now strictly increasing instead of wrapping after 10 writes in one millisecond.
- Tests: quote git `--format` arguments so the suite runs on Linux and macOS, not only Windows.
- Finalize: a first plan no longer drops the milestone of tasks made on the board beforehand, so the milestone filter still shows them.
- Feedback and Context suggestions show "3m ago" style times instead of raw ISO timestamps.
- Agents: when no AI can run a task (signed out, expired token), the task goes back to Ready instead of sitting "In progress", and the reply says it did not start.
- Installed app: no more blank page after a server update or restart. Missing build files now return 404 instead of the page itself, the page reloads when its code fails to load, and the offline cache is renamed to `strata-shell-v2` so bad v1 copies are dropped.

## Unreleased: this branch only (fork, 2026-12-05)

- `b50f403` Rename a project by clicking its name in the top bar.
- `56a8996` Canvas undo and redo: Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z or Ctrl+Y for your own edits (move, nudge, add, duplicate, paste, cut, delete, clear, link). A drag or a delete with its links is one step; undo restores only the fields you changed, so a teammate's edits survive. History is per canvas, per tab. Votes, comments and AI cards are not undoable. Zoom buttons and keys now share the same stops: 10, 25, 50, 100, 200, 400%.
- `5b3074b` Canvas Figma keyboard shortcuts and mouse: V and H tools, Space or middle-drag to pan, +/- and Shift+0/1/2 zoom, arrows nudge (Shift for 10), Ctrl/Cmd+C/X/V/D, Delete, Esc, N and Shift+N, T new note, C comment, Ctrl/Cmd+/ search. Scroll pans, Ctrl/Cmd+scroll zooms at the pointer (10% to 400%). Keys are ignored while typing or in a dialog.
- `c5c2362` Destructive actions confirm through an in-app `<dialog>` (`src/lib/confirm.ts`), because embedded browsers silently answer "no" to `window.confirm`.
- `38c2c72` Connectors shows only Composio, its connected apps and custom MCP servers. Native GitHub, Drive and SharePoint sign-ins stay in setup and Files.
- `a8afa71` Connect twelve apps through Composio (GitHub, GitLab, Slack, Google Drive, Notion, Linear, Jira, Gmail, Google Calendar, Figma, Discord, Asana). Hosted sign-in in a new tab, disconnect, owner only. Composio API v3.1.
- `303db75` Add a Composio API key in the app; verified before saving. `COMPOSIO_API_KEY` in `.env` still wins.
- `71e1876` Canvas prompt bar has a Chat option, on by default: the agent answers in Room chat with project context. Clearer error when a browser code is pasted instead of the `claude setup-token` token.
- `12954fd` Zoom controls move above the prompt bar on canvases narrower than 920 px. Empty chats explain what to do.
- `b9934ed` Model menu switches provider only on click, not hover.
- `cddcae0` Self-hosting guide in `docs/deploy.md`: AI accounts on a server, SMTP, app install, troubleshooting. Optional `AI_CLIS=true` Docker build arg installs the Claude and Codex CLIs.
- `e567f8b` Headings and labels use weight 500.
- `56c0cff` Each person connects their own AI accounts in Team and Public mode (ChatGPT device sign-in, Claude subscription token, API keys). Own accounts first, then owner-shared, then server CLI. `server/access/acting.ts` tracks who a request acts for.
- `5166abd` Invite emails over SMTP with Gmail, Outlook and Resend presets, connection check and test send. Adds nodemailer.
- `983c88e` Installable app (PWA): manifest, icons, service worker that caches the shell only.
- `f0812c2` Responsive layout: sidebar drawer, overlay Room chat, icon-only top bar buttons on small screens.
- `f40ff41` Delete canvas cards (with links), real browser voice input, real presence.
- `8ae92f7` Several AI accounts per provider with one-hour parking on usage limits and automatic failover. Fake quota percentages replaced by real status.
- `cefdce4` Fresh installs start empty; sample projects moved to `tests/fixtures/sample.ts`.

## Upstream main only (vapourdeus/strata, 2026-12-05 to 2026-12-07)

Not yet in this branch.

- 2026-12-07 `d85cd7d` Pilot triage fixes: task ID race, Canvas intent, edit and CSV preview, Finalize model, Blueprint navigation and labels, File search.
- 2026-12-07 `5d38f79` README and in-app walkthroughs updated for shipped features.
- 2026-12-07 `980aeef` Launch film recut to a calm 41 second version, new demo GIF.
- 2026-12-06 `950c48d` Serialize task ID allocation; abort Approve if the final worktree commit fails.
- 2026-12-06 `4821515` Agents composer overflow fix, Floorplan auto-rescan on merge, live relative timestamps.
- 2026-12-06 `14b05e2` Running agent indicators, two-way media in Agents and Astro, fixes for locked team onboarding, Git diff and commit errors, failed dispatch.
- 2026-12-06 `ec0d618` Generated SVGs no longer collapse to 0x0 in chat attachments and the lightbox.
- 2026-12-06 `04510e6` Built-in connectors restored on fresh installs; push local code to an empty GitHub repo.
- 2026-12-06 `ed76530` No auto-run on Agents model switch, Stop abort race fixed, per-user model and account honoured.
- 2026-12-06 `2936f16` Claude setup-token Enter timing fix; accountId kept in the connect UI.
- 2026-12-06 `b92fca8` Windows preview port collision fix; interactive ConPTY flow for `claude setup-token`.
- 2026-12-06 `c93b9cf` Never delete the local repo when linking GitHub; refuse when task branches or worktrees exist.
- 2026-12-06 `67b1385` Worktree path lookup fixed for Preview, Diff and Approve; legacy scratch repos auto-migrated.
- 2026-12-06 `41ba602` Official `claude setup-token` flow replaces hardcoded Claude OAuth PKCE.
- 2026-12-06 `cc9979e` Auto task permissions per CLI (Claude auto, Codex approve-for-me, Gemini yolo); task-thread follow-ups stay in task mode.
- 2026-12-06 `79a5d70` PKCE OAuth, inline chat visuals, WhatsApp-style replies, edge delete, Finalize brief chat and net-new re-finalize, Astro assistant.
- 2026-12-06 `7a0c077` Real project repos, auto-commit and PR, View changes, real Approve and conflict resume, 60 s GitHub sync, Connect GitHub and Preview.
- 2026-12-06 `497498e` Task-mode Claude and Codex runs may install packages and run tests.
- 2026-12-06 `f5e4f00` Claude plan mode off in chat, full context and canvas layout actions, inline media, stop buttons, browser OAuth, selectable card text, Agents preferences.
- 2026-12-06 `77f3db9` Universal AI workspace actions, semantic chat context, drag and scroll fixes, OAuth setup, popup notifications.
- 2026-12-06 `6229c6c` Smart chat scroll with unread jump arrow and typing signal; tag-only AI chat.
- 2026-12-06 `9ee6b03` Cancel canvas runs, re-add deleted suggested cards, AI card comments, named AI account switcher, optional member AI onboarding.
- 2026-12-06 `b0e1c54` `@codex`, `@claude`, `@gemini` routing, Shift+Enter multiline, drag-and-drop media, resizable Room chat, error toasts, copy tick.
- 2026-12-06 `81accb2` One-click Copy invite link.
- 2026-12-06 `3ff14ed` Tailscale onboarding: dynamic port, auto HTTPS via Tailscale Serve, HTTP fallback.
- 2026-12-06 `d8f0421` Humans tab, AI delegate boundaries, reasoning effort, UX, accessibility and security fixes.
- 2026-12-06 `952839f`, `4942025` README "built by Multiverse Systems" badge.
- 2026-12-05 `bec55ce` Sign-in first, Inbox (agent questions routed to people, let my AI answer, held runs, reviews), multiple AI accounts, invite emails, phone layout. Folds in several of this branch's features.

## Shared history

### 2026-12-05

- `438418d` Blank projects, guided walkthroughs from the sidebar question mark, provider-then-model picker (Anthropic, OpenAI, Google, live model lists, custom model id). Fix: cards failed to save in a project with no milestones.
- `0b89dfc` Team mode: Just me, Team and Public; owner claim; email and password accounts; invite links; Same Wi-Fi, Tailscale and Cloudflare tunnel sharing; `deploy/` with Docker, Caddy and Render; mirroring through Google Drive for desktop and OneDrive folders.
- `1dbcbc2` Show the GitHub username for `gh` CLI connections.
- `8e0e52b` README: Windows PowerShell note.
- `b47b4d3` Track `src/data` so fresh clones run.
- `d668f5d` README with walkthrough, screenshots and demo GIF.

### 2026-12-04

- `85ba1c5` Phase 2: 38.5 s launch film with HyperFrames, rendered at 4K, delivered as 1080p H.264, frame-audited.
- `cf79670` Milestone 6: `.env.example`, Dockerfile, docker-compose, README, Phase 1 gate (typecheck clean, 48 tests, build, smoke test).
- `d326689` Milestone 5: frontend wired to the live API and WebSocket, import flow, feedback API, server-driven finalize, streaming replies, safe file serving.
- `51c9f02` Milestone 5 server: existing project import, migration bundles, feedback API, Markdown export.
- `afc00fc` Milestone 4: Files storage, two-way Drive and SharePoint mirror, GitHub, MCP and Composio connectors.
- `6d518b9` Milestone 3: agent runner bridge, worktrees, inline questions, quota handoff.
- `98ed8af` Milestone 2: live canvas generation, multi-media assets, 3-step finalize.
- `8aa76ed` Milestone 1: SQLite and Drizzle store, seed, provider auth, Hono server.
- `fcb641e` Baseline: UI shell, vendored Floorplan, specs.

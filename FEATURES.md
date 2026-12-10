# Features

What each Strata feature does and how it works, as built on branch `fix/model-menu`. Update this file whenever a feature is added or changed. Features that exist only on upstream `main` are listed in `CHANGELOG.md`.

## Onboarding and AI accounts

- **Setup dialog.** On first launch Strata looks for the `claude`, `codex`, `gemini` and `gh` CLIs. Click **Use CLI session** for each one you are signed in to, paste an API key instead, or skip and use the local runner. Revisit from **Setup guide** in the sidebar.
- **Empty start.** A fresh install has no projects. The empty state offers New project, Import and Connect AI accounts.
- **Several accounts per provider.** Claude, Codex and Gemini can each have several accounts (API keys, or extra CLI sign-ins in their own `CLAUDE_CONFIG_DIR` or `CODEX_HOME` folders). If an account hits a usage or rate limit before producing output, it is parked for one hour and the request moves to the next account. Model pickers show real status: Ready, number of accounts, At its limit, Not connected, Local.
- **Personal accounts.** In Team and Public mode each member connects their own: **Sign in with ChatGPT** (device code via `codex login --device-auth`), a Claude subscription token from `claude setup-token`, or API keys. Order of use: your accounts, then accounts the owner shares, then the server's CLI login. Nobody sees or uses a teammate's personal account.
- **Model picker.** Pick provider first (Anthropic, OpenAI, Google), then a model from the built-in list, the provider's live list, or any model id. The choice is saved per provider. The provider list changes on click only.
- **Local runner.** `STRATA_RUNNERS=local` makes no external calls and gives offline answers, for a first look and for tests.

## Canvas

Live, shared infinite dot-grid board per project. A project can have several canvases (initial concept plus feature canvases for an existing build).

- **Cards.** Notes, wireframes (HTML), visuals (SVG or image) and files (PDF, TXT, MD, CSV, HTML). Add a note by hand, drop files on the board, or have a model make a card from the prompt bar. Link cards, vote, comment, save a card into Files, delete a card (its links go too).
- **Prompt bar.** Choose Chat (default), Note, Wireframe, Visual or File. Chat answers in Room chat with project context; the others create cards. Voice input uses the browser's speech recognition where available.
- **Room chat.** Team chat beside the canvas. `@ai` pulls in the model and follows the prompt bar choice. Deleting a message for everyone is in progress.
- **Presence.** Everyone on the same server sees each other's cursors and edits live over WebSockets.
- **Keyboard and mouse (Figma style).** V move, H or hold Space to pan, middle-drag pans, scroll pans, Ctrl/Cmd+scroll zooms at the pointer, +/- zoom, Shift+0 (100%), Shift+1 (fit, also available as a Fit button in the zoom bar), Shift+2 (selection), Shift+click and Shift+drag marquee multi-select (drag, nudge, align, distribute, frame, duplicate or delete multiple cards together), snapping alignment guides (hold Alt to disable), resizable frames that move contained cards, 4 built-in board templates, arrows nudge (Shift for 10), Ctrl/Cmd+C/X/V/D, Delete, Esc, N and Shift+N to move between cards, T new note, C comment, Ctrl/Cmd+/ search. Keys are ignored while typing or in a dialog. Zoom steps: 10, 25, 50, 100, 200, 400%.
- **Undo and redo.** Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z or Ctrl+Y undo your own edits: move, nudge, add, duplicate, paste, cut, delete, clear, link. One drag is one step. Undo restores only the fields you changed, so a teammate's later edits survive. History is per canvas and per browser tab. Votes, comments and AI cards are not undoable.
- **Finalize design.** Three steps run by a frontier model that reads every card, file and room message: (1) clarifying questions, (2) a plain-English brief to confirm, (3) generation of Context docs, a Floorplan blueprint and milestone tasks. On a feature canvas it appends a Feature Context doc and new tasks without overwriting shipped work. Endpoints: `/finalize/clarify`, `/finalize/brief`, `/finalize/forge`.

## Agents

- **Threads.** Chat with Claude Opus, Codex, Gemini and Fable inside Strata, with streaming replies and light Markdown. Every thread reads the project's Context, Blueprints, Files and Tasks.
- **Dispatch as task.** A task runs in its own git worktree and branch (`server/runners/worktrees.ts`), so agents never collide. Progress streams onto the task card.
- **Inline questions.** When an agent needs a decision it asks with clickable options. Your answer is written back into Context so every other agent sees it, and the task unblocks.
- **Handoff.** If a model nears its limit, **Continue with** moves the thread and branch to another model with context kept.
- **Surfaces panel.** A right-hand panel beside a thread with Browser (the task preview over direct localhost or authenticated `/preview/<id>/` proxy with HMR, or any address), Terminal (real PTY + xterm.js shell with resize, Ctrl+C and `/exec` fallback, owner only), Files (browse and read the worktree), Diff, Pull request (state, checks, approvals, or open one), Run timeline (`R`, structured events per run) and Linked items. Its git bar shows the branch, PR and changes, with Pull and Push.
- **Ask agent drawer.** A slide-over to ask about the current file, node or task from any module.

## Context

- Product overview and feature docs, with Tree, A-Z and Recent navigation.
- Editing, Suggesting and Viewing modes. Agents propose edits as tracked suggestions you accept or reject. Passage comments.
- Version history (up to 50 snapshots per doc) with inline line diffs and one-click restore, plus Backlinks showing referencing Tasks, Blueprints, Canvas cards and Context docs.
- Export any doc as Markdown (`/context/:docId/export`).

## Blueprints

- **Floorplan (default).** Interactive system map from `vendor/floorplan`. Double-click a box to zoom in. The Ask bar at the bottom and right-click on a node or link (`#ask=host`) send the question to the project agent. Theme follows dark and light mode. Shows "No architecture map yet" until Finalize or an import creates one.
- **Mermaid.** Architecture flowchart with toggleable source.
- **Documents.** Containers, components and feature blueprints linked to code paths.
- **Drift detection.** Compares blueprint paths against `git ls-files` to flag missing paths and unmapped source directories, with one-click Ask agent to update the blueprint.

## Tasks

- **Board (default).** Kanban columns Backlog, Ready, In progress, In review, Done, with drag and drop, milestone and assignee filters, text search, Blocked indicators and a Schedules modal for recurring tasks. Also Table and Roadmap views.
- **Task detail.** Inline-editable title and description, `Blocked by` cycle-checked dependencies, auto-run queue toggle (`maxConcurrentRuns` per project), due date, assignee, checklist with progress bar on the card (agents can tick completed items during runs via `update_task`), second-model AI review card, threaded comments, linked Context and Blueprints.
- **Agent work.** Dispatch to a model (or let the auto-run queue dispatch unblocked tasks up to the concurrency cap), two-way GitHub issues sync, see pull request and CI status on the card, merge from the card when checks pass (GitHub via `GITHUB_TOKEN`, OAuth app or `gh` CLI).

## Files

- Drag-and-drop explorer with List and Grid views, full nested folder breadcrumbs, filename search, folders, moves, uploads, previews and **Ask agent about this file**. Files are served with safe content types, `nosniff` and a sandbox CSP.
- **Two-way mirror.** **Link a cloud folder** picks a Google Drive for desktop or OneDrive folder found on the computer, with no sign-in. Or paste a Google Drive or SharePoint link with your own OAuth app (Drive API v3 changes, Microsoft Graph delta).

## Feedback

- Inbox of reports (`FB-N`), quote-backed themes (`THM-N`), one-click **Create task**.
- Ingest API: `POST /v2/reporting-api/feedback` with the project's reporting key as a Bearer token and `{ "reporter", "content" }`.

## Connectors

- **Composio.** Add a Composio API key in the app (checked before saving) or with `COMPOSIO_API_KEY`. Then connect GitHub, GitLab, Slack, Google Drive, Notion, Linear, Jira, Gmail, Google Calendar, Figma, Discord or Asana through Composio's hosted sign-in. One Composio user for the whole workspace; connect and disconnect are owner only.
- **Custom MCP servers.** Add any open MCP server (`/connectors/mcp`).
- Native GitHub, Drive and SharePoint sign-ins live in setup and Files, not in Connectors.

## Import an existing project

- **Import project** in the top bar takes a local folder or GitHub repo, scans it with Floorplan, builds a blueprint and drafts Context.
- **Chat migration.** Copy a migration prompt into an existing Claude, Codex or ChatGPT session; paste the returned bundle to import rulings, open questions, branches and conventions into Context, Tasks and Agents.

## Projects

- New project creates an empty project with one canvas and one chat. The app reopens the project you were in.
- Rename a project by clicking its name in the top bar.
- Delete a project (owner only) from the project menu. A confirm step lists what goes and asks for the project name. Its runs and Previews stop, and its rows, repo, worktrees and files under the data dir are removed. A repo linked from elsewhere on disk and the GitHub repo are kept.

## Sharing, access and team

- **Modes.** Just me (no sign-in, this computer only), Team, Public. Every API, Floorplan and WebSocket request is checked against the mode and session.
- **Accounts.** Owner claims from the host machine or with a one-time code in the server log. Email and password (scrypt), HttpOnly cookies, member removal, `npm run reset-password`.
- **Invites.** One-time links that expire after 7 days. Optional email invites over SMTP (Gmail, Outlook, Resend presets or any server), verified before saving, with a test send. `SMTP_*` in `.env` overrides the app setting.
- **Open sign-up.** Off by default. The owner turns it on in Settings, Team ("Anyone with the address can sign up"); the sign-in page then shows Create one, which makes a member account without an invite. Never available in Just me mode.
- **Reach.** Same Wi-Fi, Tailscale, or a Cloudflare public tunnel, always to Strata's built server.

## Interface

- Graphite dark theme by default, light toggle, rules from `CLAUDE.md`.
- Headings and labels use weight 500 throughout, including onboarding, sign-in, the empty workspace, AI accounts and Reset project plan.
- Responsive: sidebar becomes a drawer, Room chat overlays the canvas, top bar buttons become icons on narrow screens.
- Guided tours from the sidebar question mark spotlight real controls and advance when you act (canvas, tasks, agents, files, inviting).
- Command palette, in-app confirmation dialogs for destructive actions.
- Installable PWA; the service worker caches only the app shell, never live data.

## Deploy

- `npm run dev` for development, `npm run build && npm start` for production on port 8787.
- `docker compose up --build` (Team mode, data in the `strata-data` volume).
- `deploy/` for a server with Caddy and automatic HTTPS, `render.yaml` for one-click Render. Optional `AI_CLIS=true` build arg installs the Claude and Codex CLIs. Full guide in `docs/deploy.md`.

## Desktop app

- `desktop/` holds a Tauri app. It opens on a connect screen: enter the address of a Strata server, it checks `/api/health` from Rust, then loads that server in the window, where you sign in as usual.
- The last server is remembered and reconnects on launch. If it is unreachable, the connect screen shows the error with the address filled in.
- Server, then Change server (Ctrl+Shift+K) goes back to the connect screen. Only the local connect page can call the app's Rust code; remote servers get no app access.
- `npm run desktop:dev` runs it; `npm run desktop:build` makes installers for the current OS (needs Rust and the Tauri system packages).

## Launch film

- `launch-video/` HyperFrames project using the app's real tokens, logo and copy. Output `launch-video/out/strata-launch-1080p.mp4`.

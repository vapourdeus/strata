<div align="center">

<img src="docs/logo.svg" width="64" height="64" alt="Strata logo" />

# Strata

**Design software with your team and your AI on one live canvas, then let coding agents build, preview and ship it.**

Self-hosted. MIT licensed. Runs on the Claude, Codex and Gemini accounts you already pay for.

[![License: MIT](https://img.shields.io/badge/license-MIT-3f3f46?style=flat-square)](./LICENSE)
[![Node 22+](https://img.shields.io/badge/node-22%2B-3f3f46?style=flat-square)](https://nodejs.org)
[![Self-hosted](https://img.shields.io/badge/self--hosted-yes-3f3f46?style=flat-square)](#quickstart)
[![Docker](https://img.shields.io/badge/docker-ready-3f3f46?style=flat-square)](#run-with-docker)

<a href="https://multiversesystems.dev/"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/brand/built-by-multiverse-systems-dark.png" /><img src="docs/brand/built-by-multiverse-systems-light.png" height="44" alt="Built by Multiverse Systems" /></picture></a>

[Quickstart](#quickstart) · [How to use it](#how-to-use-it) · [Share with your team](#share-with-your-team) · [Deploy](#deploy-on-your-own-server) · [Configuration](#configuration) · [FAQ](#faq)

<br />

<img src="docs/demo.gif" alt="Strata demo: copy-pasting between AI agents, then one shared workspace with Canvas, Tasks and the Claude to Codex handoff" width="880" />

<sub>[Watch the full 41 second launch film](launch-video/out/strata-launch-calm-1080p.mp4)</sub>

</div>

---

## Why Strata

Building with AI today means juggling a whiteboard, a team chat, a doc, a Kanban board, a cloud drive, a terminal and three different coding agents, none of which know about each other.

Strata puts all of it in one workspace that shares a single source of truth:

- **Sketch together.** Teammates and models drop notes, wireframes, generated visuals and files on a live Canvas with presence cursors and Room chat.
- **Finalize once, refine any time.** Turn a Canvas into product Context docs, an interactive Blueprint architecture map and milestone Tasks. Re-finalizing later only adds net-new work and protects started or edited tasks.
- **Build, preview and approve in real git repos.** Every project starts with its own local git repository. Dispatch tasks to Claude, Codex or Gemini in isolated git worktrees, inspect unified diffs with **View changes**, launch a live **Preview** with a shareable team URL, and click **Approve** to merge locally or via GitHub PR.
  Note: task agents run install and test commands directly on the Strata host, which is the same trust level as Preview and running these CLIs on your own computer.
- **Keep architecture maps live.** Blueprints automatically rescans your repository after every merged task so your Floorplan stays aligned with the real code.
- **Collaborate across Humans, Agents and Astro.** Discuss decisions in **Humans** topic channels that project AIs can read and act on, chat with full-context **Agents** with two-way media, or ask **Astro** to teach you Strata or make workspace edits directly.
- **Keep files where they live.** Two-way mirror with a Google Drive, OneDrive or SharePoint folder through the desktop apps you already have.
- **Work as a team.** Invite teammates with one-time links over Tailscale or your own server, pool personal and shared AI accounts with automatic failover, and configure optional AI Delegate rules for routine questions.

No new subscriptions. Strata uses the Claude, Codex and Gemini subscriptions or API keys you already pay for.

## Quickstart

You need [Node 22+](https://nodejs.org) and git.

```bash
git clone https://github.com/vapourdeus/strata.git
cd strata
npm install
npm run dev
```

Open **http://localhost:5173**. First launch walks you through creating the owner account, choosing **Just me** or **With my team**, connecting your AI accounts, and starting your first project (blank canvas, import an existing repo, or open the optional example project).

> **Windows:** if PowerShell says "running scripts is disabled on this system", type `npm.cmd` instead of `npm` (for example `npm.cmd install` and `npm.cmd run dev`). It is the same command without the blocked script wrapper.

> **No AI account yet?** Run `STRATA_RUNNERS=local npm run dev` (PowerShell: `$env:STRATA_RUNNERS="local"; npm run dev`). Strata uses a built-in local runner and makes no external calls, which is handy for a first look.

### Run with Docker

```bash
cp .env.example .env   # optional
docker compose up --build
```

Open **http://localhost:8787**. One container serves the API, live sync and the web app, with sign-in on (`STRATA_MODE=team`). The container log prints a claim link for creating the owner account, and onboarding continues straight into team setup. Data lives in the `strata-data` volume.

CLIs on your host are not visible inside the container, so with Docker add API keys to `.env` (see [Configuration](#configuration)) or connect accounts inside **Settings → AI accounts**.

## How to use it

A first session takes about ten minutes. Click the **?** button at the bottom of the sidebar any time for interactive **Guided walkthroughs**, or open **Astro** in the bottom-left corner to ask how anything works.

### 1. Connect your AI accounts

<img src="docs/screenshots/setup.png" alt="Setup dialog detecting signed-in Claude and Codex CLIs" width="720" />

On first launch Strata detects signed-in `claude`, `codex`, `gemini` and `gh` CLIs on your machine. You can also connect multiple **Claude** subscriptions (browser OAuth sign-in and code exchange), **ChatGPT / Codex** subscriptions (device code sign-in), **Gemini** sessions, or API keys inside **Settings → AI accounts**.

Each teammate can add personal accounts, owners can add shared team accounts, and every model picker lets you choose your model, reasoning effort and account independently without overriding teammates. When an account hits a usage limit, Strata automatically fails over to the next available account.

### 2. Shape the idea on Canvas

<img src="docs/screenshots/canvas.png" alt="Canvas with notes, a wireframe and room chat" width="720" />

- Click **Add note** to drop an idea, or type plain language in the prompt bar at the bottom to ask for a note, wireframe, visual, diagram or PDF without picking a mode.
- Drag and drop or paste images and files (PNG, SVG, PDF, TXT, MD, CSV, HTML) onto the board or into **Room chat**.
- Link cards to show relationships, and click any connecting line to delete a link.
- Open **Room chat** to talk with your team. Reply directly to specific messages, or tag `@ai`, `@claude`, `@codex` or `@gemini` to pull an AI into the conversation. AI-generated visuals render inline as drafts until you click **Save to Files**.
- Select a card to comment on it or delete it (the Delete key works too).
- Figma shortcuts work: V move, H or hold Space to pan, scroll to pan, Ctrl/Cmd+scroll to zoom, +/- zoom, Shift+0/1/2 (100%, fit, selection), arrows nudge (Shift for 10), Ctrl/Cmd+C/X/V/D, Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z (undo and redo your own canvas edits), Delete, Esc, N and Shift+N (next, previous card), T (new note), C (comment), Ctrl/Cmd+/ (search).
- Everyone connected to the same Strata workspace sees each other's cursors and edits live.

When the canvas has your core ideas, click **Finalize design**. A 3-step wizard walks you through:

1. **Clarify:** answer open questions with quick options or your own custom answer.
2. **Review brief:** chat directly with the AI on Step 2 to refine the brief before anything is created.
3. **Approve plan:** review and generate product docs in **Context**, an architecture map in **Blueprints**, and milestone tasks in **Tasks**.

Re-finalizing a canvas after edits only proposes net-new additions and protects tasks that are already started or edited.

### 3. Review live Blueprints and Context

<img src="docs/screenshots/blueprints.png" alt="Blueprints showing a Floorplan system map" width="720" />

**Blueprints** shows an interactive system map built with [Floorplan](https://github.com/haydenschmitty/floorplan), alongside Mermaid and Documents tabs. Double-click any box to zoom in, right-click a component, or ask a question in the top-center Ask bar. Answers come from the project agent with full project context.

Whenever a task is approved and merged into `main`, Strata automatically rescans your real repository in the background so the Floorplan map stays up to date with your codebase.

**Context** holds the written product and technical docs. Agents and teammates propose edits as tracked suggestions you can accept or reject, and you can export everything as Markdown.

<img src="docs/screenshots/context.png" alt="Context document with a tracked suggestion" width="720" />

### 4. Build, preview and approve on Tasks

<img src="docs/screenshots/tasks.png" alt="Tasks Kanban board with agent progress on each card" width="720" />

Every project automatically gets a real local git repository (`main` branch). **Tasks** opens on a Kanban board (Table and Roadmap views are one click away). Open a task, pick a model and click **Spawn agent** (or toggle **Dispatch as task** in Agents). The agent:

1. gets its own isolated git worktree and branch (`agent/<task-id>`), so parallel agents never step on each other
2. writes code, installs dependencies, runs tests and commits its changes
3. moves the task to **In review** when ready

From any task card with a branch, you can:

- **View changes:** inspect the unified file diff directly in Strata.
- **Preview:** launch the app from the task worktree (auto-detected start command, live server logs, Stop button, and a shareable preview URL that works over Tailscale or your team address). You can also run **Preview main** from the Tasks header.
- **Request changes:** send feedback straight back to the agent on the same branch.
- **Approve:** merge into `main` locally (or merge the pull request via GitHub when connected) and trigger a background Blueprint rescan. If there is a merge conflict, Strata asks the agent to resolve it.

Want GitHub pull requests and CI checks? Open **Settings → Project → Connect GitHub** to create a private repo or link an existing empty repo. Strata pushes existing commits and active branches, opens one PR per task, and runs a 60-second two-way sync for CI checks, reviews, comments and merges. You can also configure the project's **Preview start command** and manage `.env` secrets (kept out of git) in **Settings → Project**.

### 5. Collaborate in Agents, Humans and Astro

<img src="docs/screenshots/agents.png" alt="Agents thread where Codex asks an inline question" width="720" />

- **Agents:** Each task and project conversation has full access to your Context, Blueprints, Files and Tasks. Running threads show pulsing indicators in both the sidebar and thread list, with a **Stop** button to cancel immediately. Drag, drop, paste or attach images and files, inspect AI-generated visuals inline with **Save to Files**, or toggle **Dispatch as task** to turn a message into a code branch. When an agent hits a decision it asks inline with clickable options, and if a model nears its usage limit Strata offers **Continue with** another model while preserving the thread, branch and context.
- **Humans:** Topic-based dev channels (`#general`, `#auth`, etc.) where teammates coordinate without leaving the workspace. Tag teammates with `@handle` to ping their Inbox, tag `@ai`, `@claude`, `@codex` or `@gemini` for live input, share images and files both ways, and click **Update Context** or **Send AI to build** to turn a team discussion straight into tracked docs or a task worktree. Every channel is visible to project AIs.
- **Astro:** Click the **Astro** pill in the bottom-left corner from any tab to open your persistent workspace assistant. Ask how any feature works, attach screenshots or files, or tell Astro to create or arrange Canvas cards, draft inline visuals, add Tasks, propose Context edits or post in Humans channels.

### 6. Files and Feedback

<img src="docs/screenshots/files.png" alt="Files explorer mirrored to Google Drive" width="720" />

- **Files** is a drag-and-drop explorer for uploads, saved visuals and generated documents. Click **Link a cloud folder** and pick a folder from Google Drive for desktop or OneDrive on your computer (Strata detects them with no extra sign-in). Changes stay mirrored both ways. Linking a Drive or SharePoint URL with your own OAuth app also works.
- **Feedback** collects reports from your users through an authenticated API (below). Strata groups them into themes and turns any report into a task in one click.

<img src="docs/screenshots/feedback.png" alt="Feedback inbox with reports and a create task button" width="720" />

### Already have a codebase?

Click **Import project** in the top bar and point it at a local folder or a GitHub repository. Strata scans the repo, builds an interactive Floorplan Blueprint of the existing system, and lets you plan new features on Canvas or dispatch tasks straight away.

## Share with your team

On first launch you create an owner account with an email and password, then choose **Just me** or **With my team**. You can switch later in **Settings → Workspace**.

To bring people in, open **Settings → Team and invites**:

1. Pick where your team opens Strata:
   - **This computer only** while you work alone.
   - **Over Tailscale** for a private team network. Strata detects your Tailscale address and HTTPS Serve URL when installed and signed in.
   - **Your own server** for an always-on address with your own domain.
2. Click **Create & copy invite link**, or type an email address to send it. Links work once and expire after 7 days.

Strata records the address and checks that it reaches this instance. It never opens firewall ports or installs anything for you.

Everyone who joins has their own name, `@handle`, cursor, personal AI accounts and session.

### Inbox and AI Delegate

Teammate `@mentions`, agent questions, review requests and updates land in **Inbox** at the top of the sidebar, with click-to-jump highlighting back to the exact message. Answer in your own words, pick an option, or configure optional **AI Delegate** rules in **Settings → Agents** so your AI can auto-answer routine questions within your boundaries while escalating major decisions. Delegate replies are clearly labeled and logged.

### AI accounts, Project settings and Email

- **Settings → Project:** Connect GitHub (create or link repo), set the Preview start command, and manage project `.env` variables excluded from git.
- **Settings → AI accounts:** Add multiple Claude, ChatGPT / Codex or Gemini connections as Personal or Company shared, with automatic failover on usage limits.
- **Settings → Agents:** Configure auto-resume behavior and optional AI Delegate boundaries.
- **Settings → Email (optional):** Send invite links by email through Gmail, Outlook, Resend or any SMTP server. On servers set the `SMTP_*` variables instead.

### Install as an app

Strata is an installable web app. In Chrome or Edge use **Install app** in the address bar. On a phone use **Add to home screen**.

## Deploy on your own server

For a team that wants Strata always on, run it on a server with your own domain. Caddy fetches the HTTPS certificate automatically:

```bash
cp deploy/.env.example deploy/.env      # set DOMAIN and your API keys
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
docker compose -f deploy/docker-compose.yml logs strata    # open the claim link
```

Or deploy in one click:

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/vapourdeus/strata)

The server prints a one-time claim link on first start, so only you can create the owner account. Add `SMTP_*` to `deploy/.env` to email invites, and `AI_CLIS=true` so each teammate can sign in with ChatGPT or their Claude subscription. See [docs/deploy.md](docs/deploy.md) for AI accounts on a server, email, installing the app, updates, backups, other hosts and troubleshooting.

### Desktop app

Teammates can use the desktop app instead of a browser tab. It asks for your server address, then shows your server's sign-in. Build it with Rust installed:

```bash
npm run desktop:build    # installers land in desktop/src-tauri/target/release/bundle
```

## What's inside

| Module | What it does |
| --- | --- |
| **Canvas** | Live spatial board with presence cursors, Room chat (`@ai`, replies, media), notes, clickable edge deletion, and AI-drafted wireframes, visuals and files. **Finalize design** turns it into a plan and handles incremental updates. |
| **Agents** | Full-context threads with Claude, Codex, Gemini and Fable. Pulsing running indicators, Stop controls, two-way media, per-user model and account selection, **Dispatch as task**, inline questions and model handoff. |
| **Humans** | Topic-based team channels visible to project AIs, with `@handle` Inbox pings, `@ai`/`@claude`/`@codex`/`@gemini` tagging, two-way media, **Update Context** and **Send AI to build**. |
| **Context** | Product overview and feature docs with tracked suggestions, comments and Markdown export. |
| **Blueprints** | Interactive Floorplan architecture map that auto-rescans after every merged task, top-center Ask bar wired to the project agent, plus Mermaid diagrams and docs. |
| **Tasks** | Kanban board by default, plus Table and Roadmap. Per-project git repo, isolated task worktrees, **View changes** diffs, live **Preview** with shareable URLs, **Approve** merges and 60s GitHub PR sync. |
| **Files** | Real uploads, previews and two-way mirroring with Google Drive, OneDrive or SharePoint folders. |
| **Feedback** | Inbox with an authenticated ingest endpoint, themes and one-click task creation. |
| **Astro** | Persistent workspace assistant that explains how Strata works and executes real actions across Canvas, Tasks, Context and Humans with two-way media. |

## Configuration

Everything is optional. Copy `.env.example` to `.env` and fill in only what you need.

| Variable | What it is for |
| --- | --- |
| `STRATA_MODE` | `local` (Just me), `team` or `public`. Leave unset to choose in the app. Set it on servers. |
| `STRATA_RUNNERS` | `auto` (CLI, then API key, then local) or `local` for no external calls |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` | Used when the matching CLI or subscription account is not connected |
| `STRATA_CLAUDE_MODEL`, `STRATA_CODEX_MODEL`, `STRATA_GEMINI_MODEL` | Optional default model overrides per provider |
| `GITHUB_TOKEN` or `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | Pull requests, CI checks, merges, repo creation and private repo import. A signed-in `gh` CLI also works. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google Drive by link, on servers. Not needed with Google Drive for desktop. |
| `MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET` / `MICROSOFT_TENANT_ID` | SharePoint / OneDrive by link, on servers. Not needed with the OneDrive app. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Sends invite emails. When set, they replace the settings in **Settings → Email (optional)**. |
| `COMPOSIO_API_KEY` | Optional Composio bridge for other SaaS tools. You can also add the key in Connectors. |
| `STRATA_PUBLIC_URL` | The URL people open Strata at. Used for OAuth callbacks and invite/preview links. |
| `STRATA_SHARE_PORT` | Port for local Wi-Fi sharing, default `8790` |
| `DATABASE_URL`, `STRATA_DATA_DIR`, `PORT`, `HOST` | Storage and network. Servers set `HOST=0.0.0.0`. |

OAuth callback URLs are `<STRATA_PUBLIC_URL>/api/auth/<github|google|microsoft>/callback`.

## Feedback API

Each project has a reporting key under **Feedback**, **Connect**. Send reports from your own app or support tool:

```bash
curl -X POST http://localhost:8787/v2/reporting-api/feedback \
  -H "Authorization: Bearer <reporting key>" \
  -H "Content-Type: application/json" \
  -d '{"reporter": "customer@example.com", "content": "Feedback text in Markdown"}'
```

## FAQ

**Does my code or data leave my machine?**
Only when you ask a model to do something or connect an external integration like GitHub. Prompts go to whichever provider runs that agent (through your own CLI, subscription account or API key). The database, project repos, files and worktrees stay in `./data` (or `STRATA_DATA_DIR`). With `STRATA_RUNNERS=local`, nothing leaves at all.

**Do I need to pay for anything?**
No. Strata is free and open source. It uses AI subscriptions or API keys you already have.

**Can my team use it together?**
Yes. Open **Settings → Team and invites**, switch to Team and send invite links (see [Share with your team](#share-with-your-team)), or [deploy it on a server](#deploy-on-your-own-server). Everyone sees the same Canvas, cursors, Humans channels, previews and board in real time.

**I forgot my password.**
Ask the owner to remove you in **Settings → Team and invites** and send a new invite. Owners can reset any password on the machine that runs Strata with `npm run reset-password -- you@example.com` (on Docker: `docker compose exec strata npx tsx server/access/reset-password-cli.ts you@example.com`).

**Why Google Drive for desktop instead of signing in with Google?**
Signing in with Google needs an OAuth app registered by whoever runs the server. The desktop apps already sync a folder on your computer, so Strata mirrors through that folder with no setup. On a server without the desktop apps, register an OAuth app and use the Drive link option.

**Something looks broken. How do I start fresh?**
Point `STRATA_DATA_DIR` at a new folder for a completely clean install, or run `npm run seed -- --reset` to restore the sample workspace.

## Architecture

```
src/       React 19 + Tailwind 4 web app
server/    Hono API on Node, WebSockets for live sync, Drizzle ORM on SQLite / libSQL
  actions.ts     Shared workspace action executor (Canvas, Tasks, Context, Humans, inline media)
  runners/       Claude, Codex and Gemini bridges (CLI, subscription PTY/OAuth, API fallback) and git worktrees
  preview/       Auto-detected dev server previews, live log streaming and team proxy
  canvas/        Artifact generation and the 3-step finalize flow
  floorplan/     Blueprint compile, repository scans and post-merge auto-rescan
  access/        Modes, accounts, invites, sessions and team sharing routes
  integrations/  GitHub PR/CI sync, Drive, OneDrive, SharePoint, MCP and Composio
  routes/        REST + SSE + WebSocket endpoints including Astro assistant
vendor/floorplan   Floorplan by Hayden Smith, used as-is
launch-video/      The launch film, built with HyperFrames
```

In development Vite serves the app on 5173 and proxies `/api`, `/ws` and `/floorplans` to the API on 8787. In production one Node process serves everything on 8787 (or `PORT`).

## Contributing

Issues and pull requests are welcome.

```bash
npm run typecheck
npm test            # vitest, runs fully offline
npm run build
```

Please keep the interface rules in [CLAUDE.md](./CLAUDE.md): one graphite palette, sentence case, no gradients, no em dashes and no emoji.

## Credits

- Architecture maps by [Floorplan](https://github.com/haydenschmitty/floorplan), Hayden Smith (MIT).
- Interface direction follows [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky (CC BY 4.0).
- Icons by [Lucide](https://lucide.dev) (ISC).
- Thanks to [@reivering](https://github.com/reivering) for the pull requests that proposed several AI accounts per provider, invite emails over SMTP, the installable app, the phone and tablet layout, and card deletion with real presence. Those ideas are in Strata now.

## License

[MIT](./LICENSE)

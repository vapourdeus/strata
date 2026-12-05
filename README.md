<div align="center">

<img src="docs/logo.svg" width="64" height="64" alt="Strata logo" />

# Strata

**Design software with your team and your AI on one live canvas, then let coding agents build it.**

Self-hosted. MIT licensed. Runs on the Claude, Codex and Gemini accounts you already pay for.

[![License: MIT](https://img.shields.io/badge/license-MIT-3f3f46?style=flat-square)](./LICENSE)
[![Node 22+](https://img.shields.io/badge/node-22%2B-3f3f46?style=flat-square)](https://nodejs.org)
[![Self-hosted](https://img.shields.io/badge/self--hosted-yes-3f3f46?style=flat-square)](#quickstart)
[![Docker](https://img.shields.io/badge/docker-ready-3f3f46?style=flat-square)](#run-with-docker)

[Quickstart](#quickstart) · [How to use it](#how-to-use-it) · [Share with your team](#share-with-your-team) · [Deploy](#deploy-on-your-own-server) · [Configuration](#configuration) · [FAQ](#faq)

<br />

<img src="docs/demo.gif" alt="Strata demo: live Canvas, Tasks board with agent handoff, end card" width="880" />

<sub>[Watch the full 38 second launch film](launch-video/out/strata-launch-1080p.mp4)</sub>

</div>

---

## Why Strata

Building with AI today means juggling a whiteboard, a chat window, a doc, a Kanban board, a cloud drive and three different coding agents, none of which know about each other.

Strata puts all of it in one workspace that shares a single source of truth:

- **Sketch together.** Teammates and models drop notes, wireframes and files on a live Canvas with presence cursors.
- **Finalize once.** One click turns the Canvas into product docs, an architecture map and a milestone task board.
- **Build with agents.** Dispatch any task to Claude, Codex or Gemini. Each runs in its own git worktree, asks you questions inline and opens a pull request you can merge from the board.
- **Keep files where they live.** Two-way mirror with a Google Drive, OneDrive or SharePoint folder, through the desktop apps you already have.
- **Work as a team.** Invite people with one-time links. Share from your laptop over Wi-Fi, Tailscale or a public link, or deploy to your own server with HTTPS.

No new subscriptions. Strata detects the CLIs you are already signed in to and uses your existing plans.

## Quickstart

You need [Node 22+](https://nodejs.org) and git.

```bash
git clone https://github.com/vapourdeus/strata.git
cd strata
npm install
npm run dev
```

Open **http://localhost:5173**. Strata starts empty, with no premade projects. Setup then helps you connect your AI accounts and create your first project.

> **Windows:** if PowerShell says "running scripts is disabled on this system", type `npm.cmd` instead of `npm` (for example `npm.cmd install` and `npm.cmd run dev`). It is the same command without the blocked script wrapper.

> **No AI account yet?** Run `STRATA_RUNNERS=local npm run dev` (PowerShell: `$env:STRATA_RUNNERS="local"; npm run dev`). Strata uses a built-in local runner and makes no external calls, which is handy for a first look.

### Run with Docker

```bash
cp .env.example .env   # optional
docker compose up --build
```

Open **http://localhost:8787**. One container serves the API, live sync and the web app, with sign-in on (Team mode). The container log prints a claim link for creating the owner account. Data lives in the `strata-data` volume.

CLIs on your host are not visible inside the container, so with Docker add API keys to `.env` (see [Configuration](#configuration)).

### Install it as an app

Strata is a progressive web app. In Chrome or Edge, click the install icon in the address bar; on iPhone or iPad, use Share, Add to Home Screen. It then opens in its own window. Installing needs the production server (`npm run build` then `npm start`, or Docker) and either `localhost` or HTTPS.

## How to use it

A first session takes about ten minutes. The app shows the same four steps as a quick guide along the top.

### 1. Connect your AI accounts

<img src="docs/screenshots/setup.png" alt="Setup dialog detecting signed-in Claude and Codex CLIs" width="720" />

On first launch Strata looks for the `claude`, `codex`, `gemini` and `gh` CLIs on your machine. Click **Use CLI session** for each one you are signed in to. No CLI? Paste an API key instead, or skip and use the local runner.

In Team and Public mode, everyone connects their own AI accounts, so their work runs on their own plans (in Just me mode, every account is yours):

- **ChatGPT / Codex:** click **Sign in with ChatGPT**. Strata shows a link and a one-time code; sign in in your own browser (it uses `codex login --device-auth` on the server, in a folder of your own).
- **Claude:** run `claude setup-token` on your own computer and paste the token under **Use your Claude subscription**.
- **Any provider:** paste an API key.

Your own accounts are used first, then accounts the owner shares with everyone (including the server's own CLI sign-in). Nobody can see or use a teammate's personal account. When an account reports a usage or rate limit, Strata pauses it for an hour and carries on with the next one. The owner can also add further CLI sign-ins on the server, each in its own folder (`CLAUDE_CONFIG_DIR` or `CODEX_HOME`).

### 2. Shape the idea on Canvas

<img src="docs/screenshots/canvas.png" alt="Canvas with notes, a wireframe and room chat" width="720" />

- Click **Add note** to drop an idea, or type in the prompt bar at the bottom and pick **Note**, **Wireframe**, **Visual** or **File** to have a model draft it for you.
- Drag files (PDF, TXT, MD, CSV, HTML) straight onto the board.
- Open **Room chat** to talk with your team. Type `@ai` to pull a model into the conversation.
- Select a card to comment on it or delete it (the Delete key works too).
- Everyone who opens the same Strata server sees each other's cursors and edits live (see [Can my team use it together?](#faq)).

When the board feels right, click **Finalize design**. A frontier model asks you a few clarifying questions, writes a brief, then generates:

- product docs in **Context**
- an architecture map in **Blueprints**
- milestone tasks in **Tasks**

### 3. Review the architecture

<img src="docs/screenshots/blueprints.png" alt="Blueprints showing a Floorplan system map" width="720" />

**Blueprints** shows an interactive system map built with [Floorplan](https://github.com/haydenschmitty/floorplan). Double-click any box to zoom in, or ask a question in the bar at the bottom (or right-click a box). Answers come from the project agent, which has the full project context.

**Context** holds the written docs. Agents suggest edits as tracked changes you accept or reject, and you can export everything as Markdown.

<img src="docs/screenshots/context.png" alt="Context document with a tracked suggestion" width="720" />

### 4. Dispatch agents from the board

<img src="docs/screenshots/tasks.png" alt="Tasks Kanban board with agent progress on each card" width="720" />

**Tasks** opens on a Kanban board (Table and Roadmap views are one click away). Open a task and assign it to Claude, Codex or Gemini. The agent:

1. gets its own git worktree and branch, so agents never step on each other
2. works through the task and streams progress onto the card
3. opens a pull request, with CI status shown right on the card

When checks pass, merge from the card.

### 5. Chat and switch models

<img src="docs/screenshots/agents.png" alt="Agents thread where Codex asks an inline question" width="720" />

**Agents** is where each task's conversation lives. When an agent hits a decision it asks inline with clickable options, and your answer is written back into Context so every other agent sees it.

If a model is close to its usage limit, Strata warns you and offers **Continue with** another model. The thread, branch and context carry over.

### 6. Files and feedback

<img src="docs/screenshots/files.png" alt="Files explorer mirrored to Google Drive" width="720" />

- **Files** is a drag-and-drop explorer. Click **Link a cloud folder** and pick a folder from Google Drive for desktop or OneDrive on your computer (Strata finds them, no sign-in needed). It stays in sync both ways. Pasting a Drive or SharePoint link with your own OAuth app also works.
- **Feedback** collects reports from your users through a simple API (below). Strata groups them into themes and turns any report into a task in one click.

<img src="docs/screenshots/feedback.png" alt="Feedback inbox with reports and a create task button" width="720" />

### Already have a codebase?

Click **Import project** in the top bar and point it at a local folder or a GitHub repository. Strata scans it, builds a Blueprint of the existing system and lets you add features through a new Canvas.

## Share with your team

Strata starts in **Just me** mode: no sign-in, and it only opens on your computer. When you want company, open **Share and invite** in the sidebar.

1. Choose **Team** and create your owner account.
2. Pick how people reach you:
   - **Same Wi-Fi** for people in the room.
   - **Tailscale** for a private team network anywhere, with HTTPS.
   - **Public link** for a temporary https link through Cloudflare, with nothing to install for your teammates.
3. Click **Create invite link** and send it, or enter an address and click **Email invite** to have Strata send it. Links work once and expire after 7 days.

To send invites by email, set up **Email** in the same window (presets for Gmail, Outlook and Resend, or any SMTP server), or set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` and `SMTP_FROM` in `.env`. Strata checks the connection before saving, and **Send test** confirms delivery.

Everyone who joins has their own name, cursor and sign-in. Shared visitors always reach Strata's own server, never the development server, and every request is checked against their session. While you share from your laptop, the workspace is only reachable while it is on, and agents run on the AI accounts connected there.

## Deploy on your own server

For a team that wants Strata always on, run it on a server with your own domain. Caddy fetches the HTTPS certificate automatically:

```bash
cp deploy/.env.example deploy/.env      # set DOMAIN and your API keys
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
docker compose -f deploy/docker-compose.yml logs strata    # open the claim link
```

Or deploy in one click:

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/vapourdeus/strata)

The server prints a one-time claim link on first start, so only you can create the owner account. See [docs/deploy.md](docs/deploy.md) for updates, backups and other hosts.

## What's inside

| Module | What it does |
| --- | --- |
| **Canvas** | Live creative space with presence cursors, room chat, notes, and model-generated wireframes, visuals and files. **Finalize design** turns it into a plan. |
| **Agents** | Chat with Claude, Codex, Gemini and Fable. Streaming replies, task dispatch into isolated worktrees, inline questions, one-click model handoff. |
| **Context** | Product overview and feature docs with tracked suggestions, comments and Markdown export. |
| **Blueprints** | Interactive system maps by Floorplan, with the Ask bar wired to the project agent, plus Mermaid diagrams. |
| **Tasks** | Kanban board by default, plus Table and Roadmap. Milestone filters, agent dispatch, pull request status and direct merges. |
| **Files** | Real uploads, previews and two-way mirroring with Google Drive, OneDrive or SharePoint folders. |
| **Feedback** | Inbox with an authenticated ingest endpoint, themes and one-click task creation. |

## Configuration

Everything is optional. Copy `.env.example` to `.env` and fill in only what you need.

| Variable | What it is for |
| --- | --- |
| `STRATA_MODE` | `local` (Just me), `team` or `public`. Leave unset to choose in the app. Set it on servers. |
| `STRATA_SHARE_PORT` | Port for Same Wi-Fi sharing, default `8790` |
| `STRATA_RUNNERS` | `auto` (CLI, then API key, then local) or `local` for no external calls |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` | Used when the matching CLI is not signed in |
| `GITHUB_TOKEN` or `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | Pull requests, CI checks, merges, private repo import. A signed-in `gh` CLI also works. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google Drive by link, on servers. Not needed with Google Drive for desktop. |
| `MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET` / `MICROSOFT_TENANT_ID` | SharePoint / OneDrive by link, on servers. Not needed with the OneDrive app. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Sending invite emails. Can also be set in the app. |
| `COMPOSIO_API_KEY` | Optional Composio bridge for other SaaS tools |
| `STRATA_PUBLIC_URL` | The URL people open Strata at. Used for OAuth callbacks. |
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
Only when you ask a model to do something. Prompts go to whichever provider runs that agent (through your own CLI or API key). The database, files and worktrees stay in `./data`. With `STRATA_RUNNERS=local`, nothing leaves at all.

**Do I need to pay for anything?**
No. Strata is free and open source. It uses AI subscriptions or API keys you already have.

**Can my team use it together?**
Yes. Open **Share and invite**, switch to Team and send invite links (see [Share with your team](#share-with-your-team)), or [deploy it on a server](#deploy-on-your-own-server). Everyone sees the same Canvas, cursors and board in real time.

**I forgot my password.**
Ask the owner to remove you in **Share and invite** and send a new invite. Owners can reset any password on the machine that runs Strata with `npm run reset-password -- you@example.com` (on Docker: `docker compose exec strata npx tsx server/access/reset-password-cli.ts you@example.com`).

**Why Google Drive for desktop instead of signing in with Google?**
Signing in with Google needs an OAuth app registered by whoever runs the server. The desktop apps already sync a folder on your computer, so Strata mirrors through that folder with no setup. On a server without the desktop apps, register an OAuth app and use the Drive link option.

**Something looks broken. How do I start fresh?**
`npm run seed -- --reset` wipes the database and starts fresh.

## Architecture

```
src/       React 19 + Tailwind 4 web app
server/    Hono API on Node, WebSockets for live sync, Drizzle ORM on SQLite / libSQL
  runners/       Claude, Codex and Gemini bridges (CLI first, API fallback) and git worktrees
  canvas/        artifact generation and the finalize flow
  floorplan/     Blueprint compile and repository scans
  access/        modes, accounts, invites, sessions and sharing routes
  integrations/  Drive, OneDrive, SharePoint, GitHub, MCP and Composio
vendor/floorplan   Floorplan by Hayden Smith, used as-is
launch-video/      the launch film, built with HyperFrames
```

In development Vite serves the app on 5173 and proxies `/api`, `/ws` and `/floorplans` to the API on 8787. In production one Node process serves everything on 8787.

## Contributing

Issues and pull requests are welcome.

```bash
npm run typecheck
npm test            # vitest, runs fully offline
npm run build
```

Please keep the interface rules in [CLAUDE.md](./CLAUDE.md): one graphite palette, sentence case, no gradients and no emoji.

## Credits

- Architecture maps by [Floorplan](https://github.com/haydenschmitty/floorplan), Hayden Smith (MIT).
- Interface direction follows [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky (CC BY 4.0).
- Icons by [Lucide](https://lucide.dev) (ISC).

## License

[MIT](./LICENSE)

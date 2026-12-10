# Strata context

Living summary of what Strata is and where it stands. Update this file with every change or new feature (see the rule in `CLAUDE.md`).

Last updated: 2026-12-10, branch `fix/model-menu`.

## What Strata is

Strata is an open-source (MIT), self-hosted workspace where a team designs software together with AI on a live canvas, turns that design into docs, an architecture map and tasks, and then has coding agents (Claude, Codex, Gemini, Fable) build it. It runs on the AI accounts people already have (signed-in CLIs or API keys), so there is no new subscription.

The flow in one line: sketch on **Canvas**, click **Finalize design**, get **Context** docs, a **Blueprints** map and **Tasks**, dispatch tasks to **Agents** that work in their own git worktrees and open pull requests.

## The seven modules

Names are fixed by `CLAUDE.md`. Details for each are in `FEATURES.md`.

| Module | Job |
| --- | --- |
| Canvas | Live multiplayer board: notes, AI-made wireframes, visuals and files, room chat, finalize flow |
| Agents | Chat threads with the models, task dispatch, inline questions, model handoff, surfaces panel (browser, terminal, files, diff, pull request, git push and pull) |
| Context | Product and feature docs with tracked suggestions, comments, Markdown export |
| Blueprints | Floorplan architecture map with an Ask bar wired to the agent, plus Mermaid and documents |
| Tasks | Kanban board (default), Table and Roadmap; dispatch, PR status, merge |
| Files | Drag-and-drop explorer with two-way mirror to Google Drive, OneDrive or SharePoint |
| Feedback | Inbox fed by an HTTP API, themes, one-click task creation |

Around them: onboarding and AI account setup, Connectors (Composio and MCP), Share and invite (access modes), import of an existing project, guided tours, command palette.

## Tech stack

- **Frontend:** React 19, Tailwind 4, Vite 6, Lucide icons. `src/`. Single app shell in `src/App.tsx`; one view per module in `src/components/modules/`. Live state through `src/lib/useWorkspace.ts` (snapshot load, WebSocket changes, debounced per-item persistence).
- **Backend:** Hono on Node (`server/index.ts`, `server/app.ts`), WebSockets (`ws`) for live sync and presence, Drizzle ORM on SQLite/libSQL at `./data/strata.db`, zod for validation, nodemailer for invites.
- **Runners:** `server/runners/orchestrator.ts` runs each model through its CLI first (`claude`, `codex`, `gemini`), then API key, then a local offline fallback. Several accounts per provider with failover on usage limits. `server/runners/worktrees.ts` gives every dispatched task its own git worktree and branch.
- **Floorplan:** `vendor/floorplan` (MIT, Hayden Smith) compiled by `server/floorplan/compiler.ts`.
- **Tests:** Vitest, fully offline, `tests/m1` to `tests/m10` plus fixtures in `tests/fixtures/sample.ts`.
- **Deploy:** `Dockerfile`, `docker-compose.yml` (Team mode), `deploy/` (Docker + Caddy auto HTTPS), `render.yaml`. PWA manifest and service worker.
- **Launch film:** `launch-video/` built with HyperFrames, rendered to `launch-video/out/strata-launch-1080p.mp4`.

## Data model

SQLite tables (`server/db/schema.ts`): `projects`, `members`, `canvas_boards`, `canvas_edges`, `canvas_comments`, `canvas_room_messages`, `drive_files`, `connectors`, `agent_threads`, `context_docs`, `blueprints`, `doc_suggestions`, `doc_comments`, `tasks`, `feedback_items`, `feedback_themes`, `api_keys`, `provider_credentials`, `ai_accounts`, `settings`, `users`, `sessions`, `invites`. Canvas nodes are stored through the generic collections API. Files, worktrees, clones and Floorplan builds live under `STRATA_DATA_DIR` (default `./data`).

## Access and sharing

- Three modes: **Just me** (no sign-in, localhost only), **Team** and **Public**. Set in the app or with `STRATA_MODE`.
- Owner claims the account from the host machine or with a one-time code in the server log. Email and password accounts (scrypt), HttpOnly session cookies, invite links that work once and expire after 7 days, optional email invites over SMTP.
- Sharing from a laptop: Same Wi-Fi forwarder, Tailscale serve, or a Cloudflare quick tunnel, always to Strata's own server, never the Vite dev server.
- Each person connects their own AI accounts in Team and Public mode; their own accounts run first, then owner-shared ones, then the server's CLI login. `server/access/acting.ts` tracks who a request acts for.

## How to run

```bash
npm install
npm run dev            # web on 5173, API on 8787
STRATA_RUNNERS=local npm run dev   # no external AI calls
npm run typecheck && npm test && npm run build
npm run seed -- --reset            # wipe the database
```

All configuration is optional; see `.env.example` and the README configuration table.

## Project rules (from CLAUDE.md)

- Minimal graphite UI, dark by default with a light toggle. Purple `#7c66dc` only on the logo mark and small selection indicators.
- No gradients, glows, emoji, rainbow pills, uppercase tracked headers, em dashes, exclamation marks or meta commentary. Sentence case, 4px grid, `tabular-nums` on figures.
- `Board` stays the default Tasks view. Floorplan stays integrated in Blueprints with its Ask bar and `#tour=0&ask=host` wired to agent chat.
- Planning docs: `SPEC.md` (architecture), `TASKS.md` (phased build order), `LAUNCH_VIDEO.md` (Phase 2 film).

## Repositories and branches

- **Upstream:** `origin` = `github.com/vapourdeus/strata`, `main`.
- **Fork:** `fork` = `github.com/reivering/strata`. Work happens on feature branches (`feat/*`, `fix/*`) pushed to the fork.
- On 2026-12-09 this branch was moved onto `fork/fix/model-menu` (`8b54216`), which already contains upstream `main` and every earlier commit of this branch. The old local history is kept on branch `backup/model-menu-local`.

## Current state

- Phase 0, Phase 1 (milestones 1 to 6) and Phase 2 (launch film) are done.
- Up to date with upstream `main`. Typecheck clean, 149 of 149 tests pass.
- 2026-12-10 major feature & platform pass: fixed preview reverse proxy (Vite `--base` injection, Referer/cookie sub-resource forwarding, HMR WebSocket proxy), upgraded Surfaces Terminal to a real PTY + xterm.js shell with resize and Ctrl+C, added task dependencies (`blockedBy`) with cycle checks, auto-run concurrency queue, scheduled recurring agents, second-model AI PR review, per-run timeline surface, token/cost usage tracking, email/Slack inbox digests, audit log, viewer/guest roles + per-project access filtering, two-way GitHub issues sync, Canvas marquee/alignment guides/frames/templates/bulk actions, Context version history + LCS line diff + backlinks, Blueprints drift detection, `React.lazy` bundle splitting (main chunk 252 KB), Playwright browser E2E tests, tar.gz workspace backup/restore + encryption-key warning banner, incremental child message rows, and typed Zod collection write schemas. 199 of 199 Vitest tests + Playwright E2E pass.
- Desktop app (`desktop/`, Tauri) built: a connect screen for a self-hosted server URL, then the server's own sign-in, like Jellyfin. It is a thin shell; the server stays TypeScript. Built and launched on Linux only; Windows and macOS builds are untested.
- Open sign-up added as an owner switch (off by default); invites still work as before. 150 of 150 tests pass.
- 2026-12-10: checked against upstream `main` (nothing behind) and the open part PRs #11, #13, #15, #16 and #17. PR #12 holds newer versions of all of them; the weight 500 headings from #11 had partly regressed and are restored. 203 of 203 tests pass.
- 2026-12-10: projects can be deleted (issue #19) on branch `fix/delete-project`, stacked on PR #12. 207 of 207 tests pass.
- Next: find and fix more bugs by using the app.
- `FEATURES.md` does not yet describe the features that came in from upstream (listed in `CHANGELOG.md`).

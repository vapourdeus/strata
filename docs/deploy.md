# Deploying Strata for a team

Strata runs in one of three modes. Pick one in **Share and invite** in the sidebar, or set `STRATA_MODE` on a server.

| Mode | Sign-in | Who can open it | Best for |
| --- | --- | --- | --- |
| **Just me** (`local`) | No | Only the computer Strata runs on | Trying it out, working solo |
| **Team** (`team`) | Yes | People you invite, over Wi-Fi, Tailscale or a public link | A small team sharing one laptop's workspace |
| **Public** (`public`) | Yes | People you invite, at your own domain over HTTPS | A team that wants it always on |

Every mode except Just me requires an account. People join with one-time invite links that expire after 7 days. Passwords are stored as scrypt hashes and sessions are HttpOnly cookies.

## Share from your computer (Team mode)

1. Open **Share and invite** in the sidebar and choose **Team**. Create your owner account when asked.
2. Pick how people reach you:
   - **Same Wi-Fi**: click Start. Strata opens a port (8790 by default, `STRATA_SHARE_PORT` to change it) for people on your network.
   - **Tailscale**: if Tailscale is installed and signed in, click Start. Teammates on your tailnet get an `https://<your-machine>.ts.net` address.
   - **Public link**: if `cloudflared` is installed, click Start for a temporary `https://<random>.trycloudflare.com` link. It changes every time.
3. Click **Create invite link** and send it. Your teammate picks a name and password and lands in the workspace.

Good to know:

- The workspace is only reachable while your computer is on and Strata is running.
- Agents run on this computer, using the AI accounts connected here.
- Shared visitors always reach Strata's own server with a built copy of the app, never the Vite dev server. The first share in development builds the app, which takes about 30 seconds.

## Deploy on your own server (Public mode)

You need a Linux server with Docker, and a domain whose DNS points at it.

```bash
git clone https://github.com/vapourdeus/strata.git
cd strata
cp deploy/.env.example deploy/.env      # set DOMAIN, and API keys if you have them
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
docker compose -f deploy/docker-compose.yml logs strata
```

The log prints a claim link like `https://strata.example.com/claim?code=...`. Open it to create the owner account. Only someone with that code can claim the server. Then open **Share and invite** and create invite links for your team.

What this sets up:

- **Strata** in Public mode, with its database and files in the `strata-data` volume.
- **Caddy** in front of it, which fetches and renews the HTTPS certificate for your domain automatically.

Agents on a server cannot use the Claude, Codex or Gemini CLIs signed in on your laptop. Give them accounts as described next.

## AI accounts on a server

- **API keys** work out of the box: add them in `deploy/.env` (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`) or in the app's AI accounts settings.
- **A Claude subscription token** (`claude setup-token`, run on your own computer) and **Sign in with ChatGPT** need the Claude and Codex CLIs inside the container. Set `AI_CLIS=true` in `deploy/.env` and rebuild:

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
```

Sign-ins and tokens are stored in the `strata-data` volume, so back it up and keep it private.

### Update

```bash
git pull
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
```

### Back up

Everything lives in the `strata-data` volume:

```bash
docker run --rm -v deploy_strata-data:/data -v "$PWD":/backup alpine tar czf /backup/strata-backup.tgz -C /data .
```

## One-click deploy on Render

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/vapourdeus/strata)

Render builds the Docker image, attaches a 1 GB disk for the database and files, and gives you an `https://<name>.onrender.com` address. The service needs a paid instance type, because free instances have no persistent disk. After the first deploy, open **Logs** in Render and follow the claim link.

## Other hosts

Any host that runs a Docker image with a persistent volume works (Fly.io, Railway, a VPS). Set these environment variables:

| Variable | Value |
| --- | --- |
| `STRATA_MODE` | `public` |
| `STRATA_PUBLIC_URL` | The https address people open |
| `HOST` | `0.0.0.0` |
| `PORT` | `8787` (or the port your host expects) |

Mount a volume at `/app/data`, then follow the claim link from the logs.

## Quick Docker on one machine

`docker compose up --build` in the repository root runs Strata in Team mode on `http://localhost:8787`, without HTTPS. It is handy on a home server or for a quick try. Use the deploy setup above for anything on the internet.

```bash
cp .env.example .env          # optional: API keys, SMTP_*, AI_CLIS=true
docker compose up -d --build
docker compose logs strata    # open the claim link it prints
```

From other machines on your network, set `STRATA_PUBLIC_URL=http://<this-machine>:8787` in `.env` first. Without HTTPS the app cannot be installed on phones, so prefer the Caddy setup or Tailscale beyond a home network.

## Troubleshooting

- **No claim link in the logs**: an owner already exists. Run `docker compose exec strata npm run reset-password -- <email>` to reset the owner's password.
- **A Claude token or ChatGPT sign-in says the CLI is not installed**: rebuild with `AI_CLIS=true`.
- **Invite emails do not arrive**: use the test send in the mail settings. Gmail and Outlook need an app password and may block new senders at first.
- **Sign-in or links go to the wrong address**: `STRATA_PUBLIC_URL` must be exactly the address people open, including `https://`.

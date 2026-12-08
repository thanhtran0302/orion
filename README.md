# Orion

**Orion is a personal AI assistant that runs on your own server.** You hand it a chore from your Mac, iPhone or iPad — answer the mails, book the train, file the paperwork — and its agents get on with it, ask for your go-ahead when it matters, and tell you when it's done.

The engine is [Hermes Agent](https://github.com/NousResearch/hermes-agent) (Nous Research, MIT). Orion is its client: conversations, agents, groups of agents, connected apps. Orion is an independent project, with no link to Nous Research.

> **Status: beta.** Mac app 0.2.68 (signed and notarized, <https://orionspace.app>), iPhone and iPad through TestFlight, Orion Sync 0.50.0. Expect rough edges, and read [what depends on OrionSpace](#what-depends-on-orionspace) before you self-host.

[Install with an AI agent](#install-with-an-ai-agent) · [What is in this repository](#what-is-in-this-repository) · [How it works](#how-it-works) · [Requirements](#requirements) · [Getting started](#getting-started) · [Configuration](#configuration) · [Security](#security) · [Contributing](#contributing) · [License](#license)

> **Documentation in English: <https://dev.orionspace.app>** (self-hosting, architecture, features, security; sources in [`docs/`](docs/)). Each app's README is in French. A few links inside those READMEs point to the team's internal documents, which are not published here.

## Install with an AI agent

The fastest way to self-host: let a coding agent with a terminal (Claude Code, Codex, Cursor, Gemini CLI…) set up your server. Copy the prompt below into it, on the computer you use to reach your server over SSH. It installs Hermes Agent if needed, turns on its API server, installs Orion Sync with PostgreSQL, publishes it over HTTPS, and checks everything. You end up with two things to type into Orion: **your server's address** and **your Hermes API key**.

You need a Linux server (Ubuntu 24.04 or Debian, 4 GB of RAM) you can reach over SSH with a `sudo` user, and a model provider key for Hermes (OpenRouter, Anthropic, OpenAI…). A domain name pointing to the server is best; without one, the agent uses `<ip>.sslip.io`. Read what the agent proposes before you approve its commands: it works as root on your server.

<details>
<summary><b>The prompt</b> (click to expand, then copy)</summary>

```text
Set up Orion (https://github.com/thanhtran0302/orion) on my Linux server, so that I can sign in from the Orion apps with
just my server's address and my Hermes API key. The full manual guide is https://dev.orionspace.app/self-hosting: follow it,
and read it if something below is unclear.

Rules:
- Work over SSH. Make every step idempotent: check what is already there, reuse or update it, never reinstall blindly.
- Never print, log or echo a secret (API_SERVER_KEY, model keys, database password, private keys). Generate secrets on the
  server and move them from file to file on the server; never paste them into this chat or into commands I can see.
- Ask me before anything that could break something already running on the server: changing an existing nginx/Caddy site,
  the firewall, an existing PostgreSQL, anything listening on ports 80/443, 5432, 8642, 8650 or 9119.
- Things that need me (the model provider key, interactive prompts): tell me the exact command to run in my own terminal,
  then wait for me.
- At each step, say in one line what you did and what you checked.

1. SSH. Check ~/.ssh/config and my known hosts for the server. If you can't tell which host, ask me for the address, the
   SSH user and port. Confirm you can run `sudo -n true` (or ask me to make sudo work). Report the OS, RAM, free disk, and
   what already runs on ports 80, 443, 5432, 8642, 8650, 9119 (nginx, Caddy, Apache, Docker, Hermes, Orion Sync).

2. Domain. Ask me for the domain name that points to the server (an A record to its public IP), and check that it resolves
   to the server. If I have none, use <public-ip>.sslip.io. Call it DOMAIN below.

3. Hermes Agent, as the sudo user (NOT root):
   - If `hermes` is missing: `curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash`.
   - If Hermes has no model configured yet, ask me to run `hermes setup` myself (it is interactive and needs my model key).
     Messaging platforms are not needed.
   - In ~/.hermes/.env: API_SERVER_ENABLED=true, and API_SERVER_KEY set to `openssl rand -hex 32` if it is missing or
     empty (keep an existing one).
   - Run the gateway as a service: `hermes gateway install`, `sudo loginctl enable-linger $USER`, `hermes gateway restart`.
   - Check: `curl -s http://127.0.0.1:8642/v1/health` answers. The API must listen on 127.0.0.1 only.

4. PostgreSQL and Node.js 24: install postgresql, git, rsync, and Node.js 24 (NodeSource) if missing. Create the role
   `orion` with a random password and the database `orion` (reuse them if they exist). PostgreSQL stays on 127.0.0.1.

5. Orion Sync, the service the apps talk to:
   - System user `orion-sync` (home /opt/orion-sync, no shell).
   - Code: `git clone --depth 1 https://github.com/thanhtran0302/orion.git /tmp/orion` (or `git -C /tmp/orion pull`),
     `sudo rsync -a --delete --exclude node_modules /tmp/orion/apps/sync/ /opt/orion-sync/`,
     then `cd /opt/orion-sync && sudo npm install --omit=dev`, owned by root.
   - /etc/orion-sync.env, owned root:orion-sync, mode 640, with: DATABASE_URL=postgres://orion:<password>@127.0.0.1:5432/orion,
     HERMES_URL=http://127.0.0.1:8642, PORT=8650, HERMES_API_KEY=<the value of API_SERVER_KEY, copied on the server from
     ~/.hermes/.env>, ACCEPT_HERMES_KEY=false. Keep any other line already there.
   - `sudo cp /opt/orion-sync/deploy/orion-sync.service /etc/systemd/system/`, daemon-reload, enable --now orion-sync.
   - Check: `curl -s http://127.0.0.1:8650/orion/v1/health` shows "service":"orion-sync" and "key-signin" in features.
     If not, read `journalctl -u orion-sync -n 50`.

6. HTTPS for DOMAIN, proxying to Orion Sync on 127.0.0.1:8650. Never expose Hermes (8642), hermes serve (9119) or PostgreSQL.
   - If nginx already serves sites: add a new site for DOMAIN only, based on apps/sync/deploy/nginx-orion.conf in the repo
     (`location /mcp/ { return 404; }`, proxy_buffering off, proxy_read_timeout 1h, client_max_body_size 12m, and 40m for
     /orion/v1/documents), with a Let's Encrypt certificate (certbot --nginx). If another site already uses DOMAIN, show
     it to me and ask before changing it. Then `sudo nginx -t && sudo systemctl reload nginx`.
   - Otherwise install Caddy, with a site for DOMAIN: request_body max_size 40MB, `handle /mcp/* { respond 404 }`, and
     `reverse_proxy 127.0.0.1:8650 { flush_interval -1 }`.
   - Make sure ports 80 and 443 are open (ufw, and tell me if my hosting provider has its own firewall).
   - If DOMAIN is behind Cloudflare's proxy (orange cloud), tell me to set SSL to "Full (strict)".

7. Check from outside the server (from this computer):
   - `curl -s https://DOMAIN/orion/v1/health` answers with "key-signin" in features.
   - `curl -s -o /dev/null -w "%{http_code}" https://DOMAIN/v1/toolsets` answers 401.
   - `curl -s -X POST -H "Content-Type: application/json" -d '{"key":"wrong","device":"00000000-0000-4000-8000-000000000000","name":"check","platform":"web"}' https://DOMAIN/orion/v1/auth/key`
     answers "wrong_server_key".

8. Finish with a short summary: what you installed or changed, and exactly what I type in Orion's sign-in page
   ("Your own server"):
   - Server address: https://DOMAIN
   - Hermes API key: tell me to read it myself on the server with `grep ^API_SERVER_KEY= ~/.hermes/.env` (don't show it).
   Then list the optional next steps from https://dev.orionspace.app/self-hosting#optional-features (documents, the Mac
   terminal, nightly backups, the sandbox with apps/sync/deploy/verrou.sh) and ask me which ones I want.
```

</details>

Then, in Orion, on the sign-in page: the server's address and the Hermes API key. That's it. The same steps by hand: [Self-hosting](https://dev.orionspace.app/self-hosting).

## What is in this repository

| Folder | What |
|---|---|
| [`apps/desktop`](apps/desktop/README.md) | **Orion Desktop**, the Mac app: Electron, electron-vite, React 19, Tailwind 4. Its main process and its interface also run on iOS. |
| [`apps/mobile`](apps/mobile/README.md) | **Orion for iPhone and iPad**: Capacitor around the desktop code, plus a native Swift plugin. |
| [`apps/sync`](apps/sync/README.md) | **Orion Sync**, the Node.js service that sits in front of Hermes on your server: device keys, sync between devices, groups of agents, documents, notifications. It comes with `bundle/install.sh`, the one-command installer. |
| [`docs`](docs/) | **The documentation site**, <https://dev.orionspace.app> (VitePress). |

Each app is an independent pnpm project, with its own `package.json` and `pnpm-lock.yaml`. There is no workspace at the root: run the commands from the app's folder.

**Not in this repository:** the account service at <https://compte.orionspace.app> (sign-in by e-mail code, the gateway to connected apps, billing), the orionspace.app website, and the team's internal documentation.

**This repository is a published mirror.** Development happens in a private repository. At each release, a CI job copies the three apps, the docs and this README here, without the private history: each commit here is one publication. See [Contributing](#contributing).

## How it works

```
┌──────── Mac ────────┐      ┌─── iPhone / iPad ───┐
│ Orion Desktop       │      │ Orion iOS           │
│ Electron + React    │      │ Capacitor: the same │
│                     │      │ code as on the Mac  │
└──────────┬──────────┘      └──────────┬──────────┘
           │  sign in: e-mail + code ──► compte.orionspace.app (not in this repository)
           │
           │  HTTPS + a device key of its own (ord_…), kept in the Keychain
           ▼                            ▼
┌──────────────────── Your server ────────────────────┐
│ nginx or Caddy: everything → Orion Sync (:8650)      │
│                                                      │
│ Orion Sync ──► PostgreSQL                            │
│   sync, groups, device keys, documents               │
│   └─ relays /v1/… and /p/<profile>/… with the        │
│      key of Hermes ──► Hermes Agent, API (:8642)     │
│                        runs, sessions, tools, profiles│
└──────────────────────────────────────────────────────┘
```

- **Hermes does the work.** Each message starts a run (`POST /v1/runs`) in the conversation's Hermes session, so Hermes keeps the context. The app follows its events over SSE, and goes through Hermes for Stop and for approvals. Orion adds no tools: the agent has those of your Hermes.
- **The Mac app holds the logic.** Electron's main process (`apps/desktop/src/main`) talks to Hermes, keeps the data and runs the agents. The interface (`src/renderer`) never sees the device key.
- **The iOS app reuses that code as is.** A Capacitor webview runs the Mac app's interface and main process. `apps/mobile/vite.config.ts` replaces Electron and Node with iOS equivalents (`src/shims`), and a Swift plugin (`OrionNative.swift`) does the rest: files, Keychain, requests, OAuth returns.
- **Orion Sync is the only way in.** nginx or Caddy send it everything. It checks each device's key, then relays to Hermes with the Hermes key, which it alone knows. It gives each device its own key, synchronises the devices and runs the groups, so that the Mac and the iPhone show exactly the same thing.

## Requirements

| For | You need |
|---|---|
| All three projects | Node.js 24 and [pnpm](https://pnpm.io) 10 |
| The Mac app | macOS: it uses the Keychain, `textutil` and the notifications of the Mac |
| The iOS app | Xcode. Install the dependencies of `apps/desktop` first: the interface comes from there |
| Your server | **Hermes Agent 0.22 or newer**, with its API server enabled; Ubuntu or Debian, PostgreSQL, nginx or Caddy in front of Hermes, `sudo` |

## Getting started

### Use the apps

- **Mac:** download Orion from <https://orionspace.app>. The installed app updates itself.
- **iPhone and iPad:** distributed through TestFlight during the beta.

### Run the Mac app from source

```bash
cd apps/desktop
pnpm install
pnpm dev
```

Orion opens on the sign-in page. Two ways in:

- **Your own server, no account:** built from this repository, the apps open on **Your own server** (« Ton propre serveur »; in OrionSpace's own builds, click **Use your own server** first). Give the address of Orion Sync on your server and your Hermes API key (`API_SERVER_KEY`). The key is used once: the server gives this device its own key, and the app never keeps the Hermes key.
- **An OrionSpace account:** your e-mail, then the code you receive. It finds your server by itself.

Either way, the device key is stored encrypted in the Keychain.

`pnpm dev` uses the same data folder as an installed Orion: don't run both at the same time. To point the app at another account service, set `ORION_ACCOUNT_URL` in `apps/desktop/.env` (the default is <https://compte.orionspace.app>). Never commit a `.env`.

### Your server: Hermes and Orion Sync

Orion talks to your server, where Orion Sync sits in front of Hermes. Start with Hermes and its API server. In `~/.hermes/.env` on that machine:

```bash
API_SERVER_ENABLED=true
API_SERVER_KEY=<a long random key>      # openssl rand -hex 32
```

Then restart the gateway (`hermes gateway restart`). The API listens on `127.0.0.1:8642`, and only Orion Sync calls it.

Then Orion Sync, in front of Hermes. Without an account, give it the same key as `HERMES_API_KEY` (in its environment) and expose it over HTTPS: the apps sign in with **Use your own server**, the address and that key. The manual installation (systemd, nginx) is in [`apps/sync/README.md`](apps/sync/README.md#installer-sur-le-serveur) (in French). To check, from your Mac:

```bash
curl https://<your-server>/orion/v1/health
```

`features` must contain `devices` and `key-signin`.

With an OrionSpace account, install Orion Sync in one command instead, as root, on Ubuntu or Debian. It sets up PostgreSQL and HTTPS, and links the server to your account:

```bash
curl -fsSL https://raw.githubusercontent.com/thanhtran0302/orion-releases/main/install-sync.sh | sudo bash
```

It asks for an **installation code** (`ori_…`), and, for notifications on iPhone and iPad, a **relay key** (`orr_…`). Both come from OrionSpace: see [what depends on OrionSpace](#what-depends-on-orionspace). To check, from your Mac:

```bash
curl https://<your-server>/orion/v1/health
```

With an account, `features` must contain `devices` and `accounts`. The step-by-step guides, and the manual installation (systemd, nginx), are in [`apps/sync/README.md`](apps/sync/README.md#installer-sur-le-serveur) (in French).

### Run the iOS app from source

```bash
cd apps/desktop && pnpm install      # the interface comes from here
cd ../mobile && pnpm install
pnpm sync                            # builds the interface into the Xcode project
pnpm open                            # opens Xcode
```

Then ▶︎ on a simulator or your iPhone.

## What depends on OrionSpace

The code is open, but today the apps do not run fully on their own:

- **Signing in with an account** goes through <https://compte.orionspace.app>: your e-mail, then a 6-digit code. Not needed with your own server: **Use your own server** takes its address and your Hermes API key. The service knows which server is yours, and each device gets its own key. It keeps no server key and sees no conversation.
- **Linking a server to an account** takes an installation code (`ori_…`), issued by OrionSpace. Today only OrionSpace can issue one.
- **Notifications on iPhone and iPad** are sent by Apple Push with OrionSpace's key, through a relay on OrionSpace's server (one relay key per server).
- **Connected apps** (Gmail, Slack, Notion, Linear, GitHub…) go through the gateway of the account service. Their tools are added to your Hermes; nothing is set up on your server for each app.

So a self-hosted server works without an account: Hermes, Orion Sync, and **Use your own server** in the apps. What it doesn't get: connected apps, and notifications on iPhone and iPad (unless you set your own Apple key, `APNS_KEY_FILE`). The one-command installer still needs an installation code from OrionSpace.

## Configuration

Orion Sync reads its settings from the environment (`/etc/orion-sync.env` on a manual install, `/opt/orion/sync.env` with the installer). The ones you are most likely to touch:

| Variable | Default | Role |
|---|---|---|
| `DATABASE_URL` | — | PostgreSQL connection |
| `HERMES_URL` | `http://127.0.0.1:8642` | The Hermes API the service relays to |
| `HERMES_API_KEY` | — | The Hermes key, used to relay: the devices only have their own |
| `ACCEPT_HERMES_KEY` | `true` | Whether the Hermes key is still accepted on every request (the apps before 0.2.10). The installer sets `false` |
| `KEY_SIGNIN` | `true` | Whether the apps can sign in with the server's address and the Hermes key (**Use your own server**), exchanged once for a device key. Independent of `ACCEPT_HERMES_KEY` |
| `ACCOUNT_ISSUER`, `ACCOUNT_SERVER_ID`, `ACCOUNT_OWNER` | — | This server's account at compte.orionspace.app: a device registers there with an attestation |
| `HOST`, `PORT` | `127.0.0.1`, `8650` | Listen address and port: the proxy exposes the service, and it alone |
| `APNS_KEY_FILE`, `APNS_KEY_ID`, `APNS_TEAM_ID` | — | To send the notifications yourself with your own Apple key. Without them, the notifications go through the relay (`PUSH_RELAY_URL`, `PUSH_RELAY_KEY`) |

The complete list, the device keys, the groups, the documents, the backups: [`apps/sync/README.md`](apps/sync/README.md).

## Security

- **No middleman for your data.** The apps talk to your server. compte.orionspace.app is used to sign in, and as the gateway to connected apps: it sees neither a conversation nor the key of Hermes.
- **One key per device** (`ord_…`), encrypted in the Keychain of the Mac or of the iPhone; the server keeps only its fingerprint. A lost device is disconnected from another one (Settings, "Devices").
- **Orion Sync sits in front of Hermes.** It checks the key of each device, then relays to Hermes with the key of Hermes, which stays on the server. No key goes through the interface or through the sync.
- **Approvals.** Before a sensitive action, the agent asks. Keep that habit: the agents read your mail and your files, and a malicious message or page can try to talk them into something. What they may do without asking is set per agent (trust levels), and every action is logged on your server.

To report a vulnerability, please read [SECURITY.md](SECURITY.md).

## Contributing

Bug reports and pull requests are welcome. This repository is a mirror, and the documentation and the interface are in French: read [CONTRIBUTING.md](CONTRIBUTING.md) before you start. By participating you agree to the [code of conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE). Hermes Agent is a project of Nous Research, under MIT as well.

The name Orion, the OrionSpace brand, the bundle identifiers (`io.github.thanhtran0302.orion`), the Apple signing team and the update feed belong to OrionSpace. A fork that ships its own builds uses its own.

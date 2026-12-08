# Orion

**Orion is a personal AI assistant that runs on your own server.** You hand it a chore from your Mac, iPhone or iPad — answer the mails, book the train, file the paperwork — and its agents get on with it, ask for your go-ahead when it matters, and tell you when it's done.

The engine is [Hermes Agent](https://github.com/NousResearch/hermes-agent) (Nous Research, MIT). Orion is its client: conversations, agents, groups of agents, connected apps. Orion is an independent project, with no link to Nous Research.

> **Status: beta.** Mac app 0.2.68 (signed and notarized, <https://orionspace.app>), iPhone and iPad through TestFlight, Orion Sync 0.50.0. Expect rough edges, and read [what depends on OrionSpace](#what-depends-on-orionspace) before you self-host.

[What is in this repository](#what-is-in-this-repository) · [How it works](#how-it-works) · [Requirements](#requirements) · [Getting started](#getting-started) · [Configuration](#configuration) · [Security](#security) · [Contributing](#contributing) · [License](#license)

> **Documentation in English: <https://dev.orionspace.app>** (self-hosting, architecture, features, security; sources in [`docs/`](docs/)). Each app's README is in French. A few links inside those READMEs point to the team's internal documents, which are not published here.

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

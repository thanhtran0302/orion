# Architecture

Orion has three parts: the **apps** (Mac, iPhone and iPad, and Orion Web in a browser), **Orion Sync**, a small Node.js service, and **Hermes Agent**, the agent engine by Nous Research. Orion Sync and Hermes run on your server. The apps only ever talk to Orion Sync.

- **One public address.** A reverse proxy (Caddy, nginx or Cloudflare Tunnel) publishes Orion Sync over HTTPS. Everything else listens on `127.0.0.1`.
- **Hermes is never exposed.** Orion Sync relays the apps' requests to Hermes with the Hermes key, which never leaves the server. Each device has its own key instead.
- **Data lives on your devices and your server.** Each app keeps a full local copy and syncs through Orion Sync, which stores everything in PostgreSQL.

## Your server

```mermaid
flowchart TB
    Apps["Orion apps<br/>Mac · iPhone · iPad · Web"]
    subgraph Server["Your server"]
        Proxy["Reverse proxy, :443<br/>Caddy, nginx or Tunnel"]
        Sync["Orion Sync<br/>127.0.0.1:8650"]
        Hermes["Hermes Agent API<br/>127.0.0.1:8642"]
        Serve["hermes serve (optional)<br/>127.0.0.1:9119"]
        DB[("PostgreSQL")]
    end
    Model["Model provider<br/>OpenRouter, Anthropic…"]

    Apps == "HTTPS · device key ord_…" ==> Proxy
    Proxy --> Sync
    Sync -- "Hermes key" --> Hermes
    Sync --> Serve
    Sync --- DB
    Hermes -. "MCP tools" .-> Sync
    Hermes --> Model
```

- **The reverse proxy** sends everything to Orion Sync and closes `/mcp/` (the MCP endpoints are for Hermes, on the machine only).
- **Orion Sync** checks each request's device key, serves its own API under `/orion/v1/…`, and relays the rest (`/v1/runs`, the event streams…) to Hermes through an allow-list. It also leads group conversations, follows background tasks while the apps are closed, keeps documents, and sends notifications.
- **Hermes** runs the agents: the model, the tools, the memory, scheduled tasks. Orion talks to it through its API server (`API_SERVER_ENABLED=true`).
- **`hermes serve`** (optional) is Hermes's dashboard. Orion Sync uses it for the agents' memory, files, scheduled tasks and the live screen of the agents' browser.

## Who talks to whom

| From | To | Over | With |
|---|---|---|---|
| Apps | Orion Sync | HTTPS: `/orion/v1/…`, and `/v1/…` relayed to Hermes, event streams included | the device key `ord_…`, kept in the Keychain (encrypted in IndexedDB on the web) |
| Apps, first sign-in on your own server | Orion Sync | `POST /orion/v1/auth/key` | the Hermes API key, once, exchanged for a device key |
| Mac app | `hermes serve` | WebSocket `/orion/screen/rfb`, sent there directly by the proxy | a single-use ticket from Orion Sync, valid 30 s |
| Orion Sync | Hermes | `127.0.0.1:8642` | the Hermes key (`HERMES_API_KEY`), or a dedicated profile's key |
| Hermes | Orion Sync | MCP on `127.0.0.1:8650/mcp/…` | `ORION_MCP_TOKEN` |
| Orion Sync | `hermes serve` | `127.0.0.1:9119` | `HERMES_SERVE_TOKEN` |
| Orion Sync | Apple Push | HTTP/2 | your own `.p8` key, if you set one |
| Hermes | model provider | HTTPS | the keys in `~/.hermes/.env` |

## What Orion Sync announces

`GET /orion/v1/health` answers without a key, with the service's version and its `features`. The apps rely on that list: a feature the server does not announce is hidden or falls back to an older behaviour.

```bash
curl https://orion.example.com/orion/v1/health
```

```json
{ "status": "ok", "service": "orion-sync", "version": "…", "features": ["groups", "devices", "key-signin", "documents", "…"] }
```

The features most self-hosted servers have: `devices` and `key-signin` (device keys, and signing in with the Hermes key), `groups`, `retry`, `watch`, `delegations`, `missions`, `views`, `lessons`, `library`, `crons`, `routines`, `memory`. Others need a setting: `documents` (`DOCUMENTS_DIR`), `mac` (`ORION_MCP_TOKEN`), `files` and `screen` (`hermes serve`), `push` (an Apple key). The full list, and what each one turns on in the apps, is in [Features](features.md#what-depends-on-the-server).

## What is on the disk

| Where | What | Readable by |
|---|---|---|
| `~/.hermes/.env` | the Hermes key (`API_SERVER_KEY`), the model key, `ORION_MCP_TOKEN` | the Hermes user, root |
| `~/.hermes/config.yaml` | Hermes settings, including the MCP servers Orion declares | the Hermes user, root |
| `/etc/orion-sync.env` | `DATABASE_URL`, `HERMES_API_KEY`, `ORION_MCP_TOKEN`, optional settings | root and the `orion-sync` group (640) |
| `/opt/orion-sync` | the Orion Sync code | root |
| PostgreSQL | agents, conversations, agents' memories, device key hashes | the database user |
| `/srv/orion-documents` | your documents, if enabled (`DOCUMENTS_DIR`) | Orion Sync writes; the agent's group reads |
| `/var/backups/orion-sync` | a database dump per night, kept 14 days, if you install the backup timer | root |

## Who holds which key

| Key | Where | Who controls it |
|---|---|---|
| Hermes key (`API_SERVER_KEY`) | the server only: `~/.hermes/.env` and `/etc/orion-sync.env` | you. Typed once per device to sign in, never stored by the apps |
| Device keys `ord_…` | each device's Keychain; only their SHA-256 hash on the server | you: Settings, **Devices**, **Disconnect**, or `scripts/device-key.ts revoke` on the server |
| Model key | `~/.hermes/.env` | your account at the model provider. Set a spending limit there |
| `ORION_MCP_TOKEN` | `~/.hermes/.env` and `/etc/orion-sync.env` | shared by Hermes and Orion Sync, on the machine only |
| Apple Push key (`.p8`) | the server, if you set one | your Apple developer account |

## Optional OrionSpace services

Orion runs fully on your own server. A few features use services run by OrionSpace, and only work when the server is linked to an OrionSpace account:

- **Signing in with an e-mail and a code**, through `compte.orionspace.app`. Not needed on your own server: **Use your own server** takes its address and the Hermes key.
- **Connected apps** (Gmail, Google Calendar, Slack, Notion, Linear, GitHub…), through the account service's gateway to Composio. Without it, the Applications window does not appear.
- **The agents' own mail addresses**, the quick decisions model (Jev), web hooks for event-based routines, and the server report in the account space.
- **Notifications on iPhone and iPad** go through Apple Push. With your own Apple key (`APNS_KEY_FILE`), Orion Sync sends them itself. Otherwise they need OrionSpace's relay and a relay key.

Without these, everything else works the same: conversations, agents, groups, missions, routines, documents, memory, the views, the Mac terminal and browser.

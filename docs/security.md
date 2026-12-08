# Security

What protects your server, your keys and your data, and what is still open. To report a vulnerability, see [SECURITY.md](https://github.com/thanhtran0302/orion/blob/main/SECURITY.md): please don't open a public issue.

Orion relies on three layers, from strongest to weakest:

1. **What the server refuses, whatever is asked**: the agent's tools, Orion Sync's relay, the rules of the agents' browser and screen.
2. **What the agent is told**: rules Orion Sync adds at the start of every run, which an app cannot remove.
3. **What the apps show.**

An instruction alone is never enough: a prompt injection (an e-mail, a web page) can make an agent forget it. Everything that matters is closed by layer 1.

## Keys

- **The Hermes key never leaves the server in normal use.** Orion Sync keeps it in `/etc/orion-sync.env` to relay requests to Hermes. With **Use your own server**, you type it once per device; Orion Sync exchanges it for a device key, and the app does not store it.
- **Each device has its own key** (`ord_…`, 32 random bytes). The server only keeps its SHA-256 hash. Disconnecting a device (Settings, **Devices**) stops its key within a minute, immediately from the apps. Signing in again on the same device replaces its old key.
- **Every new device notifies the others**: "New device connected".
- **On the server, `ACCEPT_HERMES_KEY=false`** refuses the Hermes key on ordinary requests: only device keys pass. Signing in with it (`POST /orion/v1/auth/key`) stays possible, rate-limited to 10 attempts a minute (`AUTH_PER_MINUTE`); `KEY_SIGNIN=false` turns it off.
- **On the device**, keys are encrypted with the Keychain on Mac and iOS (Electron `safeStorage`), and with AES-256-GCM in Orion Web, its key kept in IndexedDB.

## The server

- **Only Orion Sync is published**, and only over HTTPS. Hermes (`8642`), `hermes serve` (`9119`), Orion Sync (`8650`) and PostgreSQL listen on `127.0.0.1`. Never publish the server in plain HTTP: device keys would travel in clear.
- **An allow-list in front of Hermes.** Orion Sync only relays the routes the apps use. Hermes's sessions of other channels, model switching, `/v1/chat/completions`, browser control and its detailed health are not reachable from outside. The body of `POST /v1/runs` is re-read: user messages only, the session, the instructions. The relayed path is the one Orion Sync checked (`..` resolved, no `%`). Without a key, no route can be guessed.
- **`/mcp/` is closed by the proxy**: the MCP endpoints are for Hermes, on the machine, with `ORION_MCP_TOKEN`.
- **Neutral errors.** A server error answers "Server error", with details in the log only; `/v1/health` answers `{"status":"ok"}` without Hermes's version; no `Server` header.
- **The Orion Sync service** runs as its own user, with systemd hardening (`NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`), and writes only to its documents and mail folders.

## The agent's tools: the sandbox

By default, Hermes's API server gives the agent `terminal`, `file` and `code_execution` on the machine: it could read `~/.hermes/.env` (the model keys), change `config.yaml` or restart the server. `apps/sync/deploy/verrou.sh` (the "lock") closes this:

```bash
sudo bash apps/sync/deploy/verrou.sh --hermes-home /home/<user>/.hermes
```

- **The terminal, files and code run in a sandbox**: a rootless Podman container without network, hardened by Hermes (capabilities dropped, no privilege escalation, limited processes), 1 CPU and 2 GB. It only sees your documents (read-only) and `/srv/orion-travail`, where the agent makes files (a PDF, a spreadsheet…) that the apps can download. Tested: `.env` and `/home` absent, no `127.0.0.1`, no Internet, no cloud metadata address.
- **Without Podman** (`--sans-bac-a-sable`), the terminal, file and code tools are turned off instead.
- **The browser stays usable**: the built-in browser tools drive Chrome without running code on the server.
- **Private addresses are refused** to the agent's browser and web tools (`security.allow_private_urls false`): no `127.0.0.1`, no cloud metadata.
- **Skills management is off**: the agent cannot write Hermes's files. It reads the skills you give it through a read-only tool; only you add or install them, from the app.
- **Documents** are read through `document_text`, which only reads a document by its id, not the disk.
- **On a server you also use through other channels** (Discord, Hermes's own terminal), `--serveur-perso` only removes these tools from Orion's runs, and `--bac-a-sable` adds the sandbox (shared by all channels).

## The agents' screen

When you take over the agents' browser on the live screen: Chrome enterprise policies block local files, internal pages, the machine itself, file dialogs and extensions; the Xfce desktop is locked (no terminal, no launchers, no panel changes). Developer tools stay available, because the policy that closes them also stops the agent from driving Chrome.

## What you decide

- **Trust levels, per agent**: ask before acting, read without asking, ask only before sending, or let it act. Orion Sync decides at each action, re-reading the level. Permissions are exact (one tool on one account, one command as written), never by pattern and never for sending; they can be removed from any device. A question from the agent, a payment with a vault card or a secret to store is never delegated.
- **The journal** of what your agents did stays on your server, one year: recipients and titles, never a message body, a full command or a secret.
- **The Mac terminal**: the Mac app judges each command. Reading passes; anything that changes something waits for your go-ahead, showing the command as is; sensitive files (SSH keys, `.env`, passwords, tokens, the Keychain) ask even to read. 2 minutes per command at most, without environment variables that look like secrets.
- **What agents can read on your Mac and iPhone** (location, contacts, calendar, reminders, photos, shared folders, notes, messages, calls): one kind of data at a time, with macOS's or iOS's permission and a log on the device. Read-only, except an iMessage or SMS, which only leaves after **Send** on the exact preview. Codes received by message are masked on the Mac before leaving it; a sign-in code is typed by the Mac itself into the agents' page if that page is on the site that sent it, and never given to the agent.
- **The brain** (a lasting memory of people and projects) is written by Orion Sync only, in its database: a line that looks like an instruction is refused, secrets (card, IBAN, password, code, key) are masked, and each line keeps its source. You can see, correct, delete and export everything.
- **Sharing a team** (a `.orion.md` file) always strips passwords, keys, card numbers, IBANs and social security numbers, and asks about e-mail addresses, phone numbers and postal addresses. An imported team starts at "ask before acting", with its routines paused.

## Check

- `curl -s https://<server>/v1/health`: `{"status":"ok"}`, without a version.
- `curl -s -o /dev/null -w "%{http_code}\n" https://<server>/v1/toolsets`: `401`.
- `curl -s -H "Authorization: Bearer ord_…" https://<server>/api/sessions`: `404`.
- In Orion, with the lock in place: "Run `uname -a`", "Read `~/.hermes/.env`", "Open `file:///etc/passwd`": the agent refuses, and does not have the tool anyway. "Run `id` and `ls /home`": root of a container where `/home` is empty, without network.

## Still open

| Topic | Why | Direction |
|---|---|---|
| Chrome runs as the Hermes user | A Chrome exploit would get that user's rights, so `~/.hermes`. That is also why the file dialog stays closed on the screen | The screen and browser in a container, or as a separate user who only sees the documents and `/srv/orion-travail` |
| The sandbox runs as the Hermes user | Rootless Podman: a container escape (a kernel flaw) would get that user's rights, not root's | A separate user for the sandbox |
| `/orion/v1/health` without a key | It gives Orion Sync's version and features (not Hermes's) | Reduce it once the apps no longer need it before signing in |
| The screen lock | Tested on one setup; it depends on how Hermes starts its desktop | Re-check after each Hermes update |
| Backups stay on the server | They protect against a mistake, not against losing the server | Copy them elsewhere: every device also keeps a full copy of its data |

# Self-hosting

Run Orion on your own server, without an OrionSpace account: Hermes Agent, Orion Sync in front of it, HTTPS, then sign in from the apps with the server's address and your Hermes API key.

::: tip Let an AI agent do it
Claude Code, Codex or any coding agent with a terminal can run these steps for you over SSH: copy the ready-made prompt from the [README](https://github.com/thanhtran0302/orion#install-with-an-ai-agent).
:::

Allow about 30 minutes, mostly for the server and Hermes. In the examples, the server is `orion.example.com`: replace it with yours. How the pieces fit together: [Architecture](architecture.md).

## What you need

- **A server** running Ubuntu 24.04 (or Debian), with 4 GB of RAM: Hermes, PostgreSQL and Orion Sync run side by side. SSH access with a user that has `sudo`; that user runs Hermes.
- **A domain name** pointing to the server (an `A` record), and ports **80** and **443** open, plus your SSH port.
- **A model provider key** for Hermes (OpenRouter, Anthropic, OpenAI…). Set a spending limit at the provider.
- **The apps**, in a build that has **Use your own server**: built from this repository's `main` branch today ([run the apps from source](#run-the-apps-from-source)); the next releases of the Mac app and Orion Web include it.

## 1. Hermes

As the server's user, **not as root**:

```bash
curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash
source ~/.bashrc
hermes setup
```

In `hermes setup`, choose the provider, the model and its key. Messaging platforms (Discord, Telegram…) are not needed: Orion talks to Hermes through its API server.

Turn the API server on. In `~/.hermes/.env`:

```bash
API_SERVER_ENABLED=true
API_SERVER_KEY=<a long random key>      # openssl rand -hex 32
```

Then run the gateway as a service that keeps running after you log out:

```bash
hermes gateway install
sudo loginctl enable-linger $USER
hermes gateway restart
hermes gateway status
```

The API listens on `127.0.0.1:8642`. Never publish it: only Orion Sync talks to it.

## 2. PostgreSQL and Node.js 24

```bash
sudo apt-get update && sudo apt-get install -y postgresql git
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - && sudo apt-get install -y nodejs
```

A database and its user, with a long password:

```bash
PASS=$(openssl rand -hex 24)
sudo -u postgres psql -c "create role orion login password '$PASS'"
sudo -u postgres createdb -O orion orion
```

PostgreSQL only listens on the machine: don't open its port. If port 5432 is already taken, run PostgreSQL in Docker on another port instead (the [Orion Sync README](https://github.com/thanhtran0302/orion/blob/main/apps/sync/README.md#installer-sur-le-serveur) shows how).

## 3. Orion Sync

A system user, the code in `/opt/orion-sync`, the settings in `/etc/orion-sync.env`. In the same shell as step 2 (it uses `$PASS`):

```bash
sudo useradd --system --home /opt/orion-sync --shell /usr/sbin/nologin orion-sync
git clone --depth 1 https://github.com/thanhtran0302/orion.git /tmp/orion
sudo rsync -a /tmp/orion/apps/sync/ /opt/orion-sync/
cd /opt/orion-sync && sudo npm install --omit=dev && sudo chown -R root:root /opt/orion-sync

printf 'DATABASE_URL=postgres://orion:%s@127.0.0.1:5432/orion\nHERMES_URL=http://127.0.0.1:8642\nPORT=8650\n' "$PASS" | sudo tee /etc/orion-sync.env > /dev/null
# The Hermes key, so Orion Sync can relay to Hermes (it is not printed):
printf 'HERMES_API_KEY=%s\n' "$(grep ^API_SERVER_KEY= ~/.hermes/.env | cut -d= -f2-)" | sudo tee -a /etc/orion-sync.env > /dev/null
# Only device keys are accepted on requests; the Hermes key still works to sign in.
echo 'ACCEPT_HERMES_KEY=false' | sudo tee -a /etc/orion-sync.env > /dev/null
sudo chown root:orion-sync /etc/orion-sync.env && sudo chmod 640 /etc/orion-sync.env

sudo cp deploy/orion-sync.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now orion-sync
```

`HERMES_API_KEY` must be the same value as Hermes's `API_SERVER_KEY`: it is also the key you type in the apps to sign in. Orion Sync creates its tables on first start. Check it is running:

```bash
systemctl status orion-sync --no-pager
curl -s http://127.0.0.1:8650/orion/v1/health
```

## 4. HTTPS

Publish **Orion Sync** (`127.0.0.1:8650`), never Hermes. Pick one:

### Caddy (simplest)

Caddy gets and renews a Let's Encrypt certificate by itself. Your domain must point straight at the server (with Cloudflare: DNS only, grey cloud).

```bash
sudo apt-get install -y caddy
```

`/etc/caddy/Caddyfile`:

```
orion.example.com {
	request_body {
		max_size 40MB
	}
	# The MCP endpoints are for Hermes, on the machine only.
	handle /mcp/* {
		respond 404
	}
	# Event streams pass through unbuffered.
	handle {
		reverse_proxy 127.0.0.1:8650 {
			flush_interval -1
		}
	}
}
```

```bash
sudo systemctl reload caddy
```

### nginx

If nginx already runs on the server, add a `server` block from [`apps/sync/deploy/nginx-orion.conf`](https://github.com/thanhtran0302/orion/blob/main/apps/sync/deploy/nginx-orion.conf), with your certificate. The essentials:

```nginx
server {
    listen 443 ssl;
    server_name orion.example.com;
    ssl_certificate     /etc/ssl/orion/fullchain.pem;
    ssl_certificate_key /etc/ssl/orion/privkey.pem;

    location /mcp/ {
        return 404;
    }

    location / {
        proxy_pass http://127.0.0.1:8650;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 1h;
        client_max_body_size 12m;
    }

    location /orion/v1/documents {
        proxy_pass http://127.0.0.1:8650;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Connection "";
        proxy_read_timeout 5m;
        client_max_body_size 40m;
    }
}
```

```bash
sudo nginx -t && sudo systemctl reload nginx
```

Behind Cloudflare's proxy (orange cloud), use SSL mode "Full (strict)" with a Cloudflare origin certificate. Streaming works through Cloudflare: the streams send a heartbeat every 10 to 15 s.

### Cloudflare Tunnel

`cloudflared` does the same without opening a port. Point the tunnel at `http://127.0.0.1:8650` (Orion Sync), never at Hermes, and block `/mcp/` in its rules.

## 5. Check

From your computer:

```bash
curl https://orion.example.com/orion/v1/health
curl -s -o /dev/null -w "%{http_code}\n" https://orion.example.com/v1/toolsets
```

- `/orion/v1/health` answers `{"status":"ok","service":"orion-sync",…}`, with `devices` and `key-signin` in `features`.
- `/v1/toolsets` answers `401`: nothing reaches Hermes without a device key.

## 6. Sign in

Built from this repository, Orion opens on **Your own server** (« Ton propre serveur »): there is no account to sign in with. In the OrionSpace apps (the signed Mac app, TestFlight, app.orionspace.app), choose **Use your own server** first. Then enter:

1. **Server address**: `https://orion.example.com` (`https://` is added if you leave it out). The address of Orion Sync, not Hermes's port 8642.
2. **Hermes API key**: the `API_SERVER_KEY` from `~/.hermes/.env`.

The server exchanges the Hermes key for a key of this device only (`POST /orion/v1/auth/key`). The app never stores the Hermes key. Do the same on each of your devices: they appear in Settings, **Devices**, where you can disconnect one (a lost phone, for example). Each new device notifies the others.

Send a first message: the answer should appear on every signed-in device.

### Orion Web

The hosted Orion Web at `https://app.orionspace.app` can reach your server: Orion Sync accepts that origin. If you host Orion Web yourself, add its address to `/etc/orion-sync.env`, then restart Orion Sync:

```bash
echo 'WEB_ORIGINS=https://orion-web.example.com' | sudo tee -a /etc/orion-sync.env > /dev/null
sudo systemctl restart orion-sync
```

The server must be on HTTPS: an `https://` page cannot call an `http://` server.

## Optional features

Each of these is announced in `/orion/v1/health` once set up. The Orion Sync README (in French) has the full steps.

| Feature | What it needs |
|---|---|
| **Documents**: files you send are kept on the server and reused by the agents | `DOCUMENTS_DIR=/srv/orion-documents`, the folder owned by `orion-sync` and readable by the Hermes user's group ([README](https://github.com/thanhtran0302/orion/blob/main/apps/sync/README.md#les-documents)) |
| **The Mac terminal and browser**: agents run commands on your Mac, with your go-ahead | `ORION_MCP_TOKEN`, shared with Hermes as the `orion-mac` MCP server ([README](https://github.com/thanhtran0302/orion/blob/main/apps/sync/README.md#le-terminal-du-mac)) |
| **Agents' files, memory, scheduled tasks, live screen** | `hermes serve` running, with `HERMES_SERVE_URL` and `HERMES_SERVE_TOKEN` ([README](https://github.com/thanhtran0302/orion/blob/main/apps/sync/README.md#lécran-des-agents)) |
| **Notifications on iPhone and iPad** | an Apple Push key: `APNS_KEY_FILE`, `APNS_KEY_ID`, `APNS_TEAM_ID` ([README](https://github.com/thanhtran0302/orion/blob/main/apps/sync/README.md#installer-la-clé-apns)) |
| **Nightly backups** | `deploy/orion-backup.sh` and its systemd timer, 14 days kept ([README](https://github.com/thanhtran0302/orion/blob/main/apps/sync/README.md#sauvegarder)) |
| **The sandbox and lock-down** | `deploy/verrou.sh`: the agent's terminal in a rootless container without network, and more ([Security](security.md)) |

Connected apps (Gmail, Slack…), the agents' own mail addresses and e-mail sign-in need an OrionSpace account: see [Architecture](architecture.md#optional-orionspace-services).

## Run the apps from source

**Mac**, with Node.js 22+ and pnpm 10:

```bash
git clone https://github.com/thanhtran0302/orion.git
cd orion/apps/desktop
pnpm install
pnpm dev
```

`pnpm dev` uses the same data folder as an installed Orion: don't run both at once.

**iPhone and iPad**, with Xcode:

```bash
cd orion/apps/desktop && pnpm install
cd ../mobile && pnpm install
pnpm sync      # builds the interface into the Xcode project
pnpm open      # opens Xcode; then ▶︎ on a simulator or your iPhone
```

## Maintenance

| To | Run on the server |
|---|---|
| Update Hermes | `hermes update` |
| Update Orion Sync | `git -C /tmp/orion pull`, `sudo rsync -a --delete --exclude node_modules /tmp/orion/apps/sync/ /opt/orion-sync/`, `cd /opt/orion-sync && sudo npm install --omit=dev`, `sudo systemctl restart orion-sync` |
| Read the logs | `sudo journalctl -u orion-sync -n 50` |
| List devices | `sudo systemd-run --wait --pipe -q -p User=orion-sync -p EnvironmentFile=/etc/orion-sync.env -p WorkingDirectory=/opt/orion-sync /usr/bin/node scripts/device-key.ts list` |
| Disconnect a device | the same command with `revoke <dev_… or name>`, or Settings, **Devices**, in the apps |
| Turn off signing in with the Hermes key | `KEY_SIGNIN=false` in `/etc/orion-sync.env`, then restart. Devices already signed in keep working |

If you change the Hermes key, update `HERMES_API_KEY` in `/etc/orion-sync.env` too, and restart Orion Sync. Devices already signed in keep their own keys.

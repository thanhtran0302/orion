# Publishing your server over HTTPS

Orion talks to your server through a public HTTPS address. It's **Orion Sync** you publish, not Hermes: it sits in front of Hermes, checks each device's key and relays to Hermes's API with its own key. Hermes and Orion Sync listen on `127.0.0.1` (ports `8642` and `8650`); only the proxy is exposed.

With an Orion account, the app never asks for this address: it gets it from compte.orionspace.app when you sign in. The server gives it to the account at install (`install-sync.sh --account-code`), or with a new code if its name changes ([docs/nouveau-client.md](../../../docs/nouveau-client.md#ensuite)). So it must be `https://`.

Three ways to publish it, from the simplest to the most flexible.

## 1. Caddy, with the installer

On a server where nginx doesn't already serve Hermes, `install-sync.sh` installs Caddy and gets a Let's Encrypt certificate on its own. You need a name set to **DNS only** (gray cloud at Cloudflare) pointing to the server, and ports 80 and 443 open. Caddy sends everything to Orion Sync and closes `/mcp/`. Step by step: [docs/nouveau-client.md](../../../docs/nouveau-client.md).

## 2. nginx behind Cloudflare

This is what your server does. Replace `exemple.fr` with your domain.

- **DNS**: `hermes.exemple.fr` is proxied by Cloudflare (orange cloud). The Mac sees a public certificate: nothing to bundle in the app.
- **Cloudflare to your server**: SSL mode “Full (strict)”, with a Cloudflare origin certificate (`*.exemple.fr`) installed in nginx.
- **SSH**: keep another name (for example `ssh.exemple.fr`) as “DNS only”. Cloudflare doesn't proxy SSH.

The `server` block, based on [apps/sync/deploy/nginx-orion.conf](../../sync/deploy/nginx-orion.conf):

```nginx
server {
    listen 443 ssl;
    server_name hermes.exemple.fr;

    ssl_certificate     /etc/ssl/cloudflare/origin.pem;
    ssl_certificate_key /etc/ssl/cloudflare/origin.key;

    # The Mac terminal's MCP server is for Hermes only, on the machine.
    location /mcp/ {
        return 404;
    }

    # Everything else goes to Orion Sync, which relays to Hermes.
    location / {
        proxy_pass http://127.0.0.1:8650;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Connection "";
        # Streams (SSE for runs and changes) pass unbuffered, both ways.
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 1h;
        client_max_body_size 12m;
    }

    # Documents: in 8 MB chunks, and in one piece (25 MB at most, base64 with its text) for older apps.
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

With the agents' screen, add the `location = /orion/screen/rfb` block from the same file. On a client's server where nginx already served Hermes, `install-sync.sh` makes this change itself, with a copy of the old configuration.

Streaming goes through Cloudflare fine: the streams send a keepalive every 10 to 15 s.

## 3. Cloudflare Tunnel, with no open port

`cloudflared` does the same without opening a port. Point the tunnel at `http://127.0.0.1:8650` (Orion Sync), never at Hermes, and close `/mcp/` in its rules.

## Checking

```bash
curl https://hermes.exemple.fr/orion/v1/health
curl -s -o /dev/null -w "%{http_code}\n" https://hermes.exemple.fr/v1/toolsets
```

- `/orion/v1/health` answers without a key: the Orion Sync version, and in `features`, `devices` and `accounts` if the server is linked to an account.
- `/v1/toolsets` without a key answers `401`: nothing goes through to Hermes without a device's key.
- `/mcp/mac` answers `404`.

## Security

- Never publish the server over plain HTTP: device keys would travel in the clear.
- Let Hermes and Orion Sync listen on `127.0.0.1`. The proxy exposes Orion Sync, and only it.
- Never publish Hermes directly: its key must not leave the server. On a client's server, Orion Sync refuses it from outside (`ACCEPT_HERMES_KEY=false`).

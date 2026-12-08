# Publier ton serveur en HTTPS

Orion parle à ton serveur par une adresse HTTPS publique. C'est **Orion Sync** qu'on publie, pas Hermes : il passe devant Hermes, vérifie la clé de chaque appareil et relaie vers l'API de Hermes avec sa clé à lui. Hermes et Orion Sync écoutent sur `127.0.0.1` (ports `8642` et `8650`) ; seul le proxy est exposé.

L'app ne demande jamais cette adresse : elle la reçoit de compte.orionspace.app quand tu te connectes. Le serveur la donne au compte à l'installation (`install-sync.sh --account-code`), ou avec un nouveau code s'il change de nom ([docs/nouveau-client.md](../../../docs/nouveau-client.md#ensuite)). Elle doit donc être en `https://`.

Trois façons de la publier, de la plus simple à la plus libre.

## 1. Caddy, avec l'installateur

Sur un serveur où nginx ne sert pas déjà Hermes, `install-sync.sh` installe Caddy et obtient tout seul un certificat Let's Encrypt. Il faut un nom en **DNS seulement** (nuage gris chez Cloudflare) qui pointe vers le serveur, et les ports 80 et 443 ouverts. Caddy envoie tout à Orion Sync et ferme `/mcp/`. Pas à pas : [docs/nouveau-client.md](../../../docs/nouveau-client.md).

## 2. nginx derrière Cloudflare

C'est ce que fait ton serveur. Remplace `exemple.fr` par ton domaine.

- **DNS** : `hermes.exemple.fr` est proxifié par Cloudflare (nuage orange). Le Mac voit un certificat public : rien à embarquer dans l'app.
- **Cloudflare vers ton serveur** : mode SSL « Full (strict) », avec un certificat d'origine Cloudflare (`*.exemple.fr`) installé dans nginx.
- **SSH** : garde un autre nom (par exemple `ssh.exemple.fr`) en « DNS seulement ». Cloudflare ne proxifie pas SSH.

Le bloc `server`, d'après [apps/sync/deploy/nginx-orion.conf](../../sync/deploy/nginx-orion.conf) :

```nginx
server {
    listen 443 ssl;
    server_name hermes.exemple.fr;

    ssl_certificate     /etc/ssl/cloudflare/origin.pem;
    ssl_certificate_key /etc/ssl/cloudflare/origin.key;

    # Le serveur MCP du terminal du Mac est pour Hermes seulement, sur la machine.
    location /mcp/ {
        return 404;
    }

    # Tout le reste va à Orion Sync, qui relaie vers Hermes.
    location / {
        proxy_pass http://127.0.0.1:8650;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Connection "";
        # Les flux (SSE des runs, des changements) passent sans tampon, dans les deux sens.
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 1h;
        client_max_body_size 12m;
    }

    # Les documents : par morceaux de 8 Mo, et d'un bloc (25 Mo au plus, en base64 avec son texte) pour les apps d'avant.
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

Avec l'écran des agents, ajoute le bloc `location = /orion/screen/rfb` du même fichier. Chez un client dont nginx servait déjà Hermes, `install-sync.sh` fait ce changement lui-même, avec une copie de l'ancienne configuration.

Le streaming passe bien par Cloudflare : les flux envoient un signal de vie toutes les 10 à 15 s.

## 3. Cloudflare Tunnel, sans port ouvert

`cloudflared` fait la même chose sans ouvrir de port. Fais pointer le tunnel vers `http://127.0.0.1:8650` (Orion Sync), jamais vers Hermes, et ferme `/mcp/` dans ses règles.

## Vérifier

```bash
curl https://hermes.exemple.fr/orion/v1/health
curl -s -o /dev/null -w "%{http_code}\n" https://hermes.exemple.fr/v1/toolsets
```

- `/orion/v1/health` répond sans clé : la version d'Orion Sync, et dans `features`, `devices` et `accounts` si le serveur est relié à un compte.
- `/v1/toolsets` sans clé répond `401` : rien ne passe vers Hermes sans la clé d'un appareil.
- `/mcp/mac` répond `404`.

## Sécurité

- Ne publie jamais le serveur en HTTP clair : les clés d'appareil passeraient en clair.
- Laisse Hermes et Orion Sync écouter sur `127.0.0.1`. C'est le proxy qui expose Orion Sync, et lui seul.
- Ne publie jamais Hermes directement : sa clé ne doit pas quitter le serveur. Chez un client, Orion Sync la refuse de l'extérieur (`ACCEPT_HERMES_KEY=false`).

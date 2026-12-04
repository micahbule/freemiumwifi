# FreeWifi – UniFi guest webhook collector

A small [Hono](https://hono.dev) server that receives UniFi Network webhooks and stores hotspot guest sign-ins in
PostgreSQL. UniFi runs the captive portal itself; this service only collects the data.

## How it works

- Every request must carry a valid `x-unifi-signature` (`t=<unix>,v1=<hex>`), where
  `v1 = HMAC-SHA256(UNIFI_WEBHOOK_SECRET, "<t>.<raw body>")`. Requests more than 5 minutes old are rejected.
  Anything else gets a 401.
- Every verified request is stored as-is in `requests`.
- `guest.signed_in` events are also parsed into:
  - `guests`: one row per email, with the latest marketing opt-in, first and last seen, and sign-in count.
  - `guest_sessions`: one row per sign-in, with MAC, AP MAC, SSID, and authorized and expiry times. A redelivered
    event (same site, MAC and `authorized_at`) is ignored.
- Other event types (for example `test`) get a 200 and are kept only in `requests`.

Example `guest.signed_in` payload:

```json
{
  "event": "guest.signed_in",
  "site_id": "eb40cee8-…",
  "guest": { "mac": "c6:e4:5e:15:2a:ae", "email": "guest@example.com", "marketing_opt_in": true },
  "access_point_mac": "1c:6a:1b:73:ce:54",
  "ssid": "BaruchWiFi",
  "authorized_by": "none",
  "authorized_at": 1796390556,
  "expires_at": 1796419356,
  "sent_at": 1796390556
}
```

## Image

GitHub Actions (`.github/workflows/docker.yml`) builds the image and pushes it to GHCR:

| Trigger | Tags |
|---|---|
| Push to `main` | `latest`, `sha-<short>` |
| Tag `v1.2.3` | `1.2.3`, `1.2` |
| Pull request | Build only, no push |

The image is `ghcr.io/mico-deeligence/freewifi` (linux/amd64).

## Run on Unraid

1. Copy `docker-compose.yml` and `.env.example` to the server, for example `/mnt/user/appdata/freewifi/`. Rename
   `.env.example` to `.env` and set:
   - `UNIFI_WEBHOOK_SECRET`: the `whsec_…` value from the UniFi webhook settings
   - `POSTGRES_PASSWORD`
   - `DATA_DIR=/mnt/user/appdata/freewifi`
2. If the GHCR package is private, log in once with a GitHub personal access token that has the `read:packages` scope:
   `echo <token> | docker login ghcr.io -u mico-deeligence --password-stdin`
3. `docker compose pull && docker compose up -d` (or use the Compose Manager plugin).
4. In UniFi, point the webhook at `http(s)://<host>:<PORTAL_HOST_PORT>/guest`. Any path works.

To update, run `docker compose pull && docker compose up -d`.

## Run locally from source

`docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`

To re-process stored raw requests into the guest tables (safe to re-run):
`docker compose exec portal node dist/backfill.js`

## Development

```sh
npm install
npm run dev        # reads .env via dotenv; needs DATABASE_URL and UNIFI_WEBHOOK_SECRET
npm run typecheck
```

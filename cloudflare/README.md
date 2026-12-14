# Cloudflare / TotalControl panel

Node.js + Express + TypeScript backend for challenge pages, admin, and TotalControl (agents, files, ScreenShare).

## Requirements

- Node.js 20+
- npm

## Setup

```bash
npm ci
npm run build
```

Create `data/` automatically on first start (db, transfers, uploads).

Optional env:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `9090` | listen port |
| `HOST` | `0.0.0.0` | bind address |
| `ADMIN_PASSWORD` | (see config) | super-admin password |

## Run

```bash
npm start
# or dev:
npm run dev
```

## Captcha dataset

`public/Google_Recaptcha_V2_Images_Dataset/` is **not** in git (~400MB).
Copy it onto the server once (or keep the existing folder when updating).

## Deploy (GitHub → server)

```bash
git clone <your-repo-url> cloudflare
cd cloudflare
npm ci
npm run build
# keep data/ outside git — copy existing data/ if migrating
npm start
# or under pm2 / systemd / caddy reverse-proxy
```

Update:

```bash
git pull
npm ci
npm run build
# restart process (pm2 restart / systemctl restart …)
```

After restart, panel header must show **v1.0.x** (see `src/version.ts`).  
Assets load as `/admin.css?v=…` and `/totalcontrol.js?v=…` so browsers don’t keep a stale UI.

**Bump version on every release:** edit `src/version.ts` and `package.json` (`1.0.3` → `1.0.4` …), rebuild, commit message `Version 1.0.4`.

**Keep `data/` across reinstalls/updates.** It holds agent profiles and panel state:

- `data/db.json` (+ `db.json.bak`)
- `data/tc-clients.json` (+ `.bak`) — durable mirror of client profiles

If you wipe `data/`, online agents keep the same `clientId` but show empty User/OS until the next register. Current agents send profile on every heartbeat/poll and re-register when the server returns `reregister: true`.

## ScreenShare

- Agent publishes media over WebSocket: `/api/v1/ss/ws?clientId=…`
- Panel views: `…/totalcontrol/api/clients/:id/ss/ws`
- Protocol: binary `[type][…]` — `1`=JPEG frame, `2`=PCM audio

Full browser↔native WebRTC (H.264/Opus peer) needs JNI/`webrtc-java` on the agent; this build uses a persistent WS media plane (low overhead, works behind Cloudflare/Caddy with WS upgrade).

## TotalControl path

Configured in `src/server/constants.ts` (`TOTAL_CONTROL_BASE`).

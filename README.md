# SHARE2E — zero-knowledge file share

Browser-encrypted file and text sharing on Cloudflare. A password chosen by the sender never leaves the client; the Worker only stores ciphertext in **R2** and link metadata in **KV**. Links and blobs expire automatically.

npm workspaces monorepo:

| Package | Role |
| --- | --- |
| [`packages/frontend`](packages/frontend) | React + Mantine UI (upload, open link, decrypt) |
| [`packages/backend`](packages/backend) | Cloudflare Worker API (`src/worker.ts`) |

## How it works

1. **Share** — The UI encrypts the payload with Web Crypto (PBKDF2 + AES-GCM) using a user password, then:
   - `POST /api/link` — reserves a slug and records encryption metadata (salt, iv, algo) in KV.
   - `POST /api/upload/:slug` — uploads encrypted bytes to R2.
2. **Open** — Recipient opens `/download/:slug`, enters the password, `GET /api/download/:slug` streams ciphertext; decryption runs in the browser.
3. **Expiry** — KV entries use TTL; a cron Worker deletes expired links and R2 objects.

## Architecture

```
Browser (frontend)                Cloudflare Worker (backend)
     │  encrypt/decrypt                  │
     ├──── POST /api/link ──────────────►│ KV: link:{slug} → metadata
     ├──── POST /api/upload/:slug ──────►│ R2: obj/{slug}
     └──── GET /api/download/:slug ◄────┤ stream ciphertext + encryption headers
```

No accounts, D1, Queues, or Durable Objects in v1.

## Project layout

```
.
├── package.json              # workspace root scripts
├── packages/
│   ├── backend/
│   │   ├── src/worker.ts     # API + scheduled cleanup
│   │   ├── wrangler.example.toml
│   │   └── wrangler.toml      # local only (gitignored)
│   └── frontend/
│       ├── src/              # React app
│       ├── .env.example
│       └── vite.config.ts    # dev proxy /api → Worker
```

## Prerequisites

- Node.js 18+ and npm
- Cloudflare account and [Wrangler](https://developers.cloudflare.com/workers/wrangler/)

## Setup

From the repository root:

```bash
npm install
```

### Cloudflare resources (one-time per account/environment)

```bash
cd packages/backend

# KV namespace for link metadata
npx wrangler kv namespace create LINKS_KV

# R2 bucket for encrypted blobs
npx wrangler r2 bucket create share2e
```

Copy the example Worker config and fill in your IDs:

```bash
cp wrangler.example.toml wrangler.toml
```

In `wrangler.toml`:

- Set top-level `account_id` if you have multiple Cloudflare accounts (or export `CLOUDFLARE_ACCOUNT_ID` for CI). List accounts: `npx wrangler whoami`.
- Set `[[kv_namespaces]]` → `id` to the KV namespace ID from the create command.
- Set `[[r2_buckets]]` → `bucket_name` to your bucket name (default example: `share2e`).
- Optional `[vars]`: `MAX_FILE_SIZE_BYTES` (default 512 MiB), `DEFAULT_EXPIRY_SECONDS` (default 7 days).

Do not put `account_id` under `[vars]` — that only exposes a string to the Worker and does not select the deploy account.

Do **not** commit `wrangler.toml` — it contains account-specific binding IDs (see [Files to keep local](#files-to-keep-local)).

## Run locally

Use two terminals from the repo root:

```bash
# Terminal 1 — Worker API on http://127.0.0.1:8791 (see wrangler [dev] port)
npm run backend

# Terminal 2 — Vite on http://localhost:5173; proxies /api to the Worker
npm run frontend
```

Open the Vite URL in a browser. Production builds need `VITE_API_BASE_URL` (below); in dev you can leave it unset.

## Deploy

One-shot from the repo root (Worker, then frontend build + Pages):

```bash
npm run deploy
```

Requires `packages/backend/wrangler.toml` and a logged-in Wrangler session (`npx wrangler login`). Create the Pages project once if deploy fails:

```bash
cd packages/backend && npx wrangler pages project create share2e-frontend
```

Optional env:

| Variable | Default | Purpose |
| --- | --- | --- |
| `SHARE2E_PAGES_PROJECT` | `share2e-frontend` | Cloudflare Pages project name |
| `SHARE2E_API_URL` | (from Worker deploy) | Override API origin for the frontend build |

Partial deploys:

```bash
npm run deploy:worker    # Worker only
npm run deploy:frontend  # rebuild + Pages; set SHARE2E_API_URL or VITE_API_BASE_URL first
```

The deploy script sets `VITE_API_BASE_URL` from the Worker URL printed by `wrangler deploy`. You do not need a committed `.env.production` for CI if you use `npm run deploy`.

The Worker allows CORS from any origin for the API; lock this down in your fork if you need stricter policy.

## HTTP API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/` | Health JSON `{ ok, service: "share2e" }` |
| `POST` | `/api/link` | Create upload slot; body: `filename`, `sizeBytes`, optional `expiresInSeconds`, `contentKind`, `encryption` |
| `POST` | `/api/upload/:slug` | Raw encrypted body (octet stream) |
| `GET` | `/api/download/:slug` | Encrypted stream; headers `x-share2e-encryption-meta`, `x-share2e-content-kind` |

## Security notes

- Encryption is client-side; losing the password means the content cannot be recovered.
- The server stores salt/iv/algo in KV for decryption hints only — not the password or key.
- Review limits (`MAX_FILE_SIZE_BYTES`, expiry) and Cloudflare billing before production use.
- Template is provided as-is; adapt for your compliance and data-residency needs.

## v1 vs v2

This repo is **v1 (OSS)**: no signup, billing, or per-account history. [`packages/backend/README.md`](packages/backend/README.md) sketches optional proprietary v2 ideas.

## Files to keep local

| Path | Why |
| --- | --- |
| `packages/backend/wrangler.toml` | Real KV namespace IDs and bucket names |
| `.env`, `.env.*` | Frontend `VITE_*` and other secrets |
| `packages/backend/.wrangler/` | Wrangler/Miniflare local state (may include test uploads) |
| `packages/frontend/dist/` | Build output |
| `.DS_Store` | OS metadata |

Committed template: [`packages/backend/wrangler.example.toml`](packages/backend/wrangler.example.toml) and [`packages/frontend/.env.example`](packages/frontend/.env.example).

## Useful commands

```bash
npm run backend          # from root → wrangler dev (packages/backend)
npm run frontend         # from root → vite (packages/frontend)
npm run deploy           # Worker + Pages (see Deploy section)
cd packages/backend && npx wrangler tail
```
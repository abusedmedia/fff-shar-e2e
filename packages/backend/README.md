# SHARE2E backend (Cloudflare Worker)

API and scheduled cleanup for [SHARE2E](../../README.md). See the **root README** for monorepo setup, local dev, and deployment.

## Bindings

| Binding | Resource | Purpose |
| --- | --- | --- |
| `LINKS_KV` | KV namespace | `link:{slug}` metadata + grace TTL |
| `R2_BUCKET` | R2 bucket | Encrypted object storage |
| `CREATE_LIMITER` / `UPLOAD_LIMITER` / `DOWNLOAD_LIMITER` | Rate limiting | Per-IP request limits |

Configure via `wrangler.example.toml` → copy to `wrangler.toml` (gitignored).

## Cron

`[triggers].crons` runs hourly cleanup of expired KV keys and R2 objects (see `scheduled` in `src/worker.ts`).

## v1 vs v2

**v1 (this repo):** no user accounts, payments, or dashboards. Uploads require a one-time token; downloads use the share slug.

A possible **v2** (separate, closed-source) could add OAuth, Stripe plans, quotas, and upload history. This package stays the zero-knowledge storage core.
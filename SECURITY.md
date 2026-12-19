# SHARE2E security model

SHARE2E is a **reference implementation** of browser-encrypted file and text sharing on Cloudflare Workers (KV + R2). This document describes the security strategies built into v1 and the trust boundaries you should assume when deploying or extending it.

## Trust boundaries

| Party | Trust level | What they can do |
| --- | --- | --- |
| **Sender / recipient browsers** | Trusted for encryption choices | Derive keys from passwords; encrypt and decrypt payloads locally. Passwords never go to the server. |
| **Cloudflare Worker API** | Honest-but-curious storage | Stores ciphertext in R2 and non-secret link metadata in KV. Cannot decrypt without the password. |
| **Anyone with the share slug** | Untrusted downloader | Can fetch ciphertext and attempt **offline password guessing**. |
| **Anyone with the upload token** | Untrusted uploader (one shot) | Can upload ciphertext **once** for a reserved slot, until expiry. |

There are **no user accounts** in v1. Access control is capability-based: a long random slug for download, and a separate one-time upload token for the sender.

## Client-side encryption

All confidentiality comes from encryption in the browser (Web Crypto API):

- **KDF:** PBKDF2-SHA-256, **600,000** iterations, **16-byte** random salt (standard Base64 on the wire).
- **Cipher:** AES-GCM-256, **12-byte** random IV, **16-byte** authentication tag appended to ciphertext.
- **Envelope:** Before encryption, filename and payload are wrapped in a `SHR2E001` binary envelope so the **original filename is not stored as plaintext metadata** on the server. The Worker only sees a generic sanitized name (e.g. `file`, `pasted-text.txt`).
- **Password policy (UI):** Minimum **12 characters**; the UI can generate a random passphrase. Weak passwords remain guessable offline by anyone who has the slug.

The server stores **salt, IV, algorithm, KDF name, and iteration count** in KV and response headers so recipients can decrypt. It never stores the password or derived key.

Implementation: `packages/frontend/src/lib/crypto.ts`, `packages/backend/src/security.ts` (`parseEncryptionMeta` enforces the contract on create).

## Capability separation (slug vs upload token)

Earlier designs treated the slug as both identifier and write capability. v1 splits responsibilities:

| Capability | Format | Purpose |
| --- | --- | --- |
| **Share slug** | 128-bit value, Base64url (**22 characters**) | `GET /api/download/:slug` — download ciphertext only, after upload completes. |
| **Upload token** | 256-bit value, Base64url (**43 characters**) | `POST /api/upload/:slug` — sender-only, **single use**, sent in `x-share2e-upload-token`. |

On create, `POST /api/link` returns `slug`, `uploadUrl`, `uploadToken`, and `expiresAt`. It does **not** return internal storage keys (`objectKey` stays server-side only).

**Upload token handling on the server:**

- Tokens are generated with `crypto.getRandomValues`.
- Only a **SHA-256 hash** of the token is stored in KV (`uploadTokenHash`).
- Validation uses constant-time comparison of hashes (`timingSafeEqual` on Workers, XOR fallback in Node tests).
- A second upload for the same slug returns **409**; R2 puts use `onlyIf: { etagDoesNotMatch: "*" }` to avoid races.

## Worker API hardening

### Streaming and size limits

- Upload bodies are **streamed** to R2 (`request.body`), not buffered in Worker memory.
- **`Content-Length` is required** on upload; it must match the `sizeBytes` declared at link creation (411 if missing, 400 if mismatched).
- Default maximum ciphertext size: **95 MiB** (99,614,720 bytes), under Cloudflare’s ~100 MiB request body cap. Configurable via `MAX_FILE_SIZE_BYTES`, capped at that ceiling in code.
- Create JSON bodies are capped at **8 KiB** with explicit size checks.

### Input validation

- Slugs and upload tokens must match strict URL-safe patterns before any KV/R2 access.
- Filenames are sanitized (path segments stripped, control characters removed, length capped at 255; fallback `download.bin`).
- `Content-Disposition` uses a safe ASCII `filename=` plus `filename*=UTF-8''` for Unicode names.
- Encryption metadata on create must match exactly: `AES-GCM-256`, `PBKDF2-SHA-256`, **600,000** iterations, valid 16-byte salt and 12-byte IV.

### Rate limiting

Per-IP limits (Wrangler rate-limit bindings; see `packages/backend/wrangler.example.toml`):

| Route | Limit |
| --- | --- |
| Create link | 10 requests / 60 seconds |
| Upload | 20 requests / 60 seconds |
| Download | 60 requests / 60 seconds |

Exceeded limits return **429**. Missing limiter bindings return **503** (fail closed for those routes).

### CORS and response headers

- Browser access is restricted via `ALLOWED_ORIGINS` (comma-separated). Unlisted origins do not receive `Access-Control-Allow-Origin`.
- For local development, if **any** allowed origin is `localhost` or `127.0.0.1`, other local dev origins on those hosts are permitted (e.g. Vite on port 5174 when 5173 is configured).
- Allowed request headers: `content-type`, `x-share2e-upload-token`.
- Exposed response headers: `content-disposition`, `x-share2e-encryption-meta`, `x-share2e-content-kind`.
- API responses include `X-Content-Type-Options: nosniff`.

### Lifecycle and cleanup

- Links have a logical `expiresAt`; KV entries use **expiration TTL = expiresAt + 1 day grace** so scheduled cleanup can run after expiry.
- **Cron** (`0 * * * *`) walks `link:*` keys in pages, deletes expired KV records and matching R2 objects, and scans `obj/` for **orphan blobs** without KV metadata.
- Expired download attempts return **410** and trigger deletion when detected on read.

## Frontend and static hosting

### Upload URL pinning

The client resolves `uploadUrl` only if it matches `/api/upload/:slug` on the configured API origin (`VITE_API_BASE_URL` or same-origin proxy). Arbitrary third-party upload URLs are rejected.

### Security headers (Cloudflare Pages)

`packages/frontend/public/_headers` sets:

- **Content-Security-Policy** — scripts and default sources from `'self'`; `connect-src` allows the Worker in dev and HTTPS in production; `frame-ancestors 'none'`.
- **Referrer-Policy: no-referrer** — slugs in URLs are less likely to leak via `Referer`.
- **X-Content-Type-Options: nosniff**, **X-Frame-Options: DENY**
- **Permissions-Policy** — disables camera, microphone, geolocation

Adjust `connect-src` when your production API origin differs from the Pages origin.

### Dev proxy

Vite proxies **only** `/api/link`, `/api/upload`, and `/api/download` to the Worker so the React route `/api` (documentation) is not hijacked by the API proxy.

## Observability

`wrangler.example.toml` enables Workers observability and logs (with sampling). Use logs for abuse investigation; avoid logging upload tokens, passwords, or ciphertext.

## Regression tests

`npm test` runs Node tests in `packages/backend/src/security.test.ts` and `worker.test.ts`, covering slug/token formats, encryption contract rejection, upload-token enforcement, `Content-Length` requirements, filename encoding, and expiry deletion behavior.

## Residual risks and out-of-scope items

Understand these limits before using SHARE2E for sensitive data:

1. **Offline guessing** — Anyone with the slug can download ciphertext and attack the password offline. Long, generated passwords are required; there is no server-side password policy on pure API clients.
2. **No bot mitigation** — v1 uses rate limits only, not Turnstile or similar. High-volume abuse can still cost R2/KV/egress until limits or WAF rules apply.
3. **Slug in URLs** — Share links put the slug in query strings and browser history. `Referrer-Policy` on the frontend helps but does not remove URL exposure.
4. **Operator trust** — Recipients trust the deployed frontend to run the stated crypto; supply-chain and hosting integrity are your responsibility.
5. **Cloudflare platform** — Data resides in your R2/KV account under Cloudflare’s terms and regional policies.
6. **Algorithm agility** — Only the current KDF/cipher/iteration count is accepted on create. Legacy links from older deployments will not interoperate without migration tooling.

## Deployment checklist

1. Copy `packages/backend/wrangler.example.toml` → `wrangler.toml` with real KV/R2 IDs.
2. Set **`ALLOWED_ORIGINS`** to your production Pages (or custom) origin(s) only.
3. Keep **`MAX_FILE_SIZE_BYTES`** and rate-limit bindings aligned with your plan and abuse tolerance.
4. Set **`VITE_API_BASE_URL`** for production frontend builds to the Worker origin.
5. Review CSP `connect-src` in `_headers` for that API origin.
6. Do not commit `wrangler.toml`, secrets, or `.env` files with production credentials.

## Reporting vulnerabilities

If you discover a security issue in this repository:

1. **Do not** open a public GitHub issue for exploitable vulnerabilities.
2. Contact the maintainers through the channel listed in the repository or organization profile (or open a **private** security advisory on GitHub if enabled).
3. Include steps to reproduce, impact assessment, and affected commit or version if known.

We appreciate responsible disclosure. This project is provided as-is; operators are responsible for their own deployments and compliance requirements.
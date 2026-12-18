# Agent & contributor guide

## Repository

npm workspaces monorepo (`packages/*`): **SHARE2E** — browser-encrypted file/text sharing on Cloudflare.

| Package | Stack |
| --- | --- |
| `packages/frontend` | React 19, TypeScript, Vite, React Router 7, Mantine v7 |
| `packages/backend` | Cloudflare Worker (`wrangler`), KV + R2 |

---

## Frontend (`packages/frontend`)

- **UI:** Mantine primitives; theme in `src/theme.ts` (`appTheme`).
- **Routing:** `src/main.tsx` + routes in `src/App.tsx` (Home, Upload, Download).
- **Layout:** Mantine `AppShell` with header burger + navbar on small screens; close drawer after navigation.
- **Crypto:** `src/lib/crypto.ts` — keep encryption client-side; API helpers use `VITE_API_BASE_URL` or dev proxy.
- **Responsive:** Mantine breakpoints; ~44px min touch targets; no hover-only primary actions.
- **Page body:** Prefer clean `AppShell.Main` content; avoid an extra bordered page wrapper.

## Backend (`packages/backend`)

- Single Worker: `src/worker.ts` — do not add D1/Queues unless product scope changes.
- Config: `wrangler.example.toml` committed; real `wrangler.toml` is gitignored.
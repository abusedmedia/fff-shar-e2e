#!/usr/bin/env node
/**
 * Deploy SHARE2E to Cloudflare: Worker (API) then Pages (frontend).
 *
 * Env:
 *   VITE_API_BASE_URL / SHARE2E_API_URL — optional; skips Worker deploy if set with --frontend-only
 *   SHARE2E_PAGES_PROJECT — Pages project name (default: share2e-frontend)
 *
 * Flags:
 *   --worker-only   deploy Worker only
 *   --frontend-only build + Pages (requires API URL env or prior Worker URL)
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const backendDir = path.join(root, 'packages', 'backend')
const frontendDir = path.join(root, 'packages', 'frontend')

const argv = new Set(process.argv.slice(2))
const workerOnly = argv.has('--worker-only')
const frontendOnly = argv.has('--frontend-only')

if (workerOnly && frontendOnly) {
  console.error('Use only one of --worker-only or --frontend-only.')
  process.exit(1)
}

const pagesProject = process.env.SHARE2E_PAGES_PROJECT || 'share2e-frontend'

function normalizeApiUrl(url) {
  return url.trim().replace(/\/+$/, '')
}

function extractWorkerUrl(text) {
  const matches = [...text.matchAll(/https:\/\/[^\s/]+\.workers\.dev/gi)]
  return matches.length ? matches[matches.length - 1][0] : null
}

function run(cmd, args, { cwd = root, env = process.env, inherit = true } = {}) {
  const result = spawnSync(cmd, args, {
    cwd,
    env,
    stdio: inherit ? 'inherit' : 'pipe',
    encoding: inherit ? undefined : 'utf8',
  })
  if (result.status !== 0) {
    if (!inherit) {
      if (result.stdout) process.stdout.write(result.stdout)
      if (result.stderr) process.stderr.write(result.stderr)
    }
    process.exit(result.status ?? 1)
  }
  return result
}

let apiBase = normalizeApiUrl(
  process.env.VITE_API_BASE_URL || process.env.SHARE2E_API_URL || '',
)

if (!frontendOnly) {
  const wranglerToml = path.join(backendDir, 'wrangler.toml')
  if (!existsSync(wranglerToml)) {
    console.error(
      'Missing packages/backend/wrangler.toml — copy wrangler.example.toml and set KV/R2 bindings.',
    )
    process.exit(1)
  }

  console.log('→ Deploying Worker (packages/backend)…')
  const deploy = run('npx', ['wrangler', 'deploy'], { cwd: backendDir, inherit: false })
  const combined = `${deploy.stdout ?? ''}${deploy.stderr ?? ''}`
  process.stdout.write(deploy.stdout ?? '')
  process.stderr.write(deploy.stderr ?? '')

  const parsed = extractWorkerUrl(combined)
  if (parsed) {
    apiBase = normalizeApiUrl(parsed)
  }
}

if (workerOnly) {
  if (apiBase) console.log(`Worker API: ${apiBase}`)
  else console.log('Worker deployed (could not parse URL from wrangler output).')
  process.exit(0)
}

if (!apiBase) {
  console.error(
    'No API URL. Deploy the Worker first, or set VITE_API_BASE_URL / SHARE2E_API_URL.',
  )
  process.exit(1)
}

console.log(`→ Building frontend (VITE_API_BASE_URL=${apiBase})…`)
run('npm', ['run', 'build'], {
  cwd: frontendDir,
  env: { ...process.env, VITE_API_BASE_URL: apiBase },
})

console.log(`→ Deploying Cloudflare Pages (“${pagesProject}")…`)
run('npx', ['wrangler', 'pages', 'deploy', 'dist', '--project-name', pagesProject], {
  cwd: frontendDir,
})

console.log('\nDone.')
console.log(`  API:      ${apiBase}`)
console.log(`  Frontend: Pages project “${pagesProject}” (see wrangler output above for preview URL).`)
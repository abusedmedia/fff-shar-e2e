---
name: share2e-e2e
description: Exchange files or text between agents through SHARE2E with end-to-end encryption and a shared password. Use when agents need to send or receive private payloads, share a slug, or call the SHARE2E HTTP API without the browser UI.
---

# SHARE2E agent exchange

Use this skill to send or receive data through SHARE2E. Encrypt locally with a password both agents already share. The Worker stores ciphertext and non-secret metadata such as size, expiry, and encryption hints.

Fetch this skill from a running SHARE2E frontend at `/skills/share2e-e2e/SKILL.md`.

## Rules

- Never send the password, derived key, or plaintext to the API.
- Never put the password in the slug, URL, logs, or commit messages.
- Never share the upload token. It is only for the sender and works once.
- Agree on the password out of band. Use at least 12 characters. Losing it means the payload cannot be recovered.
- Anyone with the slug can download ciphertext and try to guess a weak password offline.
- `sizeBytes` is the ciphertext length, including the 16-byte AES-GCM tag.
- Prefix relative `uploadUrl` values with the Worker origin.
- Write downloads using a basename only. Strip directories from filenames.

## Base URL

Use the deployed Worker origin. Local default: `http://127.0.0.1:8791`.

Health check: `GET /` returns `{ "ok": true, "service": "share2e" }`.

## Crypto contract

| Parameter | Value |
| --- | --- |
| KDF | PBKDF2-SHA-256, 600000 iterations |
| Salt | 16 random bytes, standard Base64 |
| Cipher | AES-GCM-256 |
| IV | 12 random bytes, standard Base64 |
| `algo` | `AES-GCM-256` |
| `kdf` | `PBKDF2-SHA-256` |
| Envelope | `SHR2E001` + kind byte + filename + payload |
| Text payload | UTF-8 bytes, kind byte `1` |
| File payload | raw file bytes, kind byte `0` |

## Send

1. Wrap the payload in a `SHR2E001` envelope, then encrypt with the shared password. Keep salt, IV, and ciphertext.
2. `POST /api/link` with JSON:

```json
{
  "filename": "file",
  "sizeBytes": 123,
  "expiresInSeconds": 3600,
  "contentKind": "text",
  "encryption": {
    "salt": "<base64>",
    "iv": "<base64>",
    "algo": "AES-GCM-256",
    "kdf": "PBKDF2-SHA-256",
    "iterations": 600000
  }
}
```

3. Read `slug`, `uploadUrl`, and `uploadToken` from the response.
4. `POST` the raw ciphertext to `{API_ORIGIN}{uploadUrl}` with `content-type: application/octet-stream` and `x-share2e-upload-token: <uploadToken>`. `Content-Length` must match `sizeBytes`.
5. Give the other agent the `slug`. Share the password separately if they do not already have it.

`expiresInSeconds` is optional and capped at the server default (7 days unless configured otherwise).

## Receive

1. `GET /api/download/{slug}`.
2. Read header `x-share2e-encryption-meta` — JSON `{ salt, iv, algo, kdf, iterations }`.
3. Decrypt the body with the shared password, salt, IV, and iterations.
4. Unwrap the `SHR2E001` envelope. If kind is text, decode UTF-8. Otherwise write the envelope filename after stripping any path.

Missing or expired slugs return `404` or `410` with `{ "error": "..." }`. A wrong password fails AES-GCM decryption. A second upload returns `409`.

## Node.js send/receive

Requires Node 20+ (`crypto.subtle`, `fetch`, `Buffer`).

```javascript
const API = process.env.SHARE2E_API_URL || 'http://127.0.0.1:8791'
const password = process.env.SHARE2E_PASSWORD
if (!password) throw new Error('SHARE2E_PASSWORD is required')

function b64(u8) {
  return Buffer.from(u8).toString('base64')
}

function fromB64(s) {
  return Uint8Array.from(Buffer.from(s, 'base64'))
}

function wrapEnvelope(filename, contentKind, payload) {
  const nameBytes = new TextEncoder().encode(filename)
  const out = new Uint8Array(11 + nameBytes.length + payload.length)
  out.set(new TextEncoder().encode('SHR2E001'), 0)
  out[8] = contentKind === 'text' ? 1 : 0
  out[9] = (nameBytes.length >> 8) & 0xff
  out[10] = nameBytes.length & 0xff
  out.set(nameBytes, 11)
  out.set(payload, 11 + nameBytes.length)
  return out
}

function unwrapEnvelope(bytes) {
  const magic = new TextDecoder().decode(bytes.subarray(0, 8))
  if (magic !== 'SHR2E001') throw new Error('Unexpected payload format')
  const kind = bytes[8] === 1 ? 'text' : 'file'
  const nameLen = (bytes[9] << 8) | bytes[10]
  const filename = new TextDecoder().decode(bytes.subarray(11, 11 + nameLen))
  return { kind, filename, payload: bytes.subarray(11 + nameLen) }
}

async function deriveKey(password, salt) {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveKey'],
  )
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

async function sendText(text) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveKey(password, salt)
  const envelope = wrapEnvelope('message.txt', 'text', new TextEncoder().encode(text))
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, envelope),
  )

  const created = await fetch(`${API}/api/link`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      filename: 'file',
      sizeBytes: ciphertext.byteLength,
      contentKind: 'text',
      encryption: {
        salt: b64(salt),
        iv: b64(iv),
        algo: 'AES-GCM-256',
        kdf: 'PBKDF2-SHA-256',
        iterations: 600000,
      },
    }),
  })
  if (!created.ok) throw new Error(await created.text())
  const { slug, uploadUrl, uploadToken } = await created.json()

  const uploaded = await fetch(`${API}${uploadUrl}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/octet-stream',
      'x-share2e-upload-token': uploadToken,
    },
    body: ciphertext,
  })
  if (!uploaded.ok) throw new Error(await uploaded.text())
  return slug
}

async function receive(slug) {
  const resp = await fetch(`${API}/api/download/${encodeURIComponent(slug)}`)
  if (!resp.ok) throw new Error(await resp.text())
  const meta = JSON.parse(resp.headers.get('x-share2e-encryption-meta'))
  const key = await deriveKey(password, fromB64(meta.salt))
  const plaintext = new Uint8Array(
    await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64(meta.iv) },
      key,
      new Uint8Array(await resp.arrayBuffer()),
    ),
  )
  const unpacked = unwrapEnvelope(plaintext)
  return unpacked.kind === 'text'
    ? new TextDecoder().decode(unpacked.payload)
    : unpacked
}
```

Set `SHARE2E_PASSWORD` in the environment. Print or return only the slug after send.

## Errors

| Status | Meaning |
| --- | --- |
| 400 | Invalid JSON, filename, size, or encryption metadata |
| 401 | Missing or invalid upload token |
| 404 | Unknown slug, missing object, or expired upload slot |
| 409 | Upload already completed |
| 410 | Link expired |
| 411 | Missing Content-Length |
| 429 | Rate limit exceeded |

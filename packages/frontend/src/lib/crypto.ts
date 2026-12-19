/** Empty in local dev: Vite proxies Worker API paths to wrangler (port 8791). Set in production builds. */
export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || ''

export const KDF_ITERATIONS = 600_000
export const MIN_PASSWORD_LENGTH = 12
export const MAX_PAYLOAD_BYTES = 99_614_720

const ENVELOPE_MAGIC = new TextEncoder().encode('SHR2E001')

export function apiUrl(path: string): string {
  return `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`
}

export async function apiErrorMessage(
  resp: Response,
  fallback: string,
): Promise<string> {
  const err = await resp.json().catch(() => ({}))
  const msg = (err as { error?: string }).error
  if (msg) return msg
  if (import.meta.env.DEV && resp.status === 404) {
    return (
      'API not found. Start the backend (`npm run backend` from the repo root, port 8791) ' +
      'and restart the frontend dev server so `/api` is proxied.'
    )
  }
  return fallback
}

const textEncoder = new TextEncoder()

export function toBase64(u8: Uint8Array): string {
  let str = ''
  u8.forEach((b) => {
    str += String.fromCharCode(b)
  })
  return btoa(str)
}

export function randomBytes(len: number): Uint8Array {
  const arr = new Uint8Array(len)
  crypto.getRandomValues(arr)
  return arr
}

export function generatePassphrase(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  const bytes = randomBytes(20)
  let out = ''
  for (const b of bytes) {
    out += alphabet[b % alphabet.length]
  }
  return out
}

export function resolveUploadUrl(uploadUrl: string, slug: string): string {
  const expectedPath = `/api/upload/${slug}`
  if (uploadUrl.startsWith('http://') || uploadUrl.startsWith('https://')) {
    const parsed = new URL(uploadUrl)
    const allowedOrigin = API_BASE_URL
      ? new URL(API_BASE_URL).origin
      : typeof window !== 'undefined'
        ? window.location.origin
        : ''
    if (!allowedOrigin || parsed.origin !== allowedOrigin || parsed.pathname !== expectedPath) {
      throw new Error('Upload URL is not allowed')
    }
    return parsed.toString()
  }
  if (uploadUrl !== expectedPath) {
    throw new Error('Upload URL is not allowed')
  }
  return apiUrl(uploadUrl)
}

export function sanitizeDownloadFilename(name: string): string {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? ''
  const cleaned = Array.from(base)
    .filter((ch) => {
      const code = ch.charCodeAt(0)
      return code >= 32 && code !== 127
    })
    .join('')
    .trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'download.bin'
  return cleaned.slice(0, 255)
}

export function parseContentDispositionFilename(header: string): string {
  const star = header.match(/filename\*=UTF-8''([^;]+)/i)
  if (star) {
    try {
      return sanitizeDownloadFilename(decodeURIComponent(star[1]))
    } catch {
      return 'download.bin'
    }
  }
  const quoted = header.match(/filename="([^"]*)"/)
  if (quoted) {
    try {
      return sanitizeDownloadFilename(decodeURIComponent(quoted[1]))
    } catch {
      return sanitizeDownloadFilename(quoted[1])
    }
  }
  return 'download.bin'
}

export function wrapEnvelope(
  filename: string,
  contentKind: 'file' | 'text',
  payload: Uint8Array,
): Uint8Array {
  const nameBytes = textEncoder.encode(sanitizeDownloadFilename(filename))
  const out = new Uint8Array(ENVELOPE_MAGIC.length + 1 + 2 + nameBytes.length + payload.length)
  out.set(ENVELOPE_MAGIC, 0)
  out[ENVELOPE_MAGIC.length] = contentKind === 'text' ? 1 : 0
  out[ENVELOPE_MAGIC.length + 1] = (nameBytes.length >> 8) & 0xff
  out[ENVELOPE_MAGIC.length + 2] = nameBytes.length & 0xff
  out.set(nameBytes, ENVELOPE_MAGIC.length + 3)
  out.set(payload, ENVELOPE_MAGIC.length + 3 + nameBytes.length)
  return out
}

export function unwrapEnvelope(bytes: Uint8Array): {
  filename: string
  contentKind: 'file' | 'text'
  payload: Uint8Array
} | null {
  if (bytes.length < ENVELOPE_MAGIC.length + 3) return null
  for (let i = 0; i < ENVELOPE_MAGIC.length; i++) {
    if (bytes[i] !== ENVELOPE_MAGIC[i]) return null
  }
  const kindByte = bytes[ENVELOPE_MAGIC.length]
  const nameLen = (bytes[ENVELOPE_MAGIC.length + 1] << 8) | bytes[ENVELOPE_MAGIC.length + 2]
  const nameStart = ENVELOPE_MAGIC.length + 3
  const payloadStart = nameStart + nameLen
  if (payloadStart > bytes.length) return null
  const filename = sanitizeDownloadFilename(new TextDecoder().decode(bytes.subarray(nameStart, payloadStart)))
  return {
    filename,
    contentKind: kindByte === 1 ? 'text' : 'file',
    payload: bytes.subarray(payloadStart),
  }
}

export async function deriveKey(
  password: string,
  saltB64: string,
  iterations = KDF_ITERATIONS,
): Promise<CryptoKey> {
  const salt = Uint8Array.from(atob(saltB64), (c) => c.charCodeAt(0))
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveKey'],
  )
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

export async function encryptFile(file: File, password: string, contentKind: 'file' | 'text') {
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = await deriveKey(password, toBase64(salt), KDF_ITERATIONS)
  const fileBuffer = new Uint8Array(await file.arrayBuffer())
  const envelope = wrapEnvelope(file.name, contentKind, fileBuffer)
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    envelope as BufferSource,
  )
  return {
    ciphertext: new Uint8Array(ciphertext as ArrayBuffer),
    saltB64: toBase64(salt),
    ivB64: toBase64(iv),
    algo: 'AES-GCM-256',
    kdf: 'PBKDF2-SHA-256',
    iterations: KDF_ITERATIONS,
  }
}

export async function decryptBytes(
  ciphertextBytes: Uint8Array,
  password: string,
  encryptionMeta: { salt: string; iv: string; iterations?: number },
): Promise<Uint8Array> {
  const { salt, iv } = encryptionMeta
  const iterations =
    typeof encryptionMeta.iterations === 'number' ? encryptionMeta.iterations : KDF_ITERATIONS
  const key = await deriveKey(password, salt, iterations)
  const ivBytes = Uint8Array.from(atob(iv), (c) => c.charCodeAt(0))
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: ivBytes },
    key,
    ciphertextBytes as BufferSource,
  )
  return new Uint8Array(plaintext as ArrayBuffer)
}

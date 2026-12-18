/** Empty in local dev: Vite proxies `/api` to wrangler (port 8791). Set in production builds. */
export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || ''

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

export async function deriveKey(password: string, saltB64: string): Promise<CryptoKey> {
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
      iterations: 210000,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

export async function encryptFile(file: File, password: string) {
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = await deriveKey(password, toBase64(salt))
  const fileBuffer = await file.arrayBuffer()
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    fileBuffer,
  )
  return {
    ciphertext: new Uint8Array(ciphertext as ArrayBuffer),
    saltB64: toBase64(salt),
    ivB64: toBase64(iv),
    algo: 'AES-GCM-256',
  }
}

export async function decryptBytes(
  ciphertextBytes: Uint8Array,
  password: string,
  encryptionMeta: { salt: string; iv: string },
): Promise<Uint8Array> {
  const { salt, iv } = encryptionMeta
  const key = await deriveKey(password, salt)
  const ivBytes = Uint8Array.from(atob(iv), (c) => c.charCodeAt(0))
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: ivBytes },
    key,
    ciphertextBytes as BufferSource,
  )
  return new Uint8Array(plaintext as ArrayBuffer)
}

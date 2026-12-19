export const SLUG_BYTES = 16;
export const UPLOAD_TOKEN_BYTES = 32;
export const MAX_FILENAME_LENGTH = 255;
export const MAX_JSON_BYTES = 8192;
export const DEFAULT_MAX_FILE_SIZE_BYTES = 99_614_720; // 95 MiB, under Free/Pro 100 MB request cap
export const KDF_ITERATIONS = 600_000;
export const KV_EXPIRY_GRACE_SECONDS = 86_400;

const SLUG_RE = /^[A-Za-z0-9_-]{22}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export type ContentKind = "file" | "text";

export interface EncryptionMeta {
  salt: string;
  iv: string;
  algo: string;
  kdf: string;
  iterations: number;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function randomToken(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export function randomSlug(): string {
  return randomToken(SLUG_BYTES);
}

export function randomUploadToken(): string {
  return randomToken(UPLOAD_TOKEN_BYTES);
}

export function isValidSlug(slug: string): boolean {
  return SLUG_RE.test(slug);
}

export function isValidUploadToken(token: string): boolean {
  return TOKEN_RE.test(token);
}

export function decodeBase64(value: string): Uint8Array | null {
  if (!BASE64_RE.test(value) || value.length % 4 !== 0) return null;
  try {
    const bin = atob(value);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export function sanitizeFilename(name: string): string {
  const trimmed = name.replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = trimmed.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!cleaned || cleaned === "." || cleaned === "..") return "download.bin";
  return cleaned.slice(0, MAX_FILENAME_LENGTH);
}

export function contentDisposition(filename: string): string {
  const safe = sanitizeFilename(filename);
  const ascii = safe.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(safe)}`;
}

export function parseEncryptionMeta(input: unknown): EncryptionMeta | null {
  if (!input || typeof input !== "object") return null;
  const meta = input as Record<string, unknown>;
  if (typeof meta.salt !== "string" || typeof meta.iv !== "string") return null;
  if (meta.algo !== "AES-GCM-256") return null;
  if (meta.kdf !== "PBKDF2-SHA-256") return null;
  if (meta.iterations !== KDF_ITERATIONS) return null;
  const salt = decodeBase64(meta.salt);
  const iv = decodeBase64(meta.iv);
  if (!salt || salt.byteLength !== 16) return null;
  if (!iv || iv.byteLength !== 12) return null;
  return {
    salt: meta.salt,
    iv: meta.iv,
    algo: "AES-GCM-256",
    kdf: "PBKDF2-SHA-256",
    iterations: KDF_ITERATIONS,
  };
}

export async function sha256Bytes(value: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
}

export async function hashToken(token: string): Promise<string> {
  const digest = new Uint8Array(await sha256Bytes(token));
  return bytesToBase64Url(digest);
}

export async function tokensMatch(provided: string, expectedHash: string): Promise<boolean> {
  const providedHash = new Uint8Array(await sha256Bytes(provided));
  let expected: Uint8Array;
  try {
    const padded = expectedHash.replace(/-/g, "+").replace(/_/g, "/");
    const padLen = (4 - (padded.length % 4)) % 4;
    const bin = atob(padded + "=".repeat(padLen));
    expected = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) expected[i] = bin.charCodeAt(i);
  } catch {
    return false;
  }
  if (providedHash.byteLength !== expected.byteLength) {
    return false;
  }
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: ArrayBufferView, b: ArrayBufferView) => boolean;
  };
  if (typeof subtle.timingSafeEqual === "function") {
    return subtle.timingSafeEqual(providedHash, expected);
  }
  let diff = 0;
  for (let i = 0; i < providedHash.byteLength; i++) {
    diff |= providedHash[i] ^ expected[i];
  }
  return diff === 0;
}

export function parseAllowedOrigins(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function isLocalDevOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (
      (url.hostname === "localhost" || url.hostname === "127.0.0.1") &&
      (url.protocol === "http:" || url.protocol === "https:")
    );
  } catch {
    return false;
  }
}

export function resolveCorsOrigin(
  requestOrigin: string | null,
  allowed: string[],
): string | null {
  if (!requestOrigin) return null;
  if (allowed.includes(requestOrigin)) return requestOrigin;
  if (allowed.some(isLocalDevOrigin) && isLocalDevOrigin(requestOrigin)) {
    return requestOrigin;
  }
  return null;
}

export function clientIp(request: Request): string {
  return request.headers.get("cf-connecting-ip") || "local";
}

export function maxFileSizeBytes(raw: string | undefined): number {
  const parsed = Number(raw || String(DEFAULT_MAX_FILE_SIZE_BYTES));
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_MAX_FILE_SIZE_BYTES;
  return Math.min(parsed, DEFAULT_MAX_FILE_SIZE_BYTES);
}

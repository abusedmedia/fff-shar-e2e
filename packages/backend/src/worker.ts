import {
  DEFAULT_MAX_FILE_SIZE_BYTES,
  KV_EXPIRY_GRACE_SECONDS,
  MAX_FILENAME_LENGTH,
  MAX_JSON_BYTES,
  clientIp,
  contentDisposition,
  hashToken,
  isValidSlug,
  isValidUploadToken,
  maxFileSizeBytes,
  parseAllowedOrigins,
  parseEncryptionMeta,
  randomSlug,
  randomUploadToken,
  resolveCorsOrigin,
  sanitizeFilename,
  tokensMatch,
  type ContentKind,
  type EncryptionMeta,
} from "./security.ts";

export interface Env {
  LINKS_KV: KVNamespace;
  R2_BUCKET: R2Bucket;
  CREATE_LIMITER: RateLimit;
  UPLOAD_LIMITER: RateLimit;
  DOWNLOAD_LIMITER: RateLimit;
  MAX_FILE_SIZE_BYTES: string;
  DEFAULT_EXPIRY_SECONDS: string;
  ALLOWED_ORIGINS: string;
}

type Json = Record<string, unknown>;

interface CreateLinkRequest {
  filename: string;
  sizeBytes: number;
  expiresInSeconds?: number;
  contentKind?: ContentKind;
  encryption: EncryptionMeta;
}

interface LinkRecord {
  objectKey: string;
  createdAt: string;
  expiresAt: string;
  originalFilename: string;
  sizeBytes: number;
  contentKind: ContentKind;
  encryption: EncryptionMeta;
  uploadTokenHash: string;
  uploaded: boolean;
}

function jsonResponse(body: Json | Json[], init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...(init.headers || {}),
    },
  });
}

function parseUrl(request: Request) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  return { url, path };
}

function parseRecord(value: string): LinkRecord | null {
  try {
    const record = JSON.parse(value) as LinkRecord;
    if (!record || typeof record !== "object") return null;
    if (typeof record.objectKey !== "string" || typeof record.expiresAt !== "string") {
      return null;
    }
    return record;
  } catch {
    return null;
  }
}

async function enforceRateLimit(
  limiter: RateLimit | undefined,
  request: Request,
  route: string,
): Promise<Response | null> {
  if (!limiter) {
    return jsonResponse({ error: "Rate limiter unavailable" }, { status: 503 });
  }
  const { success } = await limiter.limit({ key: `${route}:${clientIp(request)}` });
  if (!success) {
    return jsonResponse({ error: "Rate limit exceeded" }, { status: 429 });
  }
  return null;
}

async function readJsonBody(request: Request): Promise<unknown | Response> {
  const lengthHeader = request.headers.get("content-length");
  if (lengthHeader) {
    const length = Number(lengthHeader);
    if (!Number.isFinite(length) || length <= 0 || length > MAX_JSON_BYTES) {
      return jsonResponse({ error: "JSON body too large" }, { status: 413 });
    }
  }
  const text = await request.text();
  if (text.length > MAX_JSON_BYTES) {
    return jsonResponse({ error: "JSON body too large" }, { status: 413 });
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, { status: 400 });
  }
}

async function deleteLink(env: Env, key: string, objectKey: string): Promise<void> {
  await Promise.allSettled([
    env.LINKS_KV.delete(key),
    env.R2_BUCKET.delete(objectKey),
  ]);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { path } = parseUrl(request);

    if (request.method === "OPTIONS") {
      return withCors(request, env, new Response(null, { status: 204 }));
    }

    if (path === "/" && request.method === "GET") {
      return withCors(
        request,
        env,
        jsonResponse({
          ok: true,
          service: "share2e",
        }),
      );
    }

    if (path === "/api/link" && request.method === "POST") {
      const limited = await enforceRateLimit(env.CREATE_LIMITER, request, "create");
      if (limited) return withCors(request, env, limited);
      return withCors(request, env, await handleCreateLink(request, env));
    }

    const uploadMatch = path.match(/^\/api\/upload\/([^/]+)$/);
    if (uploadMatch && request.method === "POST") {
      const limited = await enforceRateLimit(env.UPLOAD_LIMITER, request, "upload");
      if (limited) return withCors(request, env, limited);
      return withCors(request, env, await handleUpload(uploadMatch[1], request, env));
    }

    const downloadMatch = path.match(/^\/api\/download\/([^/]+)$/);
    if (downloadMatch && request.method === "GET") {
      const limited = await enforceRateLimit(env.DOWNLOAD_LIMITER, request, "download");
      if (limited) return withCors(request, env, limited);
      return withCors(request, env, await handleDownload(downloadMatch[1], env));
    }

    return withCors(request, env, new Response("Not found", { status: 404 }));
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(cleanupExpired(env));
  },
} satisfies ExportedHandler<Env>;

async function handleCreateLink(request: Request, env: Env): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (parsed instanceof Response) return parsed;
  const body = parsed as CreateLinkRequest;

  const maxSize = maxFileSizeBytes(env.MAX_FILE_SIZE_BYTES);
  if (!body || typeof body !== "object") {
    return jsonResponse({ error: "Invalid JSON" }, { status: 400 });
  }
  if (!body.filename || typeof body.filename !== "string") {
    return jsonResponse({ error: "filename required" }, { status: 400 });
  }
  if (body.filename.length > MAX_FILENAME_LENGTH) {
    return jsonResponse({ error: "filename too long" }, { status: 400 });
  }
  if (
    !Number.isInteger(body.sizeBytes) ||
    body.sizeBytes <= 0 ||
    body.sizeBytes > maxSize
  ) {
    return jsonResponse(
      { error: "sizeBytes invalid or exceeds MAX_FILE_SIZE_BYTES" },
      { status: 400 },
    );
  }

  const encryption = parseEncryptionMeta(body.encryption);
  if (!encryption) {
    return jsonResponse({ error: "encryption metadata invalid" }, { status: 400 });
  }

  const defaultExpiry = Number(env.DEFAULT_EXPIRY_SECONDS || "604800");
  let expiresInSeconds = defaultExpiry;
  if (body.expiresInSeconds !== undefined) {
    if (!Number.isInteger(body.expiresInSeconds) || body.expiresInSeconds <= 0) {
      return jsonResponse({ error: "expiresInSeconds invalid" }, { status: 400 });
    }
    expiresInSeconds = Math.min(body.expiresInSeconds, defaultExpiry);
  }
  if (expiresInSeconds < 60) expiresInSeconds = 60;

  const now = new Date();
  const expiresAt = new Date(now.getTime() + expiresInSeconds * 1000);
  const slug = randomSlug();
  const uploadToken = randomUploadToken();
  const objectKey = `obj/${slug}`;
  const contentKind: ContentKind = body.contentKind === "text" ? "text" : "file";

  const record: LinkRecord = {
    objectKey,
    createdAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
    originalFilename: sanitizeFilename(body.filename),
    sizeBytes: body.sizeBytes,
    contentKind,
    encryption,
    uploadTokenHash: await hashToken(uploadToken),
    uploaded: false,
  };

  await env.LINKS_KV.put(`link:${slug}`, JSON.stringify(record), {
    expiration: Math.floor(expiresAt.getTime() / 1000) + KV_EXPIRY_GRACE_SECONDS,
  });

  return jsonResponse({
    slug,
    uploadUrl: `/api/upload/${slug}`,
    uploadToken,
    expiresAt: record.expiresAt,
  });
}

async function handleDownload(slug: string, env: Env): Promise<Response> {
  if (!isValidSlug(slug)) {
    return jsonResponse({ error: "Link not found or expired" }, { status: 404 });
  }
  const key = `link:${slug}`;
  const value = await env.LINKS_KV.get(key);
  if (!value) {
    return jsonResponse({ error: "Link not found or expired" }, { status: 404 });
  }
  const record = parseRecord(value);
  if (!record) {
    await env.LINKS_KV.delete(key);
    return jsonResponse({ error: "Link not found or expired" }, { status: 404 });
  }
  const now = new Date();
  const expiresAt = new Date(record.expiresAt);
  if (now > expiresAt) {
    await deleteLink(env, key, record.objectKey);
    return jsonResponse({ error: "Link expired" }, { status: 410 });
  }
  if (!record.uploaded) {
    return jsonResponse({ error: "File not found" }, { status: 404 });
  }

  const object = await env.R2_BUCKET.get(record.objectKey);
  if (!object) {
    return jsonResponse({ error: "File not found" }, { status: 404 });
  }

  const headers = new Headers();
  headers.set("content-type", "application/octet-stream");
  headers.set("content-disposition", contentDisposition(record.originalFilename));
  headers.set("x-share2e-encryption-meta", JSON.stringify(record.encryption));
  headers.set("x-share2e-content-kind", record.contentKind === "text" ? "text" : "file");
  headers.set("x-content-type-options", "nosniff");

  return new Response(object.body, {
    status: 200,
    headers,
  });
}

async function handleUpload(slug: string, request: Request, env: Env): Promise<Response> {
  if (!isValidSlug(slug)) {
    return jsonResponse({ error: "Upload slot not found or expired" }, { status: 404 });
  }
  const token = request.headers.get("x-share2e-upload-token") || "";
  if (!isValidUploadToken(token)) {
    return jsonResponse({ error: "Upload token required" }, { status: 401 });
  }

  const key = `link:${slug}`;
  const value = await env.LINKS_KV.get(key);
  if (!value) {
    return jsonResponse({ error: "Upload slot not found or expired" }, { status: 404 });
  }
  const record = parseRecord(value);
  if (!record) {
    await env.LINKS_KV.delete(key);
    return jsonResponse({ error: "Upload slot not found or expired" }, { status: 404 });
  }
  const now = new Date();
  const expiresAt = new Date(record.expiresAt);
  if (now > expiresAt) {
    await deleteLink(env, key, record.objectKey);
    return jsonResponse({ error: "Upload slot expired" }, { status: 410 });
  }
  if (!(await tokensMatch(token, record.uploadTokenHash))) {
    return jsonResponse({ error: "Upload token invalid" }, { status: 401 });
  }
  if (record.uploaded) {
    return jsonResponse({ error: "Upload already completed" }, { status: 409 });
  }

  const existing = await env.R2_BUCKET.head(record.objectKey);
  if (existing) {
    return jsonResponse({ error: "Upload already completed" }, { status: 409 });
  }

  const maxSize = maxFileSizeBytes(env.MAX_FILE_SIZE_BYTES || String(DEFAULT_MAX_FILE_SIZE_BYTES));
  const lengthHeader = request.headers.get("content-length");
  if (!lengthHeader) {
    return jsonResponse({ error: "Content-Length required" }, { status: 411 });
  }
  const contentLength = Number(lengthHeader);
  if (
    !Number.isInteger(contentLength) ||
    contentLength <= 0 ||
    contentLength > maxSize ||
    contentLength !== record.sizeBytes
  ) {
    return jsonResponse({ error: "Encrypted payload size invalid" }, { status: 400 });
  }
  if (!request.body) {
    return jsonResponse({ error: "Encrypted payload size invalid" }, { status: 400 });
  }

  const stored = await env.R2_BUCKET.put(record.objectKey, request.body, {
    onlyIf: { etagDoesNotMatch: "*" },
  });
  if (!stored) {
    return jsonResponse({ error: "Upload already completed" }, { status: 409 });
  }
  if (stored.size !== record.sizeBytes) {
    await env.R2_BUCKET.delete(record.objectKey);
    return jsonResponse({ error: "Encrypted payload size invalid" }, { status: 400 });
  }

  record.uploaded = true;
  await env.LINKS_KV.put(key, JSON.stringify(record), {
    expiration: Math.floor(expiresAt.getTime() / 1000) + KV_EXPIRY_GRACE_SECONDS,
  });

  return jsonResponse({ ok: true });
}

async function cleanupExpired(env: Env): Promise<void> {
  const now = new Date();
  let cursor: string | undefined;
  do {
    const page = await env.LINKS_KV.list({ prefix: "link:", cursor, limit: 1000 });
    for (const entry of page.keys) {
      const value = await env.LINKS_KV.get(entry.name);
      if (!value) continue;
      const record = parseRecord(value);
      if (!record) {
        await env.LINKS_KV.delete(entry.name);
        continue;
      }
      if (new Date(record.expiresAt) <= now) {
        await deleteLink(env, entry.name, record.objectKey);
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  let r2Cursor: string | undefined;
  do {
    const listed = await env.R2_BUCKET.list({ prefix: "obj/", cursor: r2Cursor });
    for (const object of listed.objects) {
      const slug = object.key.slice("obj/".length);
      if (!isValidSlug(slug)) {
        await env.R2_BUCKET.delete(object.key);
        continue;
      }
      const value = await env.LINKS_KV.get(`link:${slug}`);
      if (!value) {
        await env.R2_BUCKET.delete(object.key);
      }
    }
    r2Cursor = listed.truncated ? listed.cursor : undefined;
  } while (r2Cursor);
}

function withCors(request: Request, env: Env, response: Response): Response {
  const headers = new Headers(response.headers);
  const origin = resolveCorsOrigin(
    request.headers.get("Origin"),
    parseAllowedOrigins(env.ALLOWED_ORIGINS),
  );
  if (origin) {
    headers.set("access-control-allow-origin", origin);
    headers.set("vary", "Origin");
  }
  headers.set("access-control-allow-methods", "GET,POST,OPTIONS");
  headers.set(
    "access-control-allow-headers",
    "content-type,x-share2e-upload-token",
  );
  headers.set(
    "access-control-expose-headers",
    "content-disposition,x-share2e-encryption-meta,x-share2e-content-kind",
  );
  headers.set("x-content-type-options", "nosniff");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

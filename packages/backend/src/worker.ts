export interface Env {
  LINKS_KV: KVNamespace;
  R2_BUCKET: any; // Placeholder type for R2; adjust to real Cloudflare binding when deploying
  MAX_FILE_SIZE_BYTES: string;
  DEFAULT_EXPIRY_SECONDS: string;
}

type Json = Record<string, unknown>;

type ContentKind = "file" | "text";

interface CreateLinkRequest {
  filename: string;
  sizeBytes: number;
  expiresInSeconds?: number;
  contentKind?: ContentKind;
  encryption: {
    salt: string;
    iv: string;
    algo: string;
  };
}

interface LinkRecord {
  objectKey: string;
  createdAt: string;
  expiresAt: string;
  originalFilename: string;
  sizeBytes: number;
  contentKind: ContentKind;
  encryption: {
    salt: string;
    iv: string;
    algo: string;
  };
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

function randomSlug(length = 8): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  const array = new Uint8Array(length);
  crypto.getRandomValues(array);
  for (let i = 0; i < length; i++) {
    out += chars[array[i] % chars.length];
  }
  return out;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { path } = parseUrl(request);

    // CORS preflight
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET,POST,OPTIONS",
          "access-control-allow-headers": "content-type",
        },
      });
    }

    // Simple health endpoint at root
    if (path === "/" && request.method === "GET") {
      return withCors(
        jsonResponse({
          ok: true,
          service: "share2e",
        }),
      );
    }

    if (path === "/api/link" && request.method === "POST") {
      return withCors(await this.handleCreateLink(request, env));
    }

    if (path.startsWith("/api/upload/") && request.method === "POST") {
      const slug = path.split("/").pop()!;
      return withCors(await this.handleUpload(slug, request, env));
    }

    if (path.startsWith("/api/download/") && request.method === "GET") {
      const slug = path.split("/").pop()!;
      return withCors(await this.handleDownload(slug, env));
    }

    // Fallback: 404
    return withCors(new Response("Not found", { status: 404 }));
  },

  async handleCreateLink(request: Request, env: Env): Promise<Response> {
    let body: CreateLinkRequest;
    try {
      body = (await request.json()) as CreateLinkRequest;
    } catch {
      return jsonResponse({ error: "Invalid JSON" }, { status: 400 });
    }

    const maxSize = Number(env.MAX_FILE_SIZE_BYTES || "536870912");
    if (!body.filename || typeof body.filename !== "string") {
      return jsonResponse({ error: "filename required" }, { status: 400 });
    }
    if (!Number.isFinite(body.sizeBytes) || body.sizeBytes <= 0 || body.sizeBytes > maxSize) {
      return jsonResponse(
        { error: "sizeBytes invalid or exceeds MAX_FILE_SIZE_BYTES" },
        { status: 400 },
      );
    }
    if (
      !body.encryption ||
      typeof body.encryption.salt !== "string" ||
      typeof body.encryption.iv !== "string" ||
      typeof body.encryption.algo !== "string"
    ) {
      return jsonResponse({ error: "encryption metadata missing" }, { status: 400 });
    }

    const defaultExpiry = Number(env.DEFAULT_EXPIRY_SECONDS || "604800");
    const expiresInSeconds =
      typeof body.expiresInSeconds === "number" && body.expiresInSeconds > 0
        ? Math.min(body.expiresInSeconds, defaultExpiry)
        : defaultExpiry;

    const now = new Date();
    const expiresAt = new Date(now.getTime() + expiresInSeconds * 1000);

    const slug = randomSlug(10);
    const objectKey = `obj/${slug}`;

    const contentKind: ContentKind = body.contentKind === "text" ? "text" : "file";

    const record: LinkRecord = {
      objectKey,
      createdAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
      originalFilename: body.filename,
      sizeBytes: body.sizeBytes,
      contentKind,
      encryption: body.encryption,
    };

    await env.LINKS_KV.put(`link:${slug}`, JSON.stringify(record), {
      expiration: Math.floor(expiresAt.getTime() / 1000),
    });

    return jsonResponse({
      slug,
      uploadUrl: `/api/upload/${slug}`,
      expiresAt: record.expiresAt,
      objectKey,
    });
  },

  async handleDownload(slug: string, env: Env): Promise<Response> {
    const key = `link:${slug}`;
    const value = await env.LINKS_KV.get(key);
    if (!value) {
      return jsonResponse({ error: "Link not found or expired" }, { status: 404 });
    }
    const record = JSON.parse(value) as LinkRecord;
    const now = new Date();
    const expiresAt = new Date(record.expiresAt);
    if (now > expiresAt) {
      // Lazy cleanup
      await Promise.allSettled([
        env.LINKS_KV.delete(key),
        env.R2_BUCKET.delete(record.objectKey).catch(() => {}),
      ]);
      return jsonResponse({ error: "Link expired" }, { status: 410 });
    }

    const object = await env.R2_BUCKET.get(record.objectKey);
    if (!object) {
      return jsonResponse({ error: "File not found" }, { status: 404 });
    }

    // Stream encrypted bytes back; client handles decryption
    const headers = new Headers();
    headers.set("content-type", "application/octet-stream");
    headers.set(
      "content-disposition",
      `attachment; filename="${encodeURIComponent(record.originalFilename)}"`,
    );
    headers.set("x-share2e-encryption-meta", JSON.stringify(record.encryption));
    headers.set("x-share2e-content-kind", record.contentKind === "text" ? "text" : "file");

    return new Response(object.body, {
      status: 200,
      headers,
    });
  },

  async handleUpload(slug: string, request: Request, env: Env): Promise<Response> {
    const key = `link:${slug}`;
    const value = await env.LINKS_KV.get(key);
    if (!value) {
      return jsonResponse({ error: "Upload slot not found or expired" }, { status: 404 });
    }
    const record = JSON.parse(value) as LinkRecord;
    const now = new Date();
    const expiresAt = new Date(record.expiresAt);
    if (now > expiresAt) {
      await env.LINKS_KV.delete(key);
      return jsonResponse({ error: "Upload slot expired" }, { status: 410 });
    }

    const maxSize = Number(env.MAX_FILE_SIZE_BYTES || "536870912");
    const body = await request.arrayBuffer();
    if (body.byteLength <= 0 || body.byteLength > maxSize) {
      return jsonResponse({ error: "Encrypted payload size invalid" }, { status: 400 });
    }

    await env.R2_BUCKET.put(record.objectKey, body);

    return jsonResponse({ ok: true });
  },

  // Scheduled event to clean up expired KV and R2 objects
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    const now = new Date();
    const tasks: Promise<unknown>[] = [];
    for await (const { name, value } of env.LINKS_KV.list<{ value: string }>({
      prefix: "link:",
    }) as any) {
      try {
        const record = JSON.parse((value as any) ?? "{}") as LinkRecord;
        if (!record.expiresAt) continue;
        const expiresAt = new Date(record.expiresAt);
        if (expiresAt <= now) {
          tasks.push(env.LINKS_KV.delete(name));
          tasks.push(env.R2_BUCKET.delete(record.objectKey).catch(() => {}));
        }
      } catch {
        // ignore malformed records
      }
    }
    if (tasks.length > 0) {
      ctx.waitUntil(Promise.allSettled(tasks));
    }
  },
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", "*");
  headers.set("access-control-allow-methods", "GET,POST,OPTIONS");
  headers.set("access-control-allow-headers", "content-type");
  headers.set(
    "access-control-expose-headers",
    "content-disposition,x-share2e-encryption-meta,x-share2e-content-kind",
  );
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}



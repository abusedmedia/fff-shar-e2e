import assert from "node:assert/strict";
import { describe, it } from "node:test";
import worker from "./worker.ts";

type Store = Map<string, string>;
type Objects = Map<string, Uint8Array>;

function bytesToStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function readStream(stream: ReadableStream | null): Promise<Uint8Array> {
  if (!stream) return new Uint8Array();
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function createEnv() {
  const kv: Store = new Map();
  const r2: Objects = new Map();
  const limiter = { limit: async () => ({ success: true }) };
  return {
    kv,
    r2,
    env: {
      LINKS_KV: {
        async get(key: string) {
          return kv.get(key) ?? null;
        },
        async put(key: string, value: string) {
          kv.set(key, value);
        },
        async delete(key: string) {
          kv.delete(key);
        },
        async list({ prefix }: { prefix?: string }) {
          const keys = [...kv.keys()]
            .filter((name) => !prefix || name.startsWith(prefix))
            .map((name) => ({ name }));
          return { keys, list_complete: true, cursor: "" };
        },
      },
      R2_BUCKET: {
        async head(key: string) {
          const value = r2.get(key);
          return value ? { size: value.byteLength } : null;
        },
        async get(key: string) {
          const value = r2.get(key);
          if (!value) return null;
          return { body: bytesToStream(value), size: value.byteLength };
        },
        async put(
          key: string,
          value: ReadableStream | ArrayBuffer | Uint8Array,
          options?: { onlyIf?: { etagDoesNotMatch?: string } },
        ) {
          if (options?.onlyIf?.etagDoesNotMatch === "*" && r2.has(key)) return null;
          const bytes =
            value instanceof Uint8Array
              ? value
              : value instanceof ArrayBuffer
                ? new Uint8Array(value)
                : await readStream(value);
          r2.set(key, bytes);
          return { size: bytes.byteLength };
        },
        async delete(key: string) {
          r2.delete(key);
        },
        async list({ prefix }: { prefix?: string }) {
          const objects = [...r2.keys()]
            .filter((key) => !prefix || key.startsWith(prefix))
            .map((key) => ({ key }));
          return { objects, truncated: false, delimitedPrefixes: [] };
        },
      },
      CREATE_LIMITER: limiter,
      UPLOAD_LIMITER: limiter,
      DOWNLOAD_LIMITER: limiter,
      MAX_FILE_SIZE_BYTES: "99614720",
      DEFAULT_EXPIRY_SECONDS: "604800",
      ALLOWED_ORIGINS: "http://localhost:5173",
    },
  };
}

function encryptionMeta() {
  return {
    salt: Buffer.alloc(16, 7).toString("base64"),
    iv: Buffer.alloc(12, 9).toString("base64"),
    algo: "AES-GCM-256",
    kdf: "PBKDF2-SHA-256",
    iterations: 600000,
  };
}

async function createLink(env: ReturnType<typeof createEnv>["env"], sizeBytes: number) {
  const resp = await worker.fetch(
    new Request("https://api.example/api/link", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: "secret-name.txt",
        sizeBytes,
        contentKind: "file",
        encryption: encryptionMeta(),
      }),
    }),
    env as never,
  );
  assert.equal(resp.status, 200);
  return (await resp.json()) as {
    slug: string;
    uploadUrl: string;
    uploadToken: string;
    objectKey?: string;
  };
}

describe("worker security controls", () => {
  it("does not return the internal object key", async () => {
    const { env } = createEnv();
    const created = await createLink(env, 4);
    assert.equal(created.objectKey, undefined);
    assert.equal(typeof created.uploadToken, "string");
  });

  it("rejects oversized create requests", async () => {
    const { env } = createEnv();
    const resp = await worker.fetch(
      new Request("https://api.example/api/link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          filename: "file",
          sizeBytes: 99614721,
          encryption: encryptionMeta(),
        }),
      }),
      env as never,
    );
    assert.equal(resp.status, 400);
  });

  it("requires the upload token and rejects a second upload", async () => {
    const { env, r2 } = createEnv();
    const created = await createLink(env, 4);
    const body = new Uint8Array([1, 2, 3, 4]);

    const missing = await worker.fetch(
      new Request(`https://api.example${created.uploadUrl}`, {
        method: "POST",
        headers: { "content-length": "4" },
        body,
      }),
      env as never,
    );
    assert.equal(missing.status, 401);

    const first = await worker.fetch(
      new Request(`https://api.example${created.uploadUrl}`, {
        method: "POST",
        headers: {
          "content-length": "4",
          "x-share2e-upload-token": created.uploadToken,
        },
        body,
      }),
      env as never,
    );
    assert.equal(first.status, 200);
    assert.equal(r2.get(`obj/${created.slug}`)?.byteLength, 4);

    const second = await worker.fetch(
      new Request(`https://api.example${created.uploadUrl}`, {
        method: "POST",
        headers: {
          "content-length": "4",
          "x-share2e-upload-token": created.uploadToken,
        },
        body: new Uint8Array([9, 9, 9, 9]),
      }),
      env as never,
    );
    assert.equal(second.status, 409);
    assert.deepEqual(r2.get(`obj/${created.slug}`), body);
  });

  it("rejects uploads without Content-Length", async () => {
    const { env } = createEnv();
    const created = await createLink(env, 4);
    const resp = await worker.fetch(
      new Request(`https://api.example${created.uploadUrl}`, {
        method: "POST",
        headers: { "x-share2e-upload-token": created.uploadToken },
        body: new Uint8Array([1, 2, 3, 4]),
      }),
      env as never,
    );
    assert.equal(resp.status, 411);
  });

  it("encodes download filenames and deletes expired objects", async () => {
    const { env, kv, r2 } = createEnv();
    const created = await createLink(env, 4);
    await worker.fetch(
      new Request(`https://api.example${created.uploadUrl}`, {
        method: "POST",
        headers: {
          "content-length": "4",
          "x-share2e-upload-token": created.uploadToken,
        },
        body: new Uint8Array([1, 2, 3, 4]),
      }),
      env as never,
    );

    const download = await worker.fetch(
      new Request(`https://api.example/api/download/${created.slug}`),
      env as never,
    );
    assert.equal(download.status, 200);
    const disposition = download.headers.get("content-disposition") || "";
    assert.match(disposition, /filename\*=UTF-8''/);

    const record = JSON.parse(kv.get(`link:${created.slug}`) || "{}") as {
      expiresAt: string;
      objectKey: string;
    };
    record.expiresAt = new Date(Date.now() - 1000).toISOString();
    kv.set(`link:${created.slug}`, JSON.stringify(record));

    const expired = await worker.fetch(
      new Request(`https://api.example/api/download/${created.slug}`),
      env as never,
    );
    assert.equal(expired.status, 410);
    assert.equal(r2.has(`obj/${created.slug}`), false);
  });
});

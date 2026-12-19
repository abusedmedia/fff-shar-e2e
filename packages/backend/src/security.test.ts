import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  contentDisposition,
  hashToken,
  isValidSlug,
  parseEncryptionMeta,
  randomSlug,
  randomUploadToken,
  sanitizeFilename,
  tokensMatch,
} from "./security.ts";

describe("security helpers", () => {
  it("issues 128-bit URL-safe slugs", () => {
    const slug = randomSlug();
    assert.equal(isValidSlug(slug), true);
    assert.equal(slug.length, 22);
  });

  it("rejects short or unsafe slugs", () => {
    assert.equal(isValidSlug("abc123"), false);
    assert.equal(isValidSlug("../etc/passwd"), false);
  });

  it("strips path components from filenames", () => {
    assert.equal(sanitizeFilename("../../etc/passwd"), "passwd");
    assert.equal(sanitizeFilename(".."), "download.bin");
  });

  it("encodes Content-Disposition without raw quotes", () => {
    const header = contentDisposition('report "final".txt');
    assert.match(header, /^attachment; filename="/);
    assert.equal(header.includes('filename="report "final".txt"'), false);
  });

  it("accepts only the current encryption contract", () => {
    const salt = Buffer.alloc(16, 1).toString("base64");
    const iv = Buffer.alloc(12, 2).toString("base64");
    assert.ok(
      parseEncryptionMeta({
        salt,
        iv,
        algo: "AES-GCM-256",
        kdf: "PBKDF2-SHA-256",
        iterations: 600000,
      }),
    );
    assert.equal(
      parseEncryptionMeta({
        salt,
        iv,
        algo: "AES-GCM-256",
        kdf: "PBKDF2-SHA-256",
        iterations: 210000,
      }),
      null,
    );
  });

  it("compares upload tokens in hashed form", async () => {
    const token = randomUploadToken();
    const hash = await hashToken(token);
    assert.equal(await tokensMatch(token, hash), true);
    assert.equal(await tokensMatch(randomUploadToken(), hash), false);
  });
});

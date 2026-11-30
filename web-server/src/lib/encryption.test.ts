import crypto from "crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decrypt,
  encrypt,
  isEncrypted,
  isGcmEncrypted,
  isLegacyCbcEncrypted,
} from "./encryption";

describe("encryption (BG-043: AES-256-GCM)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("encrypts and decrypts with AES-256-GCM format", () => {
    const plaintext = "my-secret-api-key-12345";
    const ciphertext = encrypt(plaintext);

    expect(isGcmEncrypted(ciphertext)).toBe(true);
    expect(isLegacyCbcEncrypted(ciphertext)).toBe(false);
    expect(isEncrypted(ciphertext)).toBe(true);
    expect(decrypt(ciphertext)).toBe(plaintext);
  });

  it("produces unique ciphertexts for the same plaintext (random IV)", () => {
    const a = encrypt("same-secret");
    const b = encrypt("same-secret");
    expect(a).not.toBe(b);
    expect(decrypt(a)).toBe("same-secret");
    expect(decrypt(b)).toBe("same-secret");
  });

  it("rejects tampered GCM ciphertext or auth tag", () => {
    const ciphertext = encrypt("sensitive-value");
    const parts = ciphertext.split(":");
    // Flip a hex character in the ciphertext
    const flipped =
      (parts[3][0] === "a" ? "b" : "a") + parts[3].slice(1);
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:${flipped}`;

    expect(() => decrypt(tampered)).toThrow();
  });

  it("still decrypts legacy AES-256-CBC payloads for seamless migration", () => {
    const secret = "legacy-test-secret";
    const key = crypto.createHash("sha256").update(secret).digest();
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv("aes-256-cbc", key, iv);
    let legacyHex = cipher.update("old-api-key", "utf8", "hex");
    legacyHex += cipher.final("hex");
    const legacyPayload = `${iv.toString("hex")}:${legacyHex}`;

    expect(isLegacyCbcEncrypted(legacyPayload)).toBe(true);
    expect(isGcmEncrypted(legacyPayload)).toBe(false);
    expect(isEncrypted(legacyPayload)).toBe(true);
    expect(decrypt(legacyPayload, secret)).toBe("old-api-key");
  });

  it("throws on invalid encrypted format", () => {
    expect(() => decrypt("not-encrypted")).toThrow(/Invalid encrypted data format/);
    expect(() => decrypt("a:b:c")).toThrow(/Invalid encrypted data format/);
  });

  it("refuses to load in production without ENCRYPTION_KEY", async () => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ENCRYPTION_KEY", "");

    await expect(import("./encryption")).rejects.toThrow(/ENCRYPTION_KEY must be set in production/);
  });
});

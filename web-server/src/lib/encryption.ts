import crypto from 'crypto';
import { requiredSecret } from './secrets';

const ENCRYPTION_KEY = requiredSecret(
  'ENCRYPTION_KEY',
  'default-unsafe-key-change-in-production',
);

const GCM_PREFIX = 'gcm';
const GCM_IV_LENGTH = 12;
const GCM_AUTH_TAG_LENGTH = 16;

function deriveKey(secret: string): Buffer {
  return crypto.createHash('sha256').update(secret).digest();
}

/**
 * Returns true if the value matches the authenticated AES-256-GCM format
 * (`gcm:<24-hex-iv>:<32-hex-tag>:<hex-ciphertext>`).
 */
export function isGcmEncrypted(value: string): boolean {
  return /^gcm:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]*$/i.test(value);
}

/**
 * Returns true if the value matches the legacy AES-256-CBC format
 * (`<32-hex-iv>:<hex-ciphertext>`).
 */
export function isLegacyCbcEncrypted(value: string): boolean {
  return /^[0-9a-f]{32}:[0-9a-f]+$/i.test(value);
}

/**
 * Returns true if the value is encrypted in either GCM or legacy CBC format.
 */
export function isEncrypted(value: string): boolean {
  return isGcmEncrypted(value) || isLegacyCbcEncrypted(value);
}

/**
 * Encrypt sensitive data (API keys, secrets, tokens) using AES-256-GCM.
 * Returns `gcm:<iv_hex>:<auth_tag_hex>:<ciphertext_hex>`.
 */
export function encrypt(text: string, secret: string = ENCRYPTION_KEY): string {
  const key = deriveKey(secret);
  const iv = crypto.randomBytes(GCM_IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, {
    authTagLength: GCM_AUTH_TAG_LENGTH,
  });

  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');

  return `${GCM_PREFIX}:${iv.toString('hex')}:${authTag}:${encrypted}`;
}

/**
 * Decrypt sensitive data.
 * Supports both authenticated AES-256-GCM (`gcm:iv:tag:ciphertext`) and
 * legacy AES-256-CBC (`iv:ciphertext`) payloads for seamless migration.
 */
export function decrypt(
  encryptedData: string,
  secret: string = ENCRYPTION_KEY,
): string {
  const key = deriveKey(secret);
  const parts = encryptedData.split(':');

  if (parts.length === 4 && parts[0] === GCM_PREFIX) {
    const iv = Buffer.from(parts[1], 'hex');
    const authTag = Buffer.from(parts[2], 'hex');
    const encrypted = parts[3];

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, {
      authTagLength: GCM_AUTH_TAG_LENGTH,
    });
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(encrypted, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  }

  if (parts.length === 2) {
    const iv = Buffer.from(parts[0], 'hex');
    const encrypted = parts[1];

    const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
    let decrypted = decipher.update(encrypted, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  }

  throw new Error('Invalid encrypted data format');
}

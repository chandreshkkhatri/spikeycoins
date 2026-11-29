import crypto from 'crypto';

const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || 'default-unsafe-key-change-in-production';

// Deliberately NOT a hard failure (unlike JWT_SECRET/SESSION_SECRET): if production has been
// running on the fallback, stored API keys are encrypted with it, and refusing to start or
// switching keys would make them undecryptable. Rotating needs a re-encryption migration (TA-072).
if (process.env.NODE_ENV === 'production' && !process.env.ENCRYPTION_KEY) {
  console.error(
    '[SECURITY] ENCRYPTION_KEY is not set in production: stored broker API keys are encrypted ' +
      'with a key that is committed in the source. Set ENCRYPTION_KEY and re-encrypt existing keys.',
  );
}
const IV_LENGTH = 16;

/**
 * Encrypt sensitive data (API keys, secrets, tokens)
 * Returns base64 encoded: iv:encrypted_data
 */
export function encrypt(text: string): string {
  const key = crypto.createHash('sha256').update(ENCRYPTION_KEY).digest();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  
  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  
  return `${iv.toString('hex')}:${encrypted}`;
}

/**
 * Decrypt sensitive data
 * Expects base64 encoded: iv:encrypted_data
 */
export function decrypt(encryptedData: string): string {
  const key = crypto.createHash('sha256').update(ENCRYPTION_KEY).digest();
  const parts = encryptedData.split(':');
  
  if (parts.length !== 2) {
    throw new Error('Invalid encrypted data format');
  }
  
  const iv = Buffer.from(parts[0], 'hex');
  const encrypted = parts[1];
  
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
  let decrypted = decipher.update(encrypted, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  
  return decrypted;
}

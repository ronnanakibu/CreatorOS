import crypto from 'node:crypto';
import type { EncryptedTokenEnvelope } from '../../shared/domain';

const KEY_VERSION = 1;

// Derive a 32-byte encryption key from TOKEN_ENCRYPTION_KEY (preferred) or SESSION_SECRET,
// falling back to a process-scoped ephemeral key when neither env secret is set in local dev.
let cachedKey: Buffer | null = null;

function getMasterKey(): Buffer {
  if (cachedKey) return cachedKey;
  const raw = process.env.TOKEN_ENCRYPTION_KEY || process.env.SESSION_SECRET;
  if (raw && raw.length >= 16) {
    cachedKey = crypto.createHash('sha256').update(`creator-os:token-key:v${KEY_VERSION}:${raw}`).digest();
    return cachedKey;
  }
  cachedKey = crypto.randomBytes(32);
  return cachedKey;
}

export function isPersistentEncryptionKeyConfigured(): boolean {
  return Boolean(
    (process.env.TOKEN_ENCRYPTION_KEY && process.env.TOKEN_ENCRYPTION_KEY.length >= 16) ||
      (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16)
  );
}

/**
 * Encrypts sensitive OAuth access/refresh tokens at rest using AES-256-GCM authenticated encryption.
 * Plaintext tokens are never persisted or logged.
 */
export function encryptSecretToken(plaintext: string): EncryptedTokenEnvelope {
  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    algorithm: 'aes-256-gcm',
    iv: iv.toString('base64url'),
    authTag: authTag.toString('base64url'),
    ciphertext: encrypted.toString('base64url'),
    keyVersion: KEY_VERSION,
  };
}

export function decryptSecretToken(envelope: EncryptedTokenEnvelope): string {
  if (envelope.algorithm !== 'aes-256-gcm') {
    throw new Error('Unsupported token encryption algorithm.');
  }
  const key = getMasterKey();
  const iv = Buffer.from(envelope.iv, 'base64url');
  const authTag = Buffer.from(envelope.authTag, 'base64url');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

export function generateOAuthStateNonce(): string {
  return crypto.randomBytes(24).toString('base64url');
}

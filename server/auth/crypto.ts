import crypto from 'node:crypto';
import type { EncryptedTokenEnvelope } from '../../shared/domain';

interface KeyringState {
  activeVersion: number;
  keys: Map<number, Buffer>;
  isEphemeral: boolean;
}

let cachedKeyring: KeyringState | null = null;
let ephemeralDevKey: Buffer | null = null;

function deriveAes256Key(version: number, secret: string): Buffer {
  return crypto
    .createHash('sha256')
    .update(`creator-os:token-key:v${version}:${secret}`)
    .digest();
}

function parseKeyringFromEnv(env: NodeJS.ProcessEnv = process.env): KeyringState {
  const keys = new Map<number, Buffer>();

  // 1. Multi-version keyring via TOKEN_ENCRYPTION_KEYS (JSON {"1":"...","2":"..."} or "1:secret1,2:secret2")
  const rawKeyring = env.TOKEN_ENCRYPTION_KEYS?.trim();
  if (rawKeyring) {
    if (rawKeyring.startsWith('{')) {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(rawKeyring) as Record<string, unknown>;
      } catch {
        throw new Error('TOKEN_ENCRYPTION_KEYS must be valid JSON or comma-separated version:secret pairs.');
      }
      for (const [k, v] of Object.entries(parsed)) {
        const version = Number(k);
        if (!Number.isInteger(version) || version < 1) {
          throw new Error(`Invalid key version "${k}" in TOKEN_ENCRYPTION_KEYS.`);
        }
        if (typeof v !== 'string' || v.length < 16) {
          throw new Error(`Key version ${version} in TOKEN_ENCRYPTION_KEYS must be at least 16 characters.`);
        }
        keys.set(version, deriveAes256Key(version, v));
      }
    } else {
      for (const pair of rawKeyring.split(',')) {
        const trimmed = pair.trim();
        if (!trimmed) continue;
        const idx = trimmed.indexOf(':');
        if (idx === -1) {
          throw new Error('TOKEN_ENCRYPTION_KEYS entries must follow "version:secret" format.');
        }
        const version = Number(trimmed.slice(0, idx).trim());
        const secret = trimmed.slice(idx + 1).trim();
        if (!Number.isInteger(version) || version < 1 || secret.length < 16) {
          throw new Error('Invalid entry in TOKEN_ENCRYPTION_KEYS (version >= 1 and secret >= 16 chars required).');
        }
        keys.set(version, deriveAes256Key(version, secret));
      }
    }
  }

  // 2. Single primary key via TOKEN_ENCRYPTION_KEY (version 1 if not already present)
  const primarySecret = env.TOKEN_ENCRYPTION_KEY?.trim();
  if (primarySecret && primarySecret.length >= 16 && !keys.has(1)) {
    keys.set(1, deriveAes256Key(1, primarySecret));
  }

  // 3. Explicit active version override
  const requestedActive = env.TOKEN_ENCRYPTION_KEY_VERSION
    ? Number(env.TOKEN_ENCRYPTION_KEY_VERSION)
    : null;

  if (keys.size > 0) {
    const sortedVersions = Array.from(keys.keys()).sort((a, b) => a - b);
    const activeVersion =
      requestedActive && keys.has(requestedActive)
        ? requestedActive
        : sortedVersions[sortedVersions.length - 1];
    if (requestedActive !== null && !keys.has(requestedActive)) {
      throw new Error(`TOKEN_ENCRYPTION_KEY_VERSION=${requestedActive} is not present in configured keyring.`);
    }
    return { activeVersion, keys, isEphemeral: false };
  }

  // 4. Production fail-closed guard (SEC-06): NEVER use ephemeral keys or SESSION_SECRET fallback silently in production
  if (env.NODE_ENV === 'production') {
    throw new Error(
      'FATAL SECURITY CONFIG: TOKEN_ENCRYPTION_KEY (or TOKEN_ENCRYPTION_KEYS) with >= 16 characters is required in production.'
    );
  }

  // 5. Dev/test fallback: SESSION_SECRET or process-scoped ephemeral key
  const devFallback = env.SESSION_SECRET?.trim();
  if (devFallback && devFallback.length >= 16) {
    keys.set(1, deriveAes256Key(1, devFallback));
    return { activeVersion: 1, keys, isEphemeral: false };
  }

  if (!ephemeralDevKey) {
    ephemeralDevKey = crypto.randomBytes(32);
  }
  keys.set(1, ephemeralDevKey);
  return { activeVersion: 1, keys, isEphemeral: true };
}

function getKeyring(): KeyringState {
  if (!cachedKeyring) {
    cachedKeyring = parseKeyringFromEnv(process.env);
  }
  return cachedKeyring;
}

export function resetCryptoKeyCacheForTests(): void {
  cachedKeyring = null;
}

export function getActiveTokenKeyVersion(): number {
  return getKeyring().activeVersion;
}

export function isPersistentEncryptionKeyConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    if (env.TOKEN_ENCRYPTION_KEYS?.trim()) {
      const parsed = parseKeyringFromEnv(env);
      return !parsed.isEphemeral && parsed.keys.size > 0;
    }
    return Boolean(env.TOKEN_ENCRYPTION_KEY && env.TOKEN_ENCRYPTION_KEY.trim().length >= 16);
  } catch {
    return false;
  }
}

/**
 * Encrypts sensitive OAuth access/refresh tokens at rest using AES-256-GCM authenticated encryption.
 * Supports versioned key rotation via `keyVersion`.
 * Plaintext tokens are never persisted or logged.
 */
export function encryptSecretToken(plaintext: string): EncryptedTokenEnvelope {
  const keyring = getKeyring();
  const key = keyring.keys.get(keyring.activeVersion);
  if (!key) {
    throw new Error(`Active token encryption key version ${keyring.activeVersion} is unavailable.`);
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    algorithm: 'aes-256-gcm',
    iv: iv.toString('base64url'),
    authTag: authTag.toString('base64url'),
    ciphertext: encrypted.toString('base64url'),
    keyVersion: keyring.activeVersion,
  };
}

export function decryptSecretToken(envelope: EncryptedTokenEnvelope): string {
  if (envelope.algorithm !== 'aes-256-gcm') {
    throw new Error('Unsupported token encryption algorithm.');
  }
  const keyring = getKeyring();
  const version = Number(envelope.keyVersion || 1);
  const key = keyring.keys.get(version);
  if (!key) {
    throw new Error(`Token decryption key version ${version} is not configured in keyring.`);
  }
  const iv = Buffer.from(envelope.iv, 'base64url');
  const authTag = Buffer.from(envelope.authTag, 'base64url');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

export function reencryptSecretToken(envelope: EncryptedTokenEnvelope): {
  envelope: EncryptedTokenEnvelope;
  rotated: boolean;
} {
  const keyring = getKeyring();
  if (envelope.keyVersion === keyring.activeVersion) {
    return { envelope, rotated: false };
  }
  const plaintext = decryptSecretToken(envelope);
  return {
    envelope: encryptSecretToken(plaintext),
    rotated: true,
  };
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

export function generateOAuthStateNonce(): string {
  return crypto.randomBytes(24).toString('base64url');
}

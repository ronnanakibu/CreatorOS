import crypto from 'node:crypto';
import type { Request, Response } from 'express';

export const SESSION_COOKIE_NAME = 'creator_os_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days durable session

// Read server-side signing secret from env or generate ephemeral 32-byte key in memory.
const SIGNING_KEY =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
    ? process.env.SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

export function hashPassword(password: string): { hash: string; salt: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash: derived, salt };
}

export function verifyPassword(password: string, hash: string, salt: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64);
  const stored = Buffer.from(hash, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export interface SessionTokenPayload {
  sid: string;
  sub: string;
  email: string;
  isDemoSession: boolean;
  iat: number;
  exp: number;
}

function base64UrlEncode(input: string): string {
  return Buffer.from(input, 'utf8').toString('base64url');
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf8');
}

function signHmac(data: string): string {
  return crypto.createHmac('sha256', SIGNING_KEY).update(data).digest('base64url');
}

/**
 * Generates an opaque durable session secret (stored hashed in server store)
 * so sessions survive server restarts even if SESSION_SECRET rotates or uses ephemeral HMAC.
 */
export function generateOpaqueSessionSecret(): {
  sessionId: string;
  rawToken: string;
  tokenHash: string;
  expiresAt: string;
} {
  const sessionId = `ses_${crypto.randomBytes(8).toString('hex')}`;
  const secret = crypto.randomBytes(32).toString('base64url');
  const rawToken = `${sessionId}.${secret}`;
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
  return { sessionId, rawToken, tokenHash, expiresAt };
}

export function createSessionToken(
  userId: string,
  email: string,
  isDemoSession = false,
  sessionId = `ses_${crypto.randomBytes(6).toString('hex')}`
): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: SessionTokenPayload = {
    sid: sessionId,
    sub: userId,
    email,
    isDemoSession,
    iat: now,
    exp: now + SESSION_TTL_SECONDS,
  };
  const body = base64UrlEncode(JSON.stringify(payload));
  const sig = signHmac(body);
  return `${body}.${sig}`;
}

export function verifySessionToken(token: string): SessionTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = signHmac(body);
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  try {
    const payload = JSON.parse(base64UrlDecode(body)) as SessionTokenPayload;
    if (!payload.sub || !payload.exp) return null;
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

export function isHttpsRequest(req: Request): boolean {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return req.secure || forwardedProto.includes('https');
}

/**
 * Sets durable HttpOnly session cookie.
 * In HTTPS / AI Studio iframe context, emits `HttpOnly; Secure; SameSite=None; Partitioned`.
 * In plain local HTTP development (`http://localhost:3000`), emits `HttpOnly; SameSite=Lax`
 * because browsers reject `Secure` cookies over non-TLS HTTP.
 */
export function setSessionCookie(req: Request, res: Response, rawSessionToken: string): void {
  const encoded = encodeURIComponent(rawSessionToken);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encoded}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function verifyCsrfForCookieMutation(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }
  // Custom non-simple header blocks cross-site HTML form CSRF cleanly
  const requestedWith = String(req.headers['x-requested-with'] || '');
  if (requestedWith === 'CreatorOS-Web' || requestedWith === 'XMLHttpRequest') {
    return true;
  }
  // Otherwise verify Origin matches Host or X-Forwarded-Host
  const origin = req.headers.origin;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      return originHost === host;
    } catch {
      return false;
    }
  }
  return false;
}

export interface SignedAssetTokenPayload {
  assetId: string;
  workspaceId: string;
  userId: string;
  disposition: 'inline' | 'attachment';
  exp: number;
}

export function createAssetAccessToken(
  assetId: string,
  workspaceId: string,
  userId: string,
  disposition: 'inline' | 'attachment' = 'inline',
  ttlSeconds = 300
): string {
  const payload: SignedAssetTokenPayload = {
    assetId,
    workspaceId,
    userId,
    disposition,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const body = base64UrlEncode(JSON.stringify(payload));
  const sig = signHmac(`asset:${body}`);
  return `${body}.${sig}`;
}

export function verifyAssetAccessToken(token: string): SignedAssetTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = signHmac(`asset:${body}`);
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  try {
    const payload = JSON.parse(base64UrlDecode(body)) as SignedAssetTokenPayload;
    if (!payload.assetId || !payload.workspaceId || !payload.exp) return null;
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

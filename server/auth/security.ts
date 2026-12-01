import crypto from 'node:crypto';
import { promisify } from 'node:util';
import type { Request, Response } from 'express';
import { isPersistentEncryptionKeyConfigured } from './crypto';

const scryptAsync = promisify(crypto.scrypt);

export const SESSION_COOKIE_NAME = 'creator_os_session';
export const CSRF_COOKIE_NAME = 'creator_os_csrf';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days durable session

let ephemeralSigningKey: string | null = null;

function getSigningKey(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.SESSION_SECRET?.trim();
  if (configured && configured.length >= 32) {
    return configured;
  }
  if (configured && configured.length >= 16 && env.NODE_ENV !== 'production') {
    return configured;
  }
  if (env.NODE_ENV === 'production') {
    throw new Error(
      'FATAL SECURITY CONFIG: SESSION_SECRET (>= 32 characters) is required in production.'
    );
  }
  if (!ephemeralSigningKey) {
    ephemeralSigningKey = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralSigningKey;
}

export interface ProductionConfigValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

function validateOptionalBooleanEnv(
  env: NodeJS.ProcessEnv,
  name: string,
  errors: string[]
): void {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return;
  const normalized = raw.trim().toLowerCase();
  if (normalized !== 'true' && normalized !== 'false') {
    errors.push(`${name}="${raw}" must be "true" or "false".`);
  }
}

export function isRegistrationEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const mode = env.REGISTRATION_MODE?.trim().toLowerCase();
  if (mode === 'disabled') return false;
  if (mode === 'open') return true;
  // Fail closed in production: public self-registration is disabled by default
  return env.NODE_ENV !== 'production';
}

export function isDemoAccessEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.DEMO_ACCESS_ENABLED?.trim().toLowerCase();
  if (raw === 'false') return false;
  if (raw === 'true') return true;
  // Fail closed in production: demo/guest sessions are disabled by default
  return env.NODE_ENV !== 'production';
}

export function resolveTrustProxySetting(
  env: NodeJS.ProcessEnv = process.env
): boolean | number | string {
  const raw = env.TRUST_PROXY?.trim().toLowerCase();
  if (!raw) {
    return env.NODE_ENV === 'production' ? 'loopback' : 1;
  }
  if (raw === 'false' || raw === '0') return false;
  if (raw === 'true') return 1;
  if (raw === 'loopback') return 'loopback';
  const num = Number(raw);
  if (Number.isInteger(num) && num >= 1 && num <= 5) {
    return num;
  }
  return false;
}

const DEPRECATED_AMBIGUOUS_ENV_VARS: Array<{ legacy: string; canonical: string; fatalInProd: boolean }> = [
  { legacy: 'ALLOWED_ORIGINS', canonical: 'CORS_ALLOWED_ORIGINS', fatalInProd: true },
  { legacy: 'GCS_BUCKET', canonical: 'GCS_BUCKET_NAME', fatalInProd: true },
  { legacy: 'TOKEN_ENCRYPTION_ACTIVE_KEY_VERSION', canonical: 'TOKEN_ENCRYPTION_KEY_VERSION', fatalInProd: true },
  { legacy: 'TASK_DISPATCH_MODE', canonical: 'WORKER_DISPATCH_MODE', fatalInProd: true },
  { legacy: 'INTERNAL_WORKER_SECRET', canonical: 'WORKER_DISPATCH_SECRET', fatalInProd: true },
];

/**
 * Validates required production security & deployment environment configuration.
 * Fails closed when NODE_ENV === 'production' and critical secrets, URLs, or unsupported drivers are configured.
 * Enforces the v2.4 personal single-owner, single-instance architecture (JSON + local media + local worker).
 */
export function validateProductionConfig(
  env: NodeJS.ProcessEnv = process.env
): ProductionConfigValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const isProd = env.NODE_ENV === 'production';

  // Validate PORT whenever configured
  if (env.PORT !== undefined && env.PORT.trim() !== '') {
    const portNum = Number(env.PORT);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      errors.push(`PORT="${env.PORT}" must be an integer between 1 and 65535.`);
    }
  }

  // Validate boolean flags strictly
  for (const flag of [
    'AI_PROVIDER_ENABLED',
    'AI_GLOBAL_KILL_SWITCH',
    'DEMO_ACCESS_ENABLED',
    'EMBEDDED_PREVIEW',
    'ALLOW_HTTP_APP_URL_IN_PROD',
    'AUTO_RECOVER_FROM_VERIFIED_BACKUP',
    'ALLOW_LOCAL_FILE_STORE_IN_PROD',
  ]) {
    validateOptionalBooleanEnv(env, flag, errors);
  }

  // Validate REGISTRATION_MODE
  const regMode = env.REGISTRATION_MODE?.trim().toLowerCase();
  if (regMode && regMode !== 'disabled' && regMode !== 'open') {
    errors.push(`REGISTRATION_MODE="${env.REGISTRATION_MODE}" must be "disabled" or "open".`);
  }

  // Validate TRUST_PROXY
  const trustProxy = env.TRUST_PROXY?.trim().toLowerCase();
  if (
    trustProxy &&
    !['false', 'true', 'loopback', '0', '1', '2', '3', '4', '5'].includes(trustProxy)
  ) {
    errors.push(`TRUST_PROXY="${env.TRUST_PROXY}" must be false, loopback, or an integer hop count (1-5).`);
  }

  // Validate META_GRAPH_API_VERSION whenever configured
  const metaVersion = env.META_GRAPH_API_VERSION?.trim();
  if (metaVersion && !/^v\d+\.\d+$/.test(metaVersion)) {
    errors.push(`META_GRAPH_API_VERSION="${metaVersion}" is invalid. Expected format like "v22.0".`);
  }

  // Validate META_FACEBOOK_PAGE_ID whenever configured (numeric Page ID only, never a token)
  const metaPageId = env.META_FACEBOOK_PAGE_ID?.trim();
  if (metaPageId && !/^\d+$/.test(metaPageId)) {
    errors.push('META_FACEBOOK_PAGE_ID must be a numeric Facebook Page ID.');
  }

  // Validate SESSION_COOKIE_SAMESITE whenever configured
  const sameSite = env.SESSION_COOKIE_SAMESITE?.trim().toLowerCase();
  if (sameSite && !['lax', 'strict', 'none'].includes(sameSite)) {
    errors.push(`SESSION_COOKIE_SAMESITE="${env.SESSION_COOKIE_SAMESITE}" must be one of lax, strict, or none.`);
  }

  // Legacy STORAGE_DIR warning
  if (!env.DATA_DIR && env.STORAGE_DIR) {
    warnings.push('STORAGE_DIR is deprecated; migrate to canonical DATA_DIR.');
  }

  // Reject deprecated/ambiguous variable names that caused previous deployment misconfigurations
  for (const item of DEPRECATED_AMBIGUOUS_ENV_VARS) {
    if (env[item.legacy]?.trim()) {
      const msg = `Deprecated/ambiguous env var ${item.legacy} is set; use canonical ${item.canonical} instead.`;
      if (isProd && item.fatalInProd) {
        errors.push(msg);
      } else {
        warnings.push(msg);
      }
    }
  }

  // Validate active drivers — v2.4+ personal single-instance release supports json or sqlite + local storage + local worker
  const persistenceDriver = (env.PERSISTENCE_DRIVER || 'json').trim().toLowerCase();
  if (persistenceDriver !== 'json' && persistenceDriver !== 'sqlite') {
    errors.push(
      `PERSISTENCE_DRIVER="${persistenceDriver}" is not supported in this single-instance personal release. Set PERSISTENCE_DRIVER=json or PERSISTENCE_DRIVER=sqlite on a durable mounted DATA_DIR volume.`
    );
  }

  const objectStorageDriver = (env.OBJECT_STORAGE_DRIVER || 'local').trim().toLowerCase();
  if (objectStorageDriver !== 'local') {
    errors.push(
      `OBJECT_STORAGE_DRIVER="${objectStorageDriver}" is disabled in this single-instance personal release (remote object storage is deferred). Set OBJECT_STORAGE_DRIVER=local.`
    );
  }

  const workerMode = (env.WORKER_DISPATCH_MODE || 'local').trim().toLowerCase();
  if (workerMode !== 'local' && workerMode !== 'inline') {
    errors.push(
      `WORKER_DISPATCH_MODE="${workerMode}" is disabled in this single-instance personal release (Cloud Tasks is deferred). Set WORKER_DISPATCH_MODE=local.`
    );
  }

  // Validate CORS_ALLOWED_ORIGINS entries strictly (exact origins only; no wildcards)
  const rawCors = (env.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const entry of rawCors) {
    if (entry.includes('*')) {
      errors.push(`CORS_ALLOWED_ORIGINS entry "${entry}" contains a wildcard; only exact origins are permitted.`);
      continue;
    }
    try {
      const parsed = new URL(entry);
      if (parsed.origin !== entry.replace(/\/+$/, '')) {
        errors.push(`CORS_ALLOWED_ORIGINS entry "${entry}" must be an exact origin without a path or query string.`);
      }
    } catch {
      errors.push(`CORS_ALLOWED_ORIGINS entry "${entry}" is not a valid URL origin.`);
    }
  }

  if (!isProd) {
    return { valid: errors.length === 0, errors, warnings };
  }

  // Production-only mandatory checks
  const sessionSecret = env.SESSION_SECRET?.trim() || '';
  if (sessionSecret.length < 32) {
    errors.push('SESSION_SECRET must be configured with at least 32 characters (256-bit recommended) in production.');
  }

  if (!isPersistentEncryptionKeyConfigured(env)) {
    errors.push('TOKEN_ENCRYPTION_KEY (or TOKEN_ENCRYPTION_KEYS) must be configured in production.');
  }

  if (!env.DATA_DIR?.trim() && !env.STORAGE_DIR?.trim()) {
    errors.push('DATA_DIR must be explicitly set to a durable mounted directory in production.');
  }

  const allowHttp = env.ALLOW_HTTP_APP_URL_IN_PROD === 'true';
  const validateOriginVar = (varName: string, required: boolean) => {
    const raw = env[varName]?.trim();
    if (!raw) {
      if (required) {
        errors.push(`${varName} must be explicitly set to a valid HTTPS origin in production.`);
      }
      return;
    }
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'https:' && !allowHttp) {
        errors.push(`${varName} (${raw}) must use https:// in production.`);
      }
      if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
        errors.push(`${varName} (${raw}) must be a pure origin without a path, query string, or fragment.`);
      }
    } catch {
      errors.push(`${varName} (${raw}) is not a valid URL.`);
    }
  };

  validateOriginVar('APP_URL', true);
  validateOriginVar('API_URL', false);
  validateOriginVar('OAUTH_CALLBACK_BASE_URL', false);

  if (isRegistrationEnabled(env)) {
    warnings.push('REGISTRATION_MODE=open is active in production; set REGISTRATION_MODE=disabled after owner setup.');
  }

  if (isDemoAccessEnabled(env)) {
    warnings.push('DEMO_ACCESS_ENABLED=true is active in production; keep demo access disabled in private deployments.');
  }

  return { valid: errors.length === 0, errors, warnings };
}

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

export async function hashPasswordAsync(password: string): Promise<{ hash: string; salt: string }> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  return { hash: derived.toString('hex'), salt };
}

export async function verifyPasswordAsync(
  password: string,
  hash: string,
  salt: string
): Promise<boolean> {
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  const stored = Buffer.from(hash, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function generateCsrfToken(): { csrfToken: string; csrfTokenHash: string } {
  const csrfToken = crypto.randomBytes(32).toString('base64url');
  const csrfTokenHash = hashSessionToken(`csrf:${csrfToken}`);
  return { csrfToken, csrfTokenHash };
}

export function hashCsrfToken(csrfToken: string): string {
  return hashSessionToken(`csrf:${csrfToken}`);
}

export function generateInvitationToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(`invite:${rawToken}`);
  return { rawToken, tokenHash };
}

export function hashInvitationToken(rawToken: string): string {
  return hashSessionToken(`invite:${rawToken}`);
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
  return crypto.createHmac('sha256', getSigningKey()).update(data).digest('base64url');
}

/**
 * Generates an opaque durable session secret + bound per-session CSRF token
 * (both stored hashed in server store).
 */
export function generateOpaqueSessionSecret(): {
  sessionId: string;
  rawToken: string;
  tokenHash: string;
  csrfToken: string;
  csrfTokenHash: string;
  expiresAt: string;
} {
  const sessionId = `ses_${crypto.randomBytes(8).toString('hex')}`;
  const secret = crypto.randomBytes(32).toString('base64url');
  const rawToken = `${sessionId}.${secret}`;
  const tokenHash = hashSessionToken(rawToken);
  const { csrfToken, csrfTokenHash } = generateCsrfToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
  return { sessionId, rawToken, tokenHash, csrfToken, csrfTokenHash, expiresAt };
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

export function resolveCookieSecurityAttributes(req: Request): string[] {
  const https = isHttpsRequest(req);
  const configuredSameSite = (process.env.SESSION_COOKIE_SAMESITE || '').trim().toLowerCase();
  const isProd = process.env.NODE_ENV === 'production';
  const forceSecureInProd = isProd && process.env.ALLOW_HTTP_APP_URL_IN_PROD !== 'true';
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  // Never weaken production cookies based on untrusted forwarded host headers;
  // only honor EMBEDDED_PREVIEW=true or non-production preview hosts.
  const embeddedPreview =
    process.env.EMBEDDED_PREVIEW === 'true' ||
    (!isProd && (hostHeader.includes('ais-dev-') || hostHeader.includes('ais-pre-')));

  if (!https && !forceSecureInProd) {
    // Plain HTTP local dev: browsers reject Secure / SameSite=None
    return [configuredSameSite === 'strict' ? 'SameSite=Strict' : 'SameSite=Lax'];
  }

  if (configuredSameSite === 'strict') {
    return ['Secure', 'SameSite=Strict'];
  }
  if (configuredSameSite === 'lax') {
    return ['Secure', 'SameSite=Lax'];
  }
  if (configuredSameSite === 'none' || embeddedPreview) {
    return ['Secure', 'SameSite=None', 'Partitioned'];
  }
  // Standalone HTTPS first-party default
  return ['Secure', 'SameSite=Lax'];
}

function appendSetCookie(res: Response, cookieValue: string): void {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', [cookieValue]);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing.map(String), cookieValue]);
  } else {
    res.setHeader('Set-Cookie', [String(existing), cookieValue]);
  }
}

export function setCsrfCookie(req: Request, res: Response, csrfToken: string): void {
  const encoded = encodeURIComponent(csrfToken);
  const parts = [
    `${CSRF_COOKIE_NAME}=${encoded}`,
    'Path=/',
    `Max-Age=${SESSION_TTL_SECONDS}`,
    ...resolveCookieSecurityAttributes(req),
  ];
  appendSetCookie(res, parts.join('; '));
}

export function setSessionCookie(
  req: Request,
  res: Response,
  rawSessionToken: string,
  csrfToken?: string
): void {
  const encoded = encodeURIComponent(rawSessionToken);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encoded}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${SESSION_TTL_SECONDS}`,
    ...resolveCookieSecurityAttributes(req),
  ];
  appendSetCookie(res, parts.join('; '));
  if (csrfToken) {
    setCsrfCookie(req, res, csrfToken);
  }
}

export function clearSessionCookie(req: Request, res: Response): void {
  const attrs = resolveCookieSecurityAttributes(req);
  appendSetCookie(res, [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'Max-Age=0', ...attrs].join('; '));
  appendSetCookie(res, [`${CSRF_COOKIE_NAME}=`, 'Path=/', 'Max-Age=0', ...attrs].join('; '));
}

export function getAllowedOrigins(req?: Request): Set<string> {
  const allowed = new Set<string>();
  const isProd = process.env.NODE_ENV === 'production';
  const appUrl = process.env.APP_URL?.trim();
  if (appUrl) {
    try {
      allowed.add(new URL(appUrl).origin);
    } catch {
      // ignore malformed APP_URL here; validated at startup
    }
  }
  const extra = (process.env.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const item of extra) {
    if (item.includes('*')) continue;
    try {
      allowed.add(new URL(item).origin);
    } catch {
      // ignore invalid origin entries
    }
  }
  // In production, NEVER derive allowed origins from request Host or X-Forwarded-Host headers
  // (prevents host/forwarded-host spoofing from expanding CORS or CSRF origin trust).
  if (!isProd && req) {
    const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim();
    if (rawHost) {
      const proto = isHttpsRequest(req) ? 'https' : 'http';
      allowed.add(`${proto}://${rawHost}`);
    }
  }
  if (!isProd) {
    allowed.add('http://localhost:3000');
    allowed.add('http://127.0.0.1:3000');
    allowed.add('http://localhost:5173');
    allowed.add('http://127.0.0.1:5173');
  }
  return allowed;
}

export function isHostHeaderTrustedInProduction(req: Request): boolean {
  if (process.env.NODE_ENV !== 'production') return true;
  const appUrl = process.env.APP_URL?.trim();
  if (!appUrl) return false;
  let expectedHosts: Set<string>;
  try {
    expectedHosts = new Set([new URL(appUrl).host.toLowerCase()]);
    for (const origin of getAllowedOrigins()) {
      expectedHosts.add(new URL(origin).host.toLowerCase());
    }
    for (const apiOriginVar of [process.env.API_URL?.trim(), process.env.OAUTH_CALLBACK_BASE_URL?.trim()]) {
      if (apiOriginVar) {
        expectedHosts.add(new URL(apiOriginVar).host.toLowerCase());
      }
    }
  } catch {
    return false;
  }

  const forwardedHost = String(req.headers['x-forwarded-host'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (forwardedHost && !expectedHosts.has(forwardedHost)) {
    return false;
  }

  const host = String(req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  // Allow loopback host for internal container health checks / reverse proxy upstream probes
  if (host && !expectedHosts.has(host) && !host.startsWith('127.0.0.1:') && !host.startsWith('localhost:')) {
    return false;
  }
  return true;
}

export function isOriginExplicitlyAllowed(origin: string | undefined, req?: Request): boolean {
  if (!origin) return false;
  let normalized: string;
  try {
    normalized = new URL(origin).origin;
  } catch {
    return false;
  }
  const allowed = getAllowedOrigins(req);
  if (allowed.has(normalized)) {
    return true;
  }
  if (process.env.NODE_ENV !== 'production') {
    try {
      const parsed = new URL(normalized);
      if (
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') &&
        parsed.protocol === 'http:'
      ) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

function extractRefererOrigin(req: Request): string | undefined {
  const referer = typeof req.headers.referer === 'string' ? req.headers.referer.trim() : '';
  if (!referer) return undefined;
  try {
    return new URL(referer).origin;
  } catch {
    return '__INVALID_REFERER__';
  }
}

/**
 * Verifies per-session CSRF token + Origin/Referer + Sec-Fetch-Site + Host hygiene on cookie-authenticated mutations.
 * Static `X-Requested-With` is NEVER accepted as CSRF proof (SEC-02).
 */
export function verifyCsrfForCookieMutation(
  req: Request,
  expectedCsrfTokenHash?: string | null
): { ok: boolean; reason?: string } {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return { ok: true };
  }

  // 0. Reject forged Host / X-Forwarded-Host headers in production
  if (!isHostHeaderTrustedInProduction(req)) {
    return { ok: false, reason: 'Untrusted Host or X-Forwarded-Host header.' };
  }

  // 1. Defense-in-depth Sec-Fetch-Site check
  // Permit same-site ONLY when browser Origin is present and in the exact frontend allowlist.
  const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  if (fetchSite) {
    if (fetchSite === 'same-site') {
      if (!origin || !isOriginExplicitlyAllowed(origin, req)) {
        return {
          ok: false,
          reason: 'Untrusted same-site request rejected (Origin not in exact allowlist).',
        };
      }
    } else if (fetchSite !== 'same-origin' && fetchSite !== 'none') {
      return { ok: false, reason: `Cross-site fetch rejected (Sec-Fetch-Site: ${fetchSite}).` };
    }
  }

  // 2. If Origin is provided by the browser, it MUST match exact allowlist; otherwise validate Referer if present
  if (origin) {
    if (!isOriginExplicitlyAllowed(origin, req)) {
      return { ok: false, reason: 'Request origin is not in the allowed origin allowlist.' };
    }
  } else {
    const refererOrigin = extractRefererOrigin(req);
    if (refererOrigin && !isOriginExplicitlyAllowed(refererOrigin, req)) {
      return { ok: false, reason: 'Request Referer origin is not in the allowed origin allowlist.' };
    }
  }

  // 3. Per-session cryptographic CSRF token check via X-CSRF-Token header
  if (!expectedCsrfTokenHash) {
    return { ok: false, reason: 'Session CSRF state is missing; refresh session and retry.' };
  }
  const presentedToken = String(req.headers['x-csrf-token'] || '').trim();
  if (!presentedToken) {
    return { ok: false, reason: 'Missing X-CSRF-Token header.' };
  }

  const presentedHash = hashCsrfToken(presentedToken);
  const a = Buffer.from(presentedHash, 'hex');
  const b = Buffer.from(expectedCsrfTokenHash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: 'Invalid X-CSRF-Token header.' };
  }

  return { ok: true };
}

/**
 * Origin, Referer, Host & Sec-Fetch-Site guard for pre-auth state-changing endpoints (login, register, demo).
 */
export function verifyOriginForPreAuthMutation(req: Request): { ok: boolean; reason?: string } {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return { ok: true };
  }
  if (!isHostHeaderTrustedInProduction(req)) {
    return { ok: false, reason: 'Untrusted Host or X-Forwarded-Host header.' };
  }
  const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  if (fetchSite) {
    if (fetchSite === 'same-site') {
      if (!origin || !isOriginExplicitlyAllowed(origin, req)) {
        return {
          ok: false,
          reason: 'Untrusted same-site auth request rejected (Origin not in exact allowlist).',
        };
      }
    } else if (fetchSite !== 'same-origin' && fetchSite !== 'none') {
      return { ok: false, reason: `Cross-site auth request rejected (Sec-Fetch-Site: ${fetchSite}).` };
    }
  }
  if (origin) {
    if (!isOriginExplicitlyAllowed(origin, req)) {
      return { ok: false, reason: 'Origin is not permitted for authentication requests.' };
    }
  } else {
    const refererOrigin = extractRefererOrigin(req);
    if (refererOrigin && !isOriginExplicitlyAllowed(refererOrigin, req)) {
      return { ok: false, reason: 'Referer origin is not permitted for authentication requests.' };
    }
  }
  return { ok: true };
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

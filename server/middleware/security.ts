import type { NextFunction, Request, Response } from 'express';
import { isHttpsRequest, isOriginExplicitlyAllowed } from '../auth/security';

const REDACT_KEYS = new Set([
  'password',
  'passwordhash',
  'passwordsalt',
  'authorization',
  'cookie',
  'set-cookie',
  'accesstoken',
  'refreshtoken',
  'access_token',
  'refresh_token',
  'client_secret',
  'session_secret',
  'token_encryption_key',
  'token_encryption_keys',
  'worker_dispatch_secret',
  'apikey',
  'api_key',
  'code',
  'state',
  'code_verifier',
  'token',
  'csrftoken',
  'x-csrf-token',
  'invitetoken',
]);

const EMBEDDED_SECRET_REGEX =
  /((?:token|code|state|access_token|refresh_token|api_key|apikey|password|session_secret|csrf_token|code_verifier)(?:=|%3D))([^&\s"']+)/gi;

export function redactUrlForLog(rawUrl: string): string {
  if (!rawUrl) return rawUrl;
  const queryIdx = rawUrl.indexOf('?');
  if (queryIdx === -1) return rawUrl.replace(EMBEDDED_SECRET_REGEX, '$1[REDACTED]');
  const pathname = rawUrl.slice(0, queryIdx);
  const query = rawUrl.slice(queryIdx + 1);
  const params = new URLSearchParams(query);
  for (const key of Array.from(params.keys())) {
    const lowerKey = key.toLowerCase();
    if (REDACT_KEYS.has(lowerKey)) {
      params.set(key, '[REDACTED]');
    } else if (EMBEDDED_SECRET_REGEX.test(key)) {
      EMBEDDED_SECRET_REGEX.lastIndex = 0;
      params.delete(key);
      params.set(key.replace(EMBEDDED_SECRET_REGEX, '$1[REDACTED]'), '');
    } else {
      EMBEDDED_SECRET_REGEX.lastIndex = 0;
      const val = params.get(key);
      if (val && EMBEDDED_SECRET_REGEX.test(val)) {
        EMBEDDED_SECRET_REGEX.lastIndex = 0;
        params.set(key, val.replace(EMBEDDED_SECRET_REGEX, '$1[REDACTED]'));
      }
      EMBEDDED_SECRET_REGEX.lastIndex = 0;
    }
  }
  const serialized = params.toString().replace(EMBEDDED_SECRET_REGEX, '$1[REDACTED]');
  return serialized ? `${pathname}?${serialized}` : pathname;
}

export function redactInlineSecrets(input: string): string {
  let out = input;
  if (out.includes('?')) {
    out = out.replace(/(\/[^\s"']+\?[^\s"']+)/g, (match) => redactUrlForLog(match));
  }
  out = out.replace(EMBEDDED_SECRET_REGEX, '$1[REDACTED]');
  return out;
}

export function redactForLog(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (value.startsWith('Bearer ') || value.startsWith('Basic ') || value.length > 180) {
      return '[REDACTED]';
    }
    return redactInlineSecrets(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactForLog(item));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (REDACT_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else if (k.toLowerCase() === 'url' || k.toLowerCase() === 'path' || k.toLowerCase() === 'href') {
        out[k] = typeof v === 'string' ? redactUrlForLog(v) : redactForLog(v);
      } else {
        out[k] = redactForLog(v);
      }
    }
    return out;
  }
  return value;
}

export function logStructured(
  level: 'info' | 'warn' | 'error',
  event: string,
  meta: Record<string, unknown> = {}
): void {
  const entry = {
    ts: new Date().toISOString(),
    level,
    service: 'creator-os',
    event,
    ...(redactForLog(meta) as Record<string, unknown>),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  retryAfterSec: number;
}

export interface RateLimitStore {
  increment(key: string, windowMs: number, maxRequests: number): Promise<RateLimitResult>;
  reset?(): void;
}

interface RateBucket {
  count: number;
  resetAt: number;
}

export class InMemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, RateBucket>();
  private readonly maxEntries: number;

  constructor(maxEntries = 10_000) {
    this.maxEntries = maxEntries;
  }

  private pruneExpired(now: number): void {
    for (const [k, bucket] of this.buckets.entries()) {
      if (bucket.resetAt <= now) {
        this.buckets.delete(k);
      }
    }
    // If still above bound under flood conditions, evict oldest entries (Map preserves insertion order)
    while (this.buckets.size >= this.maxEntries) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) break;
      this.buckets.delete(oldestKey);
    }
  }

  async increment(key: string, windowMs: number, maxRequests: number): Promise<RateLimitResult> {
    const now = Date.now();
    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      if (this.buckets.size >= this.maxEntries) {
        this.pruneExpired(now);
      }
      this.buckets.set(key, { count: 1, resetAt: now + windowMs });
      return { allowed: true, count: 1, retryAfterSec: 0 };
    }
    existing.count += 1;
    if (existing.count > maxRequests) {
      return {
        allowed: false,
        count: existing.count,
        retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
      };
    }
    return { allowed: true, count: existing.count, retryAfterSec: 0 };
  }

  size(): number {
    return this.buckets.size;
  }

  reset(): void {
    this.buckets.clear();
  }
}

let activeRateLimitStore: RateLimitStore = new InMemoryRateLimitStore();
// Dedicated fail-safe limiter ensures rate-limit store faults never fail open to unlimited access.
const failSafeFallbackStore = new InMemoryRateLimitStore(5_000);

export function setRateLimitStore(store: RateLimitStore): void {
  activeRateLimitStore = store;
}

export function resetRateLimitStore(): void {
  activeRateLimitStore.reset?.();
  failSafeFallbackStore.reset();
}

export function createRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  keySelector?: (req: Request) => string;
}) {
  return async (req: Request, res: Response, next: NextFunction) => {
    // Allow automated integration tests unless explicitly testing rate limits
    if (process.env.NODE_ENV === 'test' && process.env.FORCE_RATE_LIMIT_IN_TEST !== 'true') {
      return next();
    }
    const actorPart = options.keySelector
      ? options.keySelector(req)
      : String(req.ip || req.socket.remoteAddress || 'unknown');
    const key = `${options.keyPrefix}:${actorPart}`;
    try {
      const result = await activeRateLimitStore.increment(key, options.windowMs, options.maxRequests);
      if (!result.allowed) {
        res.setHeader('Retry-After', String(result.retryAfterSec));
        return res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many requests. Please wait a moment and try again.',
            details: { retryAfterSec: result.retryAfterSec },
          },
        });
      }
      return next();
    } catch (error) {
      logStructured('warn', 'rate_limiter_store_error_fallback', {
        keyPrefix: options.keyPrefix,
        message: error instanceof Error ? error.message : 'unknown',
      });
      // Never fail open: enforce strict local fallback ceiling on primary store error
      const fallbackLimit = Math.max(1, Math.min(options.maxRequests, 5));
      const fallbackResult = await failSafeFallbackStore.increment(key, options.windowMs, fallbackLimit);
      if (!fallbackResult.allowed) {
        res.setHeader('Retry-After', String(fallbackResult.retryAfterSec));
        return res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many requests. Please wait a moment and try again.',
            details: { retryAfterSec: fallbackResult.retryAfterSec },
          },
        });
      }
      return next();
    }
  };
}

export function buildContentSecurityPolicy(
  scriptNonce?: string,
  options: { viteDevServer?: boolean } = {}
): string {
  const configuredFrameAncestors = (process.env.ALLOWED_FRAME_ANCESTORS || '')
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // Production defaults to strict 'none' unless operator explicitly configures exact trusted frame-ancestors.
  // Non-production dev retains preview iframe support when ALLOWED_FRAME_ANCESTORS is not overridden.
  const frameAncestors =
    configuredFrameAncestors.length > 0
      ? configuredFrameAncestors.join(' ')
      : process.env.NODE_ENV === 'production'
        ? "'none'"
        : "'self' https://aistudio.google.com https://*.google.com";

  // Production SPA has zero inline scripts; OAuth callback uses a per-request cryptographic nonce.
  let scriptSrc = scriptNonce ? `script-src 'self' 'nonce-${scriptNonce}'` : "script-src 'self'";
  let apiOriginExtra = '';
  const rawApiUrl = process.env.API_URL?.trim();
  if (rawApiUrl) {
    try {
      apiOriginExtra = ` ${new URL(rawApiUrl).origin}`;
    } catch {
      // ignore malformed API_URL here; validated at startup
    }
  }
  let connectSrc = `connect-src 'self'${apiOriginExtra}`;

  // The Vite dev middleware injects an inline React Refresh preamble and opens its own HMR
  // websocket. Without these two allowances the dev UI renders a blank page.
  // Never enabled for nonce responses (OAuth callback) or in production.
  if (options.viteDevServer && !scriptNonce && process.env.NODE_ENV !== 'production') {
    scriptSrc = "script-src 'self' 'unsafe-inline'";
    connectSrc = `connect-src 'self'${apiOriginExtra} ws://localhost:* ws://127.0.0.1:*`;
  }

  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https:",
    `media-src 'self' blob:${apiOriginExtra}`,
    connectSrc,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-ancestors ${frameAncestors}`,
  ].join('; ');
}

export function securityHeadersMiddleware(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    buildContentSecurityPolicy(undefined, {
      viteDevServer: req.app.locals.viteDevServer === true,
    })
  );

  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store');
  }

  if (process.env.NODE_ENV === 'production' && isHttpsRequest(req)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  }
  next();
}

/**
 * Exact-match CORS allowlist (SEC-02).
 * Removes wildcard `.run.app` matching; only configured APP_URL, CORS_ALLOWED_ORIGINS,
 * and local dev origins (in non-production) receive CORS credentials headers.
 */
export function corsAllowlistMiddleware(req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin;
  if (!origin) return next();

  if (isOriginExplicitlyAllowed(origin, req)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, X-CSRF-Token, Idempotency-Key'
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Disposition, Content-Length, Content-Range, Accept-Ranges'
    );
  } else {
    res.setHeader('Vary', 'Origin');
  }

  if (req.method === 'OPTIONS') {
    if (!isOriginExplicitlyAllowed(origin, req)) {
      res.status(403).end();
      return;
    }
    res.status(204).end();
    return;
  }
  next();
}

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createServerApp } from '../server';
import { bootstrapOwnerAccount } from '../scripts/bootstrap-owner';
import {
  isHostHeaderTrustedInProduction,
  validateProductionConfig,
  verifyCsrfForCookieMutation,
  verifyOriginForPreAuthMutation,
} from './auth/security';
import { getPlatformOAuthCallbackUrl } from './services/socialCapabilities';
import { resetStateCacheForTests } from './store/repository';
import { buildApiUrl, getApiBaseUrl, getApiOrigin, resolveApiUrl } from '../src/lib/api';

let server: http.Server;
let apiOriginUrl = '';
let tempDataDir = '';

const FRONTEND_ORIGIN = 'https://studio.ronnproject.my.id';
const API_ORIGIN = 'https://creator-api.ronnproject.my.id';
const SIBLING_EVIL_ORIGIN = 'https://evil.ronnproject.my.id';

const prevEnv = {
  NODE_ENV: process.env.NODE_ENV,
  DATA_DIR: process.env.DATA_DIR,
  APP_URL: process.env.APP_URL,
  API_URL: process.env.API_URL,
  OAUTH_CALLBACK_BASE_URL: process.env.OAUTH_CALLBACK_BASE_URL,
  SESSION_SECRET: process.env.SESSION_SECRET,
  TOKEN_ENCRYPTION_KEYS: process.env.TOKEN_ENCRYPTION_KEYS,
  REGISTRATION_MODE: process.env.REGISTRATION_MODE,
  DEMO_ACCESS_ENABLED: process.env.DEMO_ACCESS_ENABLED,
  ALLOW_HTTP_APP_URL_IN_PROD: process.env.ALLOW_HTTP_APP_URL_IN_PROD,
  TRUST_PROXY: process.env.TRUST_PROXY,
  DISABLE_AUTO_LOCAL_WORKER: process.env.DISABLE_AUTO_LOCAL_WORKER,
};

before(async () => {
  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'creator-os-split-'));
  await bootstrapOwnerAccount({
    email: 'split-owner@ronnproject.my.id',
    password: 'SplitDeployStrongPass2026!',
    displayName: 'Split Owner',
    workspaceName: 'Split Studio',
    dataDir: tempDataDir,
  });

  process.env.NODE_ENV = 'production';
  process.env.DATA_DIR = tempDataDir;
  process.env.APP_URL = FRONTEND_ORIGIN;
  process.env.API_URL = API_ORIGIN;
  process.env.OAUTH_CALLBACK_BASE_URL = API_ORIGIN;
  process.env.SESSION_SECRET = 'split_prod_session_secret_0123456789abcdef0123456789abcdef';
  process.env.TOKEN_ENCRYPTION_KEYS = JSON.stringify({
    '1': 'split_prod_enc_key_0123456789abcdef0123456789abcdef',
  });
  process.env.REGISTRATION_MODE = 'disabled';
  process.env.DEMO_ACCESS_ENABLED = 'false';
  process.env.ALLOW_HTTP_APP_URL_IN_PROD = 'false';
  process.env.TRUST_PROXY = '1';
  process.env.DISABLE_AUTO_LOCAL_WORKER = 'true';

  resetStateCacheForTests();
  const app = await createServerApp({ skipVite: true });
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      apiOriginUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
  resetStateCacheForTests();
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

test('1. Frontend API URL helper normalizes base URL, paths, origins, and relative fallback', () => {
  assert.equal(getApiBaseUrl(''), '');
  assert.equal(getApiBaseUrl('https://creator-api.ronnproject.my.id///'), 'https://creator-api.ronnproject.my.id');
  assert.equal(buildApiUrl('/auth/login', ''), '/api/v1/auth/login');
  assert.equal(buildApiUrl('/api/v1/auth/config', ''), '/api/v1/auth/config');
  assert.equal(
    buildApiUrl('auth/login', 'https://creator-api.ronnproject.my.id/'),
    'https://creator-api.ronnproject.my.id/api/v1/auth/login'
  );
  assert.equal(
    buildApiUrl('/api/v1/auth/config', 'https://creator-api.ronnproject.my.id/'),
    'https://creator-api.ronnproject.my.id/api/v1/auth/config'
  );
  assert.equal(
    buildApiUrl('https://creator-api.ronnproject.my.id/api/v1/assets/stream?token=abc', 'https://creator-api.ronnproject.my.id/'),
    'https://creator-api.ronnproject.my.id/api/v1/assets/stream?token=abc'
  );
  assert.equal(
    getApiOrigin('https://creator-api.ronnproject.my.id/'),
    'https://creator-api.ronnproject.my.id'
  );
  assert.equal(
    resolveApiUrl('/api/v1/assets/stream?token=abc', 'https://creator-api.ronnproject.my.id'),
    'https://creator-api.ronnproject.my.id/api/v1/assets/stream?token=abc'
  );
  assert.equal(
    resolveApiUrl('https://creator-api.ronnproject.my.id/api/v1/assets/stream?token=abc', ''),
    'https://creator-api.ronnproject.my.id/api/v1/assets/stream?token=abc'
  );
});

test('2-6. Split-origin CORS, preflight, Host separation, same-site allowlist, and sibling/cross-site rejection', async () => {
  // Production config validates APP_URL, API_URL, and OAUTH_CALLBACK_BASE_URL strictly
  const cfgOk = validateProductionConfig({
    NODE_ENV: 'production',
    APP_URL: FRONTEND_ORIGIN,
    API_URL: API_ORIGIN,
    OAUTH_CALLBACK_BASE_URL: API_ORIGIN,
    DATA_DIR: tempDataDir,
    SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    TOKEN_ENCRYPTION_KEYS: '{"1":"0123456789abcdef0123456789abcdef"}',
  });
  assert.equal(cfgOk.valid, true);

  const cfgBadPath = validateProductionConfig({
    NODE_ENV: 'production',
    APP_URL: `${FRONTEND_ORIGIN}/app`,
    API_URL: `${API_ORIGIN}/api`,
    DATA_DIR: tempDataDir,
    SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    TOKEN_ENCRYPTION_KEYS: '{"1":"0123456789abcdef0123456789abcdef"}',
  });
  assert.equal(cfgBadPath.valid, false);
  assert.ok(cfgBadPath.errors.some((e) => e.includes('APP_URL')));
  assert.ok(cfgBadPath.errors.some((e) => e.includes('API_URL')));

  // Host header trusts API_URL without adding API_URL to CORS allowlist
  assert.equal(
    isHostHeaderTrustedInProduction({
      headers: { host: 'creator-api.ronnproject.my.id' },
    } as any),
    true
  );

  // Allowed preflight OPTIONS from frontend origin
  const preflightOk = await fetch(`${apiOriginUrl}/api/v1/auth/login`, {
    method: 'OPTIONS',
    headers: {
      Host: 'creator-api.ronnproject.my.id',
      'X-Forwarded-Proto': 'https',
      Origin: FRONTEND_ORIGIN,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Content-Type, X-CSRF-Token',
    },
  });
  assert.equal(preflightOk.status, 204);
  assert.equal(preflightOk.headers.get('access-control-allow-origin'), FRONTEND_ORIGIN);
  assert.equal(preflightOk.headers.get('access-control-allow-credentials'), 'true');
  const exposed = preflightOk.headers.get('access-control-expose-headers') || '';
  assert.ok(exposed.includes('Content-Disposition'));
  assert.ok(exposed.includes('Content-Range'));
  assert.ok(exposed.includes('Accept-Ranges'));

  // API_ORIGIN itself is NOT in the CORS allowlist
  const preflightApiSelf = await fetch(`${apiOriginUrl}/api/v1/auth/login`, {
    method: 'OPTIONS',
    headers: {
      Host: 'creator-api.ronnproject.my.id',
      Origin: API_ORIGIN,
      'Access-Control-Request-Method': 'POST',
    },
  });
  assert.equal(preflightApiSelf.status, 403);
  assert.equal(preflightApiSelf.headers.get('access-control-allow-origin'), null);

  // Untrusted sibling subdomain rejected even with Sec-Fetch-Site: same-site
  const siblingPreAuth = verifyOriginForPreAuthMutation({
    method: 'POST',
    headers: {
      host: 'creator-api.ronnproject.my.id',
      origin: SIBLING_EVIL_ORIGIN,
      'sec-fetch-site': 'same-site',
    },
  } as any);
  assert.equal(siblingPreAuth.ok, false);

  const crossSiteMutation = verifyCsrfForCookieMutation(
    {
      method: 'POST',
      headers: {
        host: 'creator-api.ronnproject.my.id',
        origin: 'https://attacker.example',
        'sec-fetch-site': 'cross-site',
        'x-csrf-token': 'dummy',
      },
    } as any,
    'dummy'
  );
  assert.equal(crossSiteMutation.ok, false);
});

test('7-14. Split-origin login, host-only cookies, CSRF reload recovery, direct upload, Range 206 & OAuth split', async () => {
  // Login from studio.ronnproject.my.id with Sec-Fetch-Site: same-site
  const loginRes = await fetch(`${apiOriginUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: {
      Host: 'creator-api.ronnproject.my.id',
      'X-Forwarded-Proto': 'https',
      Origin: FRONTEND_ORIGIN,
      'Sec-Fetch-Site': 'same-site',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      email: 'split-owner@ronnproject.my.id',
      password: 'SplitDeployStrongPass2026!',
    }),
  });
  assert.equal(loginRes.status, 200);
  const setCookies = loginRes.headers.getSetCookie();
  const sessionSetCookie = setCookies.find((c) => c.startsWith('creator_os_session='));
  assert.ok(sessionSetCookie);
  assert.ok(sessionSetCookie.includes('HttpOnly'));
  assert.ok(sessionSetCookie.includes('Secure'));
  assert.ok(sessionSetCookie.includes('SameSite=Lax'));
  assert.equal(/Domain=/i.test(sessionSetCookie), false);

  const sessionCookiePair = sessionSetCookie.split(';')[0];
  const loginJson = (await loginRes.json()) as {
    csrfToken: string;
    workspaces: Array<{ id: string }>;
  };
  assert.ok(loginJson.csrfToken);
  const wsId = loginJson.workspaces[0].id;

  // Session restoration + CSRF token recovery after page reload
  const sessionRes = await fetch(`${apiOriginUrl}/api/v1/auth/session`, {
    headers: {
      Host: 'creator-api.ronnproject.my.id',
      'X-Forwarded-Proto': 'https',
      Origin: FRONTEND_ORIGIN,
      Cookie: sessionCookiePair,
    },
  });
  assert.equal(sessionRes.status, 200);
  const sessionJson = (await sessionRes.json()) as { authenticated: boolean; csrfToken: string };
  assert.equal(sessionJson.authenticated, true);
  assert.ok(sessionJson.csrfToken && sessionJson.csrfToken.length >= 20);

  // Mutation without CSRF token fails; with CSRF token + same-site + exact origin succeeds
  const missingCsrf = await fetch(`${apiOriginUrl}/api/v1/workspaces/${wsId}/ideas`, {
    method: 'POST',
    headers: {
      Host: 'creator-api.ronnproject.my.id',
      'X-Forwarded-Proto': 'https',
      Origin: FRONTEND_ORIGIN,
      'Sec-Fetch-Site': 'same-site',
      Cookie: sessionCookiePair,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ title: 'Should fail without CSRF', topic: 'Test', hookAngle: 'Test' }),
  });
  assert.equal(missingCsrf.status, 403);

  // Direct media upload to API hostname (multipart/form-data)
  const form = new FormData();
  const srtBytes = Buffer.from('1\n00:00:00,000 --> 00:00:02,000\nSplit origin test subtitle.\n', 'utf8');
  form.append('file', new Blob([srtBytes], { type: 'application/x-subrip' }), 'split-test.srt');
  form.append('type', 'CAPTIONS_SRT');

  const uploadRes = await fetch(`${apiOriginUrl}/api/v1/workspaces/${wsId}/assets/upload`, {
    method: 'POST',
    headers: {
      Host: 'creator-api.ronnproject.my.id',
      'X-Forwarded-Proto': 'https',
      Origin: FRONTEND_ORIGIN,
      'Sec-Fetch-Site': 'same-site',
      Cookie: sessionCookiePair,
      'X-CSRF-Token': sessionJson.csrfToken,
    },
    body: form,
  });
  assert.equal(uploadRes.status, 201);
  const uploadJson = (await uploadRes.json()) as { asset: { id: string } };
  const assetId = uploadJson.asset.id;

  // Signed media download URL points to API_URL and exposes Content-Disposition
  const downloadAccessRes = await fetch(
    `${apiOriginUrl}/api/v1/workspaces/${wsId}/assets/${assetId}/access-url?download=1`,
    {
      headers: {
        Host: 'creator-api.ronnproject.my.id',
        'X-Forwarded-Proto': 'https',
        Origin: FRONTEND_ORIGIN,
        Cookie: sessionCookiePair,
      },
    }
  );
  assert.equal(downloadAccessRes.status, 200);
  const downloadAccessJson = (await downloadAccessRes.json()) as { url: string };
  assert.ok(downloadAccessJson.url.startsWith(`${API_ORIGIN}/api/v1/assets/stream?token=`));

  const downloadRes = await fetch(`${apiOriginUrl}${downloadAccessJson.url.slice(API_ORIGIN.length)}`, {
    headers: {
      Host: 'creator-api.ronnproject.my.id',
      'X-Forwarded-Proto': 'https',
      Origin: FRONTEND_ORIGIN,
    },
  });
  assert.equal(downloadRes.status, 200);
  assert.ok((downloadRes.headers.get('content-disposition') || '').includes('attachment'));
  assert.equal(downloadRes.headers.get('access-control-allow-origin'), FRONTEND_ORIGIN);

  // Signed inline playback URL supports HTTP 206 byte-range streaming
  const inlineAccessRes = await fetch(
    `${apiOriginUrl}/api/v1/workspaces/${wsId}/assets/${assetId}/access-url`,
    {
      headers: {
        Host: 'creator-api.ronnproject.my.id',
        'X-Forwarded-Proto': 'https',
        Origin: FRONTEND_ORIGIN,
        Cookie: sessionCookiePair,
      },
    }
  );
  assert.equal(inlineAccessRes.status, 200);
  const inlineAccessJson = (await inlineAccessRes.json()) as { url: string };
  const rangeRes = await fetch(`${apiOriginUrl}${inlineAccessJson.url.slice(API_ORIGIN.length)}`, {
    headers: {
      Host: 'creator-api.ronnproject.my.id',
      'X-Forwarded-Proto': 'https',
      Origin: FRONTEND_ORIGIN,
      Range: 'bytes=0-9',
    },
  });
  assert.equal(rangeRes.status, 206);
  assert.ok((rangeRes.headers.get('content-range') || '').startsWith('bytes 0-9/'));
  assert.equal(rangeRes.headers.get('accept-ranges'), 'bytes');
  assert.equal(rangeRes.headers.get('access-control-allow-origin'), FRONTEND_ORIGIN);

  // OAuth callback URL points to API subdomain; callback HTML targets FRONTEND_ORIGIN for postMessage & fallback
  assert.equal(getPlatformOAuthCallbackUrl('youtube'), `${API_ORIGIN}/auth/callback/youtube`);
  const cbRes = await fetch(`${apiOriginUrl}/auth/callback/youtube?error=access_denied`, {
    headers: {
      Host: 'creator-api.ronnproject.my.id',
      'X-Forwarded-Proto': 'https',
    },
  });
  assert.equal(cbRes.status, 400);
  const cbHtml = await cbRes.text();
  assert.ok(cbHtml.includes(JSON.stringify(FRONTEND_ORIGIN)));
  assert.ok(cbHtml.includes(JSON.stringify(`${FRONTEND_ORIGIN}/connections`)));
});

test('15. Vercel configuration enforces SPA fallback without API proxy and split-origin CSP', () => {
  const vercelCfg = JSON.parse(fs.readFileSync(path.resolve('vercel.json'), 'utf8')) as {
    framework: string;
    buildCommand: string;
    outputDirectory: string;
    rewrites: Array<{ source: string; destination: string }>;
    headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
  };

  assert.equal(vercelCfg.framework, 'vite');
  assert.equal(vercelCfg.buildCommand, 'bun run build');
  assert.equal(vercelCfg.outputDirectory, 'dist');
  assert.deepEqual(vercelCfg.rewrites, [{ source: '/(.*)', destination: '/index.html' }]);

  const allHeaders = vercelCfg.headers[0]?.headers || [];
  const csp = allHeaders.find((h) => h.key === 'Content-Security-Policy')?.value || '';
  const hsts = allHeaders.find((h) => h.key === 'Strict-Transport-Security')?.value || '';
  assert.ok(csp.includes(`connect-src 'self' ${API_ORIGIN}`));
  assert.ok(csp.includes(`media-src 'self' blob: ${API_ORIGIN}`));
  assert.equal(hsts.includes('includeSubDomains'), false);
});

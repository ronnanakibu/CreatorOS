import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPlatformOAuthUrl,
  exchangeOAuthCode,
  normalizeInstagramAccountType,
  SocialAdapterError,
  type HttpResponseLike,
  type HttpTransport,
} from './services/socialAdapters';
import { getPlatformIntegrationsSnapshot } from './services/socialCapabilities';
import type { SocialConnectionRecord } from '../shared/domain';

function jsonResponse(body: unknown, status = 200): HttpResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function withMetaEnv<T>(fn: () => Promise<T>, overrides: Record<string, string | undefined> = {}): Promise<T> {
  const keys = [
    'META_APP_ID',
    'META_APP_SECRET',
    'META_GRAPH_API_VERSION',
    'META_APP_AUDITED',
    'META_FACEBOOK_PAGE_ID',
  ];
  const prev: Record<string, string | undefined> = {};
  for (const k of keys) prev[k] = process.env[k];

  process.env.META_APP_ID = overrides.META_APP_ID ?? 'meta_app_id_test';
  process.env.META_APP_SECRET = overrides.META_APP_SECRET ?? 'super_secret_meta_app_secret_12345';
  process.env.META_GRAPH_API_VERSION = overrides.META_GRAPH_API_VERSION ?? 'v22.0';
  if (overrides.META_APP_AUDITED !== undefined) {
    process.env.META_APP_AUDITED = overrides.META_APP_AUDITED;
  } else {
    delete process.env.META_APP_AUDITED;
  }
  if (overrides.META_FACEBOOK_PAGE_ID !== undefined) {
    process.env.META_FACEBOOK_PAGE_ID = overrides.META_FACEBOOK_PAGE_ID;
  } else {
    delete process.env.META_FACEBOOK_PAGE_ID;
  }

  return fn().finally(() => {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  });
}

test('normalizeInstagramAccountType maps confirmed types and treats missing/unknown as UNKNOWN', () => {
  assert.equal(normalizeInstagramAccountType('BUSINESS'), 'PROFESSIONAL_BUSINESS');
  assert.equal(normalizeInstagramAccountType('CREATOR'), 'PROFESSIONAL_CREATOR');
  assert.equal(normalizeInstagramAccountType('MEDIA_CREATOR'), 'PROFESSIONAL_CREATOR');
  assert.equal(normalizeInstagramAccountType('personal'), 'PERSONAL');
  assert.equal(normalizeInstagramAccountType(undefined), 'UNKNOWN');
  assert.equal(normalizeInstagramAccountType(null), 'UNKNOWN');
  assert.equal(normalizeInstagramAccountType('SOMETHING_ELSE'), 'UNKNOWN');
});

test('Instagram OAuth discovers @halo.nalartekno linked to Nalar Tekno without requesting account_type on IGUser', async () => {
  await withMetaEnv(async () => {
    const requestedUrls: string[] = [];
    const transport: HttpTransport = async (url) => {
      requestedUrls.push(url);
      if (url.includes('/oauth/access_token')) {
        return jsonResponse({ access_token: 'ig_secret_token_abc', expires_in: 3600 });
      }
      if (url.includes('/me/permissions')) {
        return jsonResponse({
          data: [
            { permission: 'pages_show_list', status: 'granted' },
            { permission: 'instagram_basic', status: 'granted' },
            { permission: 'instagram_content_publish', status: 'granted' },
            { permission: 'instagram_manage_insights', status: 'granted' },
            { permission: 'instagram_manage_comments', status: 'granted' },
          ],
        });
      }
      if (url.includes('/me/accounts')) {
        assert.equal(url.includes('account_type'), false, 'Must not request account_type on graph.facebook.com IGUser');
        return jsonResponse({
          data: [
            {
              id: 'page_nalar_tekno',
              name: 'Nalar Tekno',
              instagram_business_account: {
                id: '17841400000000001',
                username: 'halo.nalartekno',
                name: 'Nalar Tekno',
              },
            },
          ],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const result = await exchangeOAuthCode(
      {
        platform: 'instagram',
        code: 'oauth_code_123',
        codeVerifier: 'verifier_123',
        redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
      },
      transport
    );

    assert.equal(result.accountId, '17841400000000001');
    assert.equal(result.accountHandle, '@halo.nalartekno');
    assert.equal(result.accountType, 'PROFESSIONAL', 'Omitted IGUser.account_type must classify as PROFESSIONAL, not PROFESSIONAL_BUSINESS');
    assert.equal(result.appAudited, false, 'appAudited must not be inferred from instagram_content_publish');
    assert.ok(result.grantedScopes.includes('pages_show_list'));
    assert.ok(result.grantedScopes.includes('instagram_basic'));
    assert.ok(requestedUrls.some((u) => u.includes('/v22.0/me/accounts')));
  });
});

test('Instagram OAuth URL requests pages_read_engagement and preserves confirmed BUSINESS and CREATOR subtypes', async () => {
  await withMetaEnv(async () => {
    const authUrl = buildPlatformOAuthUrl({
      platform: 'instagram',
      state: 'state_123',
      codeChallenge: 'challenge_123',
      requestOrigin: 'https://studio.ronnproject.my.id',
    });
    assert.ok(authUrl.scopes.includes('pages_read_engagement'));
    assert.ok(authUrl.scopes.includes('pages_show_list'));
    assert.ok(authUrl.scopes.includes('instagram_manage_comments'));

    const runWithSubtype = async (rawType: 'BUSINESS' | 'CREATOR') => {
      const transport: HttpTransport = async (url) => {
        if (url.includes('/oauth/access_token')) {
          return jsonResponse({ access_token: 'tok_sub', expires_in: 3600 });
        }
        if (url.includes('/me/permissions')) {
          return jsonResponse({
            data: [
              { permission: 'pages_show_list', status: 'granted' },
              { permission: 'pages_read_engagement', status: 'granted' },
              { permission: 'instagram_basic', status: 'granted' },
              { permission: 'instagram_content_publish', status: 'granted' },
              { permission: 'instagram_manage_insights', status: 'granted' },
              { permission: 'instagram_manage_comments', status: 'granted' },
            ],
          });
        }
        return jsonResponse({
          data: [
            {
              id: 'page_sub',
              name: 'Nalar Tekno',
              instagram_business_account: {
                id: `ig_${rawType.toLowerCase()}`,
                username: 'halo.nalartekno',
                account_type: rawType,
              },
            },
          ],
        });
      };
      return exchangeOAuthCode(
        {
          platform: 'instagram',
          code: 'c',
          codeVerifier: 'v',
          redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
        },
        transport
      );
    };

    const biz = await runWithSubtype('BUSINESS');
    assert.equal(biz.accountType, 'PROFESSIONAL_BUSINESS');

    const creator = await runWithSubtype('CREATOR');
    assert.equal(creator.accountType, 'PROFESSIONAL_CREATOR');
  });
});

test('Instagram OAuth rejects connected_instagram_account without instagram_business_account with explicit diagnostic', async () => {
  await withMetaEnv(async () => {
    const transport: HttpTransport = async (url) => {
      if (url.includes('/oauth/access_token')) {
        return jsonResponse({ access_token: 'tok_conn_only', expires_in: 3600 });
      }
      if (url.includes('/me/permissions')) {
        return jsonResponse({
          data: [
            { permission: 'pages_show_list', status: 'granted' },
            { permission: 'instagram_basic', status: 'granted' },
          ],
        });
      }
      return jsonResponse({
        data: [
          {
            id: 'page_nt',
            name: 'Nalar Tekno',
            connected_instagram_account: {
              id: '17841499999999999',
              username: 'halo.nalartekno',
            },
          },
        ],
      });
    };

    await assert.rejects(
      () =>
        exchangeOAuthCode(
          {
            platform: 'instagram',
            code: 'c',
            codeVerifier: 'v',
            redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
          },
          transport
        ),
      (err: unknown) => {
        assert.ok(err instanceof SocialAdapterError);
        assert.equal(err.code, 'INSTAGRAM_ACCOUNT_NOT_LINKED');
        assert.match(err.message, /connected_instagram_account/);
        assert.match(err.message, /instagram_business_account/);
        assert.match(err.message, /Nalar Tekno/);
        return true;
      }
    );
  });
});

test('Instagram OAuth paginates /me/accounts and guards against duplicate pages', async () => {
  await withMetaEnv(async () => {
    let pageCalls = 0;
    const transport: HttpTransport = async (url) => {
      if (url.includes('/oauth/access_token')) {
        return jsonResponse({ access_token: 'ig_secret_token_page', expires_in: 3600 });
      }
      if (url.includes('/me/permissions')) {
        return jsonResponse({
          data: [
            { permission: 'pages_show_list', status: 'granted' },
            { permission: 'instagram_basic', status: 'granted' },
          ],
        });
      }
      if (url.includes('/me/accounts')) {
        pageCalls += 1;
        if (pageCalls === 1) {
          return jsonResponse({
            data: [{ id: 'page_1', name: 'Empty Page' }],
            paging: { next: 'https://graph.facebook.com/v22.0/me/accounts?after=cursor_2&access_token=ig_secret_token_page' },
          });
        }
        return jsonResponse({
          data: [
            { id: 'page_1', name: 'Empty Page' },
            {
              id: 'page_2',
              name: 'Nalar Tekno',
              instagram_business_account: {
                id: '17841400000000002',
                username: 'halo.nalartekno',
              },
            },
          ],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const result = await exchangeOAuthCode(
      {
        platform: 'instagram',
        code: 'oauth_code_page',
        codeVerifier: 'verifier_123',
        redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
      },
      transport
    );

    assert.equal(pageCalls, 2);
    assert.equal(result.accountId, '17841400000000002');
    assert.equal(result.accountHandle, '@halo.nalartekno');
  });
});

test('Instagram OAuth throws META_PAGE_PERMISSION_MISSING when core permissions are missing', async () => {
  await withMetaEnv(async () => {
    const transport: HttpTransport = async (url) => {
      if (url.includes('/oauth/access_token')) {
        return jsonResponse({ access_token: 'ig_secret_token_perm', expires_in: 3600 });
      }
      if (url.includes('/me/permissions')) {
        return jsonResponse({
          data: [
            { permission: 'pages_show_list', status: 'granted' },
            { permission: 'instagram_basic', status: 'declined' },
          ],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    await assert.rejects(
      () =>
        exchangeOAuthCode(
          {
            platform: 'instagram',
            code: 'oauth_code_perm',
            codeVerifier: 'verifier_123',
            redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
          },
          transport
        ),
      (err: unknown) => {
        assert.ok(err instanceof SocialAdapterError);
        assert.equal(err.code, 'META_PAGE_PERMISSION_MISSING');
        assert.match(err.message, /instagram_basic/);
        return true;
      }
    );
  });
});

test('Instagram OAuth never swallows Graph API 400 errors into @instagram-unverified', async () => {
  await withMetaEnv(async () => {
    const transport: HttpTransport = async (url) => {
      if (url.includes('/oauth/access_token')) {
        return jsonResponse({ access_token: 'ig_secret_token_err', expires_in: 3600 });
      }
      if (url.includes('/me/permissions')) {
        return jsonResponse({
          data: [
            { permission: 'pages_show_list', status: 'granted' },
            { permission: 'instagram_basic', status: 'granted' },
          ],
        });
      }
      if (url.includes('/me/accounts')) {
        return jsonResponse(
          {
            error: {
              message: '(#100) Tried accessing nonexisting field (account_type) on node type (IGUser)',
              type: 'OAuthException',
              code: 100,
            },
          },
          400
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    await assert.rejects(
      () =>
        exchangeOAuthCode(
          {
            platform: 'instagram',
            code: 'oauth_code_400',
            codeVerifier: 'verifier_123',
            redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
          },
          transport
        ),
      (err: unknown) => {
        assert.ok(err instanceof SocialAdapterError);
        assert.equal(err.statusCode, 400);
        assert.match(err.message, /#100|nonexisting field/);
        return true;
      }
    );
  });
});

test('Instagram OAuth classifies rate limits, 5xx errors, unlinked accounts, multiple accounts, and timeouts', async () => {
  await withMetaEnv(async () => {
    // 1. Rate limit
    await assert.rejects(
      () =>
        exchangeOAuthCode(
          {
            platform: 'instagram',
            code: 'c',
            codeVerifier: 'v',
            redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
          },
          async (url) => {
            if (url.includes('/oauth/access_token')) return jsonResponse({ access_token: 'tok' });
            if (url.includes('/me/permissions')) {
              return jsonResponse({
                data: [
                  { permission: 'pages_show_list', status: 'granted' },
                  { permission: 'instagram_basic', status: 'granted' },
                ],
              });
            }
            return jsonResponse({ error: { message: 'Rate limit exceeded', code: 4 } }, 429);
          }
        ),
      (err: unknown) => err instanceof SocialAdapterError && err.code === 'META_RATE_LIMITED' && err.retryable
    );

    // 2. 0 accounts linked
    await assert.rejects(
      () =>
        exchangeOAuthCode(
          {
            platform: 'instagram',
            code: 'c',
            codeVerifier: 'v',
            redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
          },
          async (url) => {
            if (url.includes('/oauth/access_token')) return jsonResponse({ access_token: 'tok' });
            if (url.includes('/me/permissions')) {
              return jsonResponse({
                data: [
                  { permission: 'pages_show_list', status: 'granted' },
                  { permission: 'instagram_basic', status: 'granted' },
                ],
              });
            }
            return jsonResponse({ data: [{ id: 'page_only', name: 'Nalar Tekno' }] });
          }
        ),
      (err: unknown) => err instanceof SocialAdapterError && err.code === 'INSTAGRAM_ACCOUNT_NOT_LINKED'
    );

    // 3. Multiple accounts linked
    await assert.rejects(
      () =>
        exchangeOAuthCode(
          {
            platform: 'instagram',
            code: 'c',
            codeVerifier: 'v',
            redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
          },
          async (url) => {
            if (url.includes('/oauth/access_token')) return jsonResponse({ access_token: 'tok' });
            if (url.includes('/me/permissions')) {
              return jsonResponse({
                data: [
                  { permission: 'pages_show_list', status: 'granted' },
                  { permission: 'instagram_basic', status: 'granted' },
                ],
              });
            }
            return jsonResponse({
              data: [
                { id: 'p1', name: 'Page 1', instagram_business_account: { id: 'ig_1', username: 'one' } },
                { id: 'p2', name: 'Page 2', instagram_business_account: { id: 'ig_2', username: 'two' } },
              ],
            });
          }
        ),
      (err: unknown) => err instanceof SocialAdapterError && err.code === 'INSTAGRAM_MULTIPLE_ACCOUNTS_FOUND'
    );

    // 4. 5xx retryable
    await assert.rejects(
      () =>
        exchangeOAuthCode(
          {
            platform: 'instagram',
            code: 'c',
            codeVerifier: 'v',
            redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
          },
          async (url) => {
            if (url.includes('/oauth/access_token')) return jsonResponse({ access_token: 'tok' });
            if (url.includes('/me/permissions')) {
              return jsonResponse({
                data: [
                  { permission: 'pages_show_list', status: 'granted' },
                  { permission: 'instagram_basic', status: 'granted' },
                ],
              });
            }
            return jsonResponse({ error: { message: 'Temporary Meta outage' } }, 503);
          }
        ),
      (err: unknown) => err instanceof SocialAdapterError && err.retryable
    );

    // 5. AbortError -> META_GRAPH_TIMEOUT
    await assert.rejects(
      () =>
        exchangeOAuthCode(
          {
            platform: 'instagram',
            code: 'c',
            codeVerifier: 'v',
            redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
          },
          async (url) => {
            if (url.includes('/oauth/access_token')) return jsonResponse({ access_token: 'tok' });
            if (url.includes('/me/permissions')) {
              return jsonResponse({
                data: [
                  { permission: 'pages_show_list', status: 'granted' },
                  { permission: 'instagram_basic', status: 'granted' },
                ],
              });
            }
            const abortErr = new Error('The operation was aborted');
            abortErr.name = 'AbortError';
            throw abortErr;
          }
        ),
      (err: unknown) => err instanceof SocialAdapterError && err.code === 'META_GRAPH_TIMEOUT' && err.retryable
    );
  });
});

test('Instagram OAuth redacts access_token and META_APP_SECRET from errors', async () => {
  await withMetaEnv(async () => {
    const transport: HttpTransport = async (url) => {
      if (url.includes('/oauth/access_token')) {
        return jsonResponse({ access_token: 'top_secret_access_token_xyz', expires_in: 3600 });
      }
      if (url.includes('/me/permissions')) {
        return jsonResponse(
          {
            error: {
              message: 'Failed calling https://graph.facebook.com/v22.0/me?access_token=top_secret_access_token_xyz',
              code: 190,
            },
          },
          401
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    await assert.rejects(
      () =>
        exchangeOAuthCode(
          {
            platform: 'instagram',
            code: 'c',
            codeVerifier: 'v',
            redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
          },
          transport
        ),
      (err: unknown) => {
        assert.ok(err instanceof SocialAdapterError);
        assert.equal(err.message.includes('top_secret_access_token_xyz'), false);
        assert.equal(err.message.includes('super_secret_meta_app_secret_12345'), false);
        return true;
      }
    );
  });
});

test('Instagram OAuth respects META_APP_AUDITED=true and capability registry rejects legacy unverified handles', async () => {
  await withMetaEnv(
    async () => {
      const transport: HttpTransport = async (url) => {
        if (url.includes('/oauth/access_token')) {
          return jsonResponse({ access_token: 'tok_audited', expires_in: 3600 });
        }
        if (url.includes('/me/permissions')) {
          return jsonResponse({
            data: [
              { permission: 'pages_show_list', status: 'granted' },
              { permission: 'instagram_basic', status: 'granted' },
            ],
          });
        }
        if (url.includes('/me/accounts')) {
          return jsonResponse({
            data: [
              {
                id: 'page_nt',
                name: 'Nalar Tekno',
                instagram_business_account: { id: 'ig_nt', username: 'halo.nalartekno' },
              },
            ],
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      };

      const result = await exchangeOAuthCode(
        {
          platform: 'instagram',
          code: 'c',
          codeVerifier: 'v',
          redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
        },
        transport
      );
      assert.equal(result.appAudited, true);

      const legacyBrokenRecord: SocialConnectionRecord = {
        id: 'conn_legacy',
        workspaceId: 'ws_1',
        platform: 'instagram',
        status: 'CONNECTED',
        accountId: 'ig_unverified_account',
        accountHandle: '@instagram-unverified',
        accountName: 'Instagram Account',
        accountType: 'PERSONAL',
        grantedScopes: ['instagram_basic'],
        appAudited: false,
        encryptedAccessToken: {
          algorithm: 'aes-256-gcm',
          iv: 'a',
          authTag: 'b',
          ciphertext: 'c',
          keyVersion: 1,
        },
        encryptedRefreshToken: null,
        tokenExpiresAt: null,
        lastVerifiedAt: new Date().toISOString(),
        lastError: null,
        connectedBy: 'usr_1',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const snapshots = getPlatformIntegrationsSnapshot([legacyBrokenRecord], 'https://studio.ronnproject.my.id');
      const igSnap = snapshots.find((s) => s.platform === 'instagram');
      assert.ok(igSnap);
      assert.equal(igSnap.connectionStatus, 'CAPABILITY_UNAVAILABLE');
      assert.equal(igSnap.accountHandle, null);
      assert.equal(igSnap.accountType, 'UNKNOWN');
      assert.match(igSnap.capabilities[0].explanation, /Unknown \/ Verification Required/);

      const makeRecord = (
        accountType: SocialConnectionRecord['accountType'],
        grantedScopes: string[]
      ): SocialConnectionRecord => ({
        ...legacyBrokenRecord,
        id: `conn_${accountType}`,
        accountId: '17841400000000001',
        accountHandle: '@halo.nalartekno',
        accountName: 'Nalar Tekno',
        accountType,
        grantedScopes,
      });

      // Missing pages_read_engagement only gates commentsRead, keeping PROFESSIONAL eligible for publish + insights
      const missingEngageSnap = getPlatformIntegrationsSnapshot(
        [
          makeRecord('PROFESSIONAL', [
            'pages_show_list',
            'instagram_basic',
            'instagram_content_publish',
            'instagram_manage_insights',
            'instagram_manage_comments',
          ]),
        ],
        'https://studio.ronnproject.my.id'
      ).find((s) => s.platform === 'instagram')!;
      assert.equal(missingEngageSnap.connectionStatus, 'CONNECTED');
      assert.equal(missingEngageSnap.accountType, 'PROFESSIONAL');
      assert.equal(missingEngageSnap.capabilities.find((c) => c.key === 'videoPublish')?.state, 'supported');
      assert.equal(missingEngageSnap.capabilities.find((c) => c.key === 'videoInsights')?.state, 'supported');
      const commentsCap = missingEngageSnap.capabilities.find((c) => c.key === 'commentsRead')!;
      assert.equal(commentsCap.state, 'app_review_required');
      assert.match(commentsCap.explanation, /pages_read_engagement/);

      // Full scopes including pages_read_engagement enables commentsRead for PROFESSIONAL, CREATOR, and BUSINESS
      for (const acctType of ['PROFESSIONAL', 'PROFESSIONAL_CREATOR', 'PROFESSIONAL_BUSINESS'] as const) {
        const fullSnap = getPlatformIntegrationsSnapshot(
          [
            makeRecord(acctType, [
              'pages_show_list',
              'pages_read_engagement',
              'instagram_basic',
              'instagram_content_publish',
              'instagram_manage_insights',
              'instagram_manage_comments',
            ]),
          ],
          'https://studio.ronnproject.my.id'
        ).find((s) => s.platform === 'instagram')!;
        assert.equal(fullSnap.connectionStatus, 'CONNECTED');
        assert.equal(fullSnap.accountType, acctType);
        assert.equal(fullSnap.capabilities.find((c) => c.key === 'videoPublish')?.state, 'supported');
        assert.equal(fullSnap.capabilities.find((c) => c.key === 'videoInsights')?.state, 'supported');
        assert.equal(fullSnap.capabilities.find((c) => c.key === 'commentsRead')?.state, 'supported');
      }
    },
    { META_APP_AUDITED: 'true' }
  );
});

test('Direct Page fallback discovers @halo.nalartekno when /me/accounts returns empty and preserves Facebook User Access Token', async () => {
  await withMetaEnv(
    async () => {
      const requestedUrls: string[] = [];
      const transport: HttpTransport = async (url) => {
        requestedUrls.push(url);
        if (url.includes('/oauth/access_token')) {
          return jsonResponse({ access_token: 'fb_user_access_token_keep_me', expires_in: 5184000 });
        }
        if (url.includes('/me/permissions')) {
          return jsonResponse({
            data: [
              { permission: 'pages_show_list', status: 'granted' },
              { permission: 'pages_read_engagement', status: 'granted' },
              { permission: 'instagram_basic', status: 'granted' },
              { permission: 'instagram_content_publish', status: 'granted' },
              { permission: 'instagram_manage_insights', status: 'granted' },
              { permission: 'instagram_manage_comments', status: 'granted' },
            ],
          });
        }
        if (url.includes('/me/accounts')) {
          return jsonResponse({ data: [] });
        }
        if (url.includes('/1391897167350148?')) {
          const parsedUrl = new URL(url);
          const fields = parsedUrl.searchParams.get('fields') || '';
          assert.equal(fields.includes('access_token'), false, 'Must not request Page access_token in fields');
          return jsonResponse({
            id: '1391897167350148',
            name: 'Nalar Tekno',
            access_token: 'page_token_must_not_replace_user_token',
            instagram_business_account: {
              id: '17841457160450099',
              username: 'halo.nalartekno',
              name: 'Nalar Tekno',
            },
            connected_instagram_account: {
              id: '17841457160450099',
              username: 'halo.nalartekno',
              name: 'Nalar Tekno',
            },
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      };

      const result = await exchangeOAuthCode(
        {
          platform: 'instagram',
          code: 'oauth_code_direct',
          codeVerifier: 'v',
          redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
        },
        transport
      );

      assert.equal(result.accountId, '17841457160450099');
      assert.equal(result.accountHandle, '@halo.nalartekno');
      assert.equal(result.accountType, 'PROFESSIONAL');
      assert.equal(result.accessToken, 'fb_user_access_token_keep_me');
      assert.ok(requestedUrls.some((u) => u.includes('/v22.0/me/accounts')));
      assert.ok(requestedUrls.some((u) => u.includes('/v22.0/1391897167350148?')));
    },
    { META_FACEBOOK_PAGE_ID: '1391897167350148' }
  );
});

test('Direct Page fallback handles mismatch, unlinked, connected-only, permission, 400, 404, 429, timeout, and invalid Page ID', async () => {
  // 1. Invalid non-numeric META_FACEBOOK_PAGE_ID
  await withMetaEnv(
    async () => {
      await assert.rejects(
        () =>
          exchangeOAuthCode(
            {
              platform: 'instagram',
              code: 'c',
              codeVerifier: 'v',
              redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
            },
            async (url) => {
              if (url.includes('/oauth/access_token')) return jsonResponse({ access_token: 'user_tok' });
              return jsonResponse({
                data: [
                  { permission: 'pages_show_list', status: 'granted' },
                  { permission: 'instagram_basic', status: 'granted' },
                ],
              });
            }
          ),
        (err: unknown) => err instanceof SocialAdapterError && err.code === 'META_INVALID_PAGE_ID'
      );
    },
    { META_FACEBOOK_PAGE_ID: 'not-numeric-page-id' }
  );

  await withMetaEnv(
    async () => {
      const baseTransport = (directHandler: () => Promise<ReturnType<typeof jsonResponse>>): HttpTransport => async (url) => {
        if (url.includes('/oauth/access_token')) return jsonResponse({ access_token: 'user_tok' });
        if (url.includes('/me/permissions')) {
          return jsonResponse({
            data: [
              { permission: 'pages_show_list', status: 'granted' },
              { permission: 'instagram_basic', status: 'granted' },
            ],
          });
        }
        if (url.includes('/me/accounts')) return jsonResponse({ data: [] });
        if (url.includes('/1391897167350148?')) return directHandler();
        throw new Error(`Unexpected URL: ${url}`);
      };

      // 2. Page ID mismatch
      await assert.rejects(
        () =>
          exchangeOAuthCode(
            {
              platform: 'instagram',
              code: 'c',
              codeVerifier: 'v',
              redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
            },
            baseTransport(async () =>
              jsonResponse({
                id: '9999999999999999',
                name: 'Wrong Page',
                instagram_business_account: { id: 'ig_1', username: 'wrong' },
              })
            )
          ),
        (err: unknown) => err instanceof SocialAdapterError && err.code === 'INSTAGRAM_PAGE_ID_MISMATCH'
      );

      // 3. Valid Page with no Instagram relationship
      await assert.rejects(
        () =>
          exchangeOAuthCode(
            {
              platform: 'instagram',
              code: 'c',
              codeVerifier: 'v',
              redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
            },
            baseTransport(async () => jsonResponse({ id: '1391897167350148', name: 'Nalar Tekno' }))
          ),
        (err: unknown) => err instanceof SocialAdapterError && err.code === 'INSTAGRAM_ACCOUNT_NOT_LINKED'
      );

      // 4. Direct Page returns only connected_instagram_account
      await assert.rejects(
        () =>
          exchangeOAuthCode(
            {
              platform: 'instagram',
              code: 'c',
              codeVerifier: 'v',
              redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
            },
            baseTransport(async () =>
              jsonResponse({
                id: '1391897167350148',
                name: 'Nalar Tekno',
                connected_instagram_account: { id: '17841457160450099', username: 'halo.nalartekno' },
              })
            )
          ),
        (err: unknown) =>
          err instanceof SocialAdapterError &&
          err.code === 'INSTAGRAM_ACCOUNT_NOT_LINKED' &&
          /connected_instagram_account/.test(err.message)
      );

      // 5. Permission failure (403)
      await assert.rejects(
        () =>
          exchangeOAuthCode(
            {
              platform: 'instagram',
              code: 'c',
              codeVerifier: 'v',
              redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
            },
            baseTransport(async () => jsonResponse({ error: { message: 'Missing page permission', code: 10 } }, 403))
          ),
        (err: unknown) => err instanceof SocialAdapterError && err.code === 'META_PAGE_ACCESS_DENIED'
      );

      // 6. Not found (404 / #803)
      await assert.rejects(
        () =>
          exchangeOAuthCode(
            {
              platform: 'instagram',
              code: 'c',
              codeVerifier: 'v',
              redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
            },
            baseTransport(async () =>
              jsonResponse({ error: { message: '(#803) Some of the aliases you requested do not exist', code: 803 } }, 404)
            )
          ),
        (err: unknown) => err instanceof SocialAdapterError && err.code === 'META_PAGE_NOT_FOUND'
      );

      // 7. Graph API HTTP 400
      await assert.rejects(
        () =>
          exchangeOAuthCode(
            {
              platform: 'instagram',
              code: 'c',
              codeVerifier: 'v',
              redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
            },
            baseTransport(async () =>
              jsonResponse({ error: { message: 'Invalid field', code: 100 } }, 400)
            )
          ),
        (err: unknown) => err instanceof SocialAdapterError && err.statusCode === 400
      );

      // 8. Graph API HTTP 429
      await assert.rejects(
        () =>
          exchangeOAuthCode(
            {
              platform: 'instagram',
              code: 'c',
              codeVerifier: 'v',
              redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
            },
            baseTransport(async () => jsonResponse({ error: { message: 'Rate limit', code: 4 } }, 429))
          ),
        (err: unknown) => err instanceof SocialAdapterError && err.code === 'META_RATE_LIMITED' && err.retryable
      );

      // 9. Graph API timeout
      await assert.rejects(
        () =>
          exchangeOAuthCode(
            {
              platform: 'instagram',
              code: 'c',
              codeVerifier: 'v',
              redirectUri: 'https://studio.ronnproject.my.id/auth/callback/instagram',
            },
            baseTransport(async () => {
              const abortErr = new Error('The operation was aborted');
              abortErr.name = 'AbortError';
              throw abortErr;
            })
          ),
        (err: unknown) => err instanceof SocialAdapterError && err.code === 'META_GRAPH_TIMEOUT' && err.retryable
      );
    },
    { META_FACEBOOK_PAGE_ID: '1391897167350148' }
  );
});

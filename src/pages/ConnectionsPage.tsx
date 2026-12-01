import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  Link2,
  Lock,
  RefreshCw,
  ShieldAlert,
  Unlink,
} from 'lucide-react';
import type {
  PlatformIntegrationSnapshot,
  PlatformKey,
  PublicSocialConnection,
} from '../../shared/domain';
import { AppShell } from '../components/AppShell';
import { useAuth } from '../context/AuthContext';
import { apiRequest, ApiError, getApiOrigin } from '../lib/api';

interface IntegrationsPayload {
  platforms: PlatformIntegrationSnapshot[];
  connections: PublicSocialConnection[];
}

export function ConnectionsPage() {
  const { activeWorkspace, isDemoSession } = useAuth();
  const [data, setData] = useState<IntegrationsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyPlatform, setBusyPlatform] = useState<PlatformKey | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedUri, setCopiedUri] = useState<string | null>(null);

  const loadIntegrations = useCallback(async () => {
    if (!activeWorkspace) return;
    setLoading(true);
    try {
      const res = await apiRequest<IntegrationsPayload>(`/workspaces/${activeWorkspace.id}/integrations`);
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load platform connections.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace]);

  useEffect(() => {
    loadIntegrations();
  }, [loadIntegrations]);

  const oauthPopupRef = useRef<Window | null>(null);

  // Listen for OAuth popup completion strictly from exact API origin + opened popup window (SEC-09)
  useEffect(() => {
    const expectedOrigin = getApiOrigin();
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== expectedOrigin) return;
      if (oauthPopupRef.current && event.source !== oauthPopupRef.current) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        oauthPopupRef.current = null;
        setNotice(`Connected ${String(event.data.platform || '').toUpperCase()} account successfully.`);
        setError(null);
        void loadIntegrations();
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        oauthPopupRef.current = null;
        setError(event.data.message || 'OAuth authorization could not complete.');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [loadIntegrations]);

  const handleConnect = async (platform: PlatformKey) => {
    if (!activeWorkspace) return;
    setError(null);
    setNotice(null);
    setBusyPlatform(platform);
    try {
      const { url } = await apiRequest<{ url: string }>(
        `/workspaces/${activeWorkspace.id}/integrations/${platform}/oauth/url`
      );
      const popup = window.open(url, `creator_os_oauth_${platform}`, 'width=600,height=720');
      if (!popup) {
        setError('Popup was blocked by your browser. Allow popups for Creator OS to authorize your account.');
      } else {
        oauthPopupRef.current = popup;
        setNotice(`Opened official ${platform.toUpperCase()} authorization window. Complete consent to connect.`);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to initialize OAuth connection.');
    } finally {
      setBusyPlatform(null);
    }
  };

  const handleRefresh = async (platform: PlatformKey) => {
    if (!activeWorkspace) return;
    setError(null);
    setNotice(null);
    setBusyPlatform(platform);
    try {
      await apiRequest(`/workspaces/${activeWorkspace.id}/integrations/${platform}/refresh`, {
        method: 'POST',
      });
      setNotice(`Refreshed ${platform.toUpperCase()} token cleanly.`);
      await loadIntegrations();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to refresh token.');
    } finally {
      setBusyPlatform(null);
    }
  };

  const handleDisconnect = async (platform: PlatformKey) => {
    if (!activeWorkspace) return;
    setError(null);
    setNotice(null);
    setBusyPlatform(platform);
    try {
      await apiRequest(`/workspaces/${activeWorkspace.id}/integrations/${platform}`, {
        method: 'DELETE',
      });
      setNotice(`Disconnected ${platform.toUpperCase()} account and cleared encrypted tokens.`);
      await loadIntegrations();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to disconnect account.');
    } finally {
      setBusyPlatform(null);
    }
  };

  const copyCallbackUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUri(url);
      setTimeout(() => setCopiedUri(null), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <AppShell breadcrumbs={[{ label: 'Connected Accounts' }]}>
      <div className="space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl lg:text-[28px] font-semibold text-[#F3F5F7]">
              Connected Social Accounts
            </h1>
            <p className="mt-1 text-sm text-[#A0AAB7]">
              Official OAuth 2.0 adapters for YouTube Shorts, Instagram Professional Reels, and TikTok. Manual Upload always works without connecting any account.
            </p>
          </div>
          <div className="text-xs text-[#707C8C]">
            Secrets stay strictly on the server · Tokens encrypted at rest (AES-256-GCM)
          </div>
        </div>

        {error && (
          <div role="alert" className="p-3.5 rounded-lg bg-[#2A161A] border border-[#F87171]/40 text-sm text-[#FCA5A5]">
            {error}
          </div>
        )}
        {notice && (
          <div role="status" className="p-3.5 rounded-lg bg-[#14241B] border border-[#4ADE80]/40 text-sm text-[#86EFAC]">
            {notice}
          </div>
        )}

        {isDemoSession && (
          <div className="p-4 rounded-xl bg-[#151A22] border border-[#F59E0B]/40 text-xs text-[#FDE68A] flex items-start gap-3">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            <p>
              Live OAuth connections are disabled inside the isolated DEMO workspace. Switch to a Live Account to connect real channels.
            </p>
          </div>
        )}

        {loading || !data ? (
          <div className="grid grid-cols-1 gap-5">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-52 rounded-xl bg-[#151A22] border border-[#2A3340] animate-pulse" />
            ))}
          </div>
        ) : (
          <div className="space-y-5">
            {data.platforms.map((platform) => {
              const connected = platform.connectionStatus === 'CONNECTED';
              const readyToConnect = platform.serverCredentialsConfigured && !connected;
              return (
                <section
                  key={platform.platform}
                  className="bg-[#151A22] border border-[#2A3340] rounded-xl p-6 space-y-5"
                >
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-[#2A3340] pb-4">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <Link2 className="w-4 h-4 text-[#8B7CFF]" />
                        <h2 className="font-display text-lg font-semibold text-[#F3F5F7]">
                          {platform.displayName}
                        </h2>
                        <span
                          className={`text-[11px] font-mono px-2 py-0.5 rounded border ${
                            connected
                              ? 'bg-[#14241B] border-[#4ADE80]/40 text-[#86EFAC]'
                              : readyToConnect
                                ? 'bg-[#1B222D] border-[#8B7CFF]/40 text-[#C4B5FD]'
                                : 'bg-[#0D1015] border-[#2A3340] text-[#F59E0B]'
                          }`}
                        >
                          {platform.connectionStatus}
                        </span>
                      </div>
                      <p className="text-xs text-[#A0AAB7]">
                        {platform.accountHandle
                          ? `Connected account: ${platform.accountHandle} (${
                              platform.accountType === 'UNKNOWN'
                                ? 'Unknown / Verification Required'
                                : platform.accountType === 'PERSONAL'
                                  ? 'Personal (Unsupported)'
                                  : platform.accountType === 'PROFESSIONAL'
                                    ? 'Professional Account (type not returned by Meta)'
                                    : platform.accountType === 'PROFESSIONAL_CREATOR'
                                      ? 'Professional Creator'
                                      : platform.accountType === 'PROFESSIONAL_BUSINESS'
                                        ? 'Professional Business'
                                        : platform.accountType || 'CHANNEL'
                            })`
                          : platform.accountType === 'UNKNOWN' && platform.connectionStatus === 'CAPABILITY_UNAVAILABLE'
                            ? 'Account verification status: Unknown / Verification Required. Reconnect via Facebook Login and select a linked Professional account.'
                            : platform.serverCredentialsConfigured
                              ? 'Server OAuth app configured. Ready for owner OAuth authorization.'
                              : 'Needs developer configuration on the server. Manual Upload remains fully usable.'}
                        {platform.graphApiVersion ? ` · Meta Graph ${platform.graphApiVersion}` : ''}
                        {platform.platform === 'instagram'
                          ? ` · App Review: ${platform.appAudited ? 'externally configured / verified' : 'unverified / external'}`
                          : ''}
                        {platform.platform === 'tiktok'
                          ? ` · Direct Post: ${platform.directPostEnabled ? 'ready' : 'locked'} · Inbox Upload: ${platform.inboxUploadEnabled ? 'ready' : 'locked'}`
                          : ''}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {connected ? (
                        <>
                          <button
                            type="button"
                            disabled={busyPlatform === platform.platform}
                            onClick={() => handleRefresh(platform.platform)}
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-[#1B222D] border border-[#2A3340] text-[#F3F5F7] hover:bg-[#232C3A]"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            <span>Refresh Token</span>
                          </button>
                          <button
                            type="button"
                            disabled={busyPlatform === platform.platform}
                            onClick={() => handleDisconnect(platform.platform)}
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-[#2A161A] border border-[#F87171]/40 text-[#FCA5A5] hover:opacity-90"
                          >
                            <Unlink className="w-3.5 h-3.5" />
                            <span>Disconnect</span>
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={
                            isDemoSession ||
                            !platform.serverCredentialsConfigured ||
                            busyPlatform === platform.platform
                          }
                          onClick={() => handleConnect(platform.platform)}
                          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors ${
                            platform.serverCredentialsConfigured && !isDemoSession
                              ? 'bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF]'
                              : 'bg-[#1B222D] text-[#707C8C] border border-[#2A3340] cursor-not-allowed'
                          }`}
                        >
                          {platform.serverCredentialsConfigured ? (
                            <ExternalLink className="w-3.5 h-3.5" />
                          ) : (
                            <Lock className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {platform.serverCredentialsConfigured
                              ? `Connect ${platform.displayName}`
                              : 'Needs Server OAuth Secrets'}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Exact OAuth Redirect Callback URI */}
                  <div className="p-3 rounded-lg bg-[#0D1015] border border-[#2A3340] flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[11px] uppercase tracking-wider text-[#707C8C]">
                        OAuth Redirect Callback URI
                      </p>
                      <p className="mt-0.5 text-xs font-mono text-[#F3F5F7] break-all">
                        {platform.callbackUrl}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => copyCallbackUrl(platform.callbackUrl)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs bg-[#151A22] border border-[#2A3340] text-[#A0AAB7] hover:text-[#F3F5F7] shrink-0"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>{copiedUri === platform.callbackUrl ? 'Copied' : 'Copy URI'}</span>
                    </button>
                  </div>

                  {/* Per-Platform Capability Registry */}
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
                    {platform.capabilities.map((cap) => (
                      <div
                        key={cap.key}
                        className="p-3.5 rounded-lg bg-[#0D1015] border border-[#2A3340] space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-[#F3F5F7]">{cap.label}</span>
                          {cap.state === 'supported' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-[#4ADE80] shrink-0" />
                          ) : (
                            <Lock className="w-3.5 h-3.5 text-[#707C8C] shrink-0" />
                          )}
                        </div>
                        <p className="text-[11px] font-mono text-[#8B7CFF]">{cap.state}</p>
                        <p className="text-xs text-[#A0AAB7] leading-relaxed">{cap.explanation}</p>
                        {cap.requiredScopes.length > 0 && (
                          <p className="text-[11px] font-mono text-[#707C8C] break-all">
                            Scopes: {cap.requiredScopes.join(', ')}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>

                  {/* Prerequisites */}
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-[#A0AAB7]">Owner Setup Prerequisites</p>
                    <ul className="list-disc pl-5 text-xs text-[#707C8C] space-y-1">
                      {platform.prerequisites.map((reqText, idx) => (
                        <li key={idx}>{reqText}</li>
                      ))}
                    </ul>
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>
    </AppShell>
  );
}

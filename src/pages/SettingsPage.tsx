import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  CheckCircle2,
  Copy,
  DatabaseBackup,
  Download,
  KeyRound,
  LogOut,
  Plus,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserMinus,
  Users,
} from 'lucide-react';
import type {
  AIProviderStatusSnapshot,
  AuditEvent,
  MigrationReport,
  PlatformIntegrationSnapshot,
  PlatformKey,
  Workspace,
  WorkspaceInvitation,
  WorkspaceQuotaConfig,
  WorkspaceRole,
  WorkspaceUsageSnapshot,
} from '../../shared/domain';
import { AppShell } from '../components/AppShell';
import { DualModeSwitch } from '../components/ModeToggle';
import { useAuth } from '../context/AuthContext';
import { apiRequest, ApiError, downloadAuthenticatedBlob, getApiOrigin } from '../lib/api';

type SettingsTab = 'channel' | 'modes' | 'team' | 'workspace';

interface MemberRow {
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
  joinedAt: string;
  email: string;
  displayName: string;
}

interface ActiveSessionInfo {
  id: string;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  userAgent: string;
  isCurrent: boolean;
}

interface BackupSummary {
  filename: string;
  sizeBytes: number;
  modifiedAt: string;
  workspaceId?: string;
  mediaCount?: number;
}

interface IssuedInviteBanner {
  email: string;
  role: WorkspaceRole;
  inviteToken: string;
  inviteUrl: string;
  deliveryNote: string;
}

const INVITABLE_ROLES: WorkspaceRole[] = ['ADMIN', 'EDITOR', 'ANALYST', 'VIEWER'];

export function SettingsPage() {
  const { user, activeWorkspace, updateActiveWorkspaceState, refreshSession, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const searchParams = new URLSearchParams(location.search);
  const urlInviteToken = searchParams.get('inviteToken') || '';

  const initialTab: SettingsTab = urlInviteToken
    ? 'team'
    : location.pathname.includes('/workspace')
      ? 'workspace'
      : 'channel';
  const [tab, setTab] = useState<SettingsTab>(initialTab);

  const [aiStatus, setAiStatus] = useState<AIProviderStatusSnapshot | null>(null);
  const [platforms, setPlatforms] = useState<PlatformIntegrationSnapshot[]>([]);
  const [busyPlatform, setBusyPlatform] = useState<PlatformKey | null>(null);
  const oauthPopupRef = useRef<Window | null>(null);

  // Channel defaults (Mockup Screen 6)
  const [defaultHashtags, setDefaultHashtags] = useState(
    activeWorkspace?.defaults.defaultHashtags || ''
  );
  const [captionToneNotes, setCaptionToneNotes] = useState(
    activeWorkspace?.defaults.captionToneNotes || ''
  );
  const [autoDeleteAfterPublish, setAutoDeleteAfterPublish] = useState(
    Boolean(activeWorkspace?.defaults.autoDeleteAssetAfterPublish)
  );
  const [savingDefaults, setSavingDefaults] = useState(false);
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [invitations, setInvitations] = useState<WorkspaceInvitation[]>([]);
  const [currentRole, setCurrentRole] = useState<WorkspaceRole>('OWNER');
  const [quotas, setQuotas] = useState<WorkspaceQuotaConfig | null>(null);
  const [usage, setUsage] = useState<WorkspaceUsageSnapshot | null>(null);
  const [sessions, setSessions] = useState<ActiveSessionInfo[]>([]);
  const [backups, setBackups] = useState<BackupSummary[]>([]);
  const [migrations, setMigrations] = useState<MigrationReport[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Workspace Settings form
  const [wsName, setWsName] = useState(activeWorkspace?.name || '');
  const [wsTz, setWsTz] = useState(activeWorkspace?.timezone || 'Asia/Jakarta');
  const [wsLang, setWsLang] = useState(activeWorkspace?.language || 'en');
  const [savingWs, setSavingWs] = useState(false);

  // Invite form & one-time token display
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<WorkspaceRole>('EDITOR');
  const [inviting, setInviting] = useState(false);
  const [issuedInvite, setIssuedInvite] = useState<IssuedInviteBanner | null>(null);

  // Explicit recipient invitation acceptance form
  const [acceptTokenInput, setAcceptTokenInput] = useState(urlInviteToken);
  const [acceptingInvite, setAcceptingInvite] = useState(false);

  // Owner-only transfer ownership
  const [transferTargetUserId, setTransferTargetUserId] = useState('');
  const [transferConfirmName, setTransferConfirmName] = useState('');
  const [transferringOwnership, setTransferringOwnership] = useState(false);

  // Backup restore state
  const [restoringFilename, setRestoringFilename] = useState<string | null>(null);

  // Owner-only delete confirmation
  const [deleteConfirmName, setDeleteConfirmName] = useState('');
  const [deletingWs, setDeletingWs] = useState(false);

  useEffect(() => {
    if (urlInviteToken) {
      setTab('team');
      setAcceptTokenInput(urlInviteToken);
    }
  }, [urlInviteToken]);

  const loadAll = useCallback(async () => {
    if (!activeWorkspace) return;
    setLoading(true);
    setError(null);
    try {
      const [intRes, audRes, memRes, sessRes] = await Promise.all([
        apiRequest<{ aiProvider: AIProviderStatusSnapshot; platforms: PlatformIntegrationSnapshot[] }>(
          `/workspaces/${activeWorkspace.id}/integrations`
        ),
        apiRequest<{ events: AuditEvent[] }>(`/workspaces/${activeWorkspace.id}/audit`),
        apiRequest<{
          currentRole: WorkspaceRole;
          members: MemberRow[];
          invitations: WorkspaceInvitation[];
          quotas: WorkspaceQuotaConfig;
          usage: WorkspaceUsageSnapshot;
        }>(`/workspaces/${activeWorkspace.id}/members`),
        apiRequest<{ sessions: ActiveSessionInfo[] }>('/auth/sessions').catch(() => ({
          sessions: [],
        })),
      ]);
      setAiStatus(intRes.aiProvider);
      setPlatforms(intRes.platforms || []);
      setDefaultHashtags(activeWorkspace.defaults.defaultHashtags || '');
      setCaptionToneNotes(activeWorkspace.defaults.captionToneNotes || '');
      setAutoDeleteAfterPublish(Boolean(activeWorkspace.defaults.autoDeleteAssetAfterPublish));
      setAuditEvents(audRes.events);
      setCurrentRole(memRes.currentRole);
      setMembers(memRes.members);
      setInvitations(memRes.invitations);
      setQuotas(memRes.quotas);
      setUsage(memRes.usage);
      setSessions(sessRes.sessions);
      setWsName(activeWorkspace.name);
      setWsTz(activeWorkspace.timezone);
      setWsLang(activeWorkspace.language);

      if (memRes.currentRole === 'OWNER' || memRes.currentRole === 'ADMIN') {
        const bRes = await apiRequest<{
          backups: BackupSummary[];
          migrationReports: MigrationReport[];
        }>(`/workspaces/${activeWorkspace.id}/backups`).catch(() => ({
          backups: [],
          migrationReports: [],
        }));
        setBackups(bRes.backups);
        setMigrations(bRes.migrationReports);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load settings.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace?.id]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace) return;
    setSavingWs(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ workspace: Workspace }>(
        `/workspaces/${activeWorkspace.id}`,
        {
          method: 'PATCH',
          body: { name: wsName.trim(), timezone: wsTz.trim(), language: wsLang.trim() },
        }
      );
      updateActiveWorkspaceState(res.workspace);
      setNotice('Workspace configuration saved.');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update workspace.');
    } finally {
      setSavingWs(false);
    }
  };

  const handleToggleWorkspaceAiKillSwitch = async () => {
    if (!activeWorkspace) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ workspace: Workspace }>(
        `/workspaces/${activeWorkspace.id}`,
        {
          method: 'PATCH',
          body: { aiKillSwitchEnabled: !activeWorkspace.aiKillSwitchEnabled },
        }
      );
      updateActiveWorkspaceState(res.workspace);
      setNotice(
        res.workspace.aiKillSwitchEnabled
          ? 'Workspace AI kill switch enabled — all optional AI endpoints blocked for this workspace.'
          : 'Workspace AI kill switch lifted (server-side AI configuration still governs availability).'
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to toggle workspace AI kill switch.');
    }
  };

  const handleInviteMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace || !inviteEmail.trim()) return;
    setInviting(true);
    setError(null);
    setNotice(null);
    setIssuedInvite(null);
    try {
      const res = await apiRequest<{
        invitation: WorkspaceInvitation;
        inviteToken: string;
        inviteUrl: string;
        deliveryNote: string;
      }>(`/workspaces/${activeWorkspace.id}/invitations`, {
        method: 'POST',
        body: { email: inviteEmail.trim(), role: inviteRole },
      });
      setInviteEmail('');
      setIssuedInvite({
        email: res.invitation.email,
        role: res.invitation.role,
        inviteToken: res.inviteToken,
        inviteUrl: res.inviteUrl,
        deliveryNote: res.deliveryNote,
      });
      setNotice(
        `One-time invitation link issued for ${res.invitation.email} as ${res.invitation.role}. Share it directly with the recipient.`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to send invitation.');
    } finally {
      setInviting(false);
    }
  };

  const handleAcceptInvitation = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = acceptTokenInput.trim();
    if (!cleaned) return;
    setAcceptingInvite(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ workspace: Workspace; membership: { role: WorkspaceRole } }>(
        '/invitations/accept',
        {
          method: 'POST',
          body: { token: cleaned },
        }
      );
      setAcceptTokenInput('');
      setNotice(`Joined workspace "${res.workspace.name}" as ${res.membership.role}.`);
      await refreshSession();
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to accept invitation token.');
    } finally {
      setAcceptingInvite(false);
    }
  };

  const handleRoleChange = async (userId: string, role: WorkspaceRole) => {
    if (!activeWorkspace) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/workspaces/${activeWorkspace.id}/members/${userId}`, {
        method: 'PATCH',
        body: { role },
      });
      setNotice('Member role updated.');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update member role.');
    }
  };

  const handleRemoveMember = async (userId: string, email: string) => {
    if (!activeWorkspace) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/workspaces/${activeWorkspace.id}/members/${userId}`, {
        method: 'DELETE',
      });
      setNotice(`Removed ${email} from this workspace.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to remove workspace member.');
    }
  };

  const handleTransferOwnership = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace || !transferTargetUserId) return;
    setTransferringOwnership(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/workspaces/${activeWorkspace.id}/transfer-ownership`, {
        method: 'POST',
        body: {
          targetUserId: transferTargetUserId,
          confirmWorkspaceName: transferConfirmName.trim(),
        },
      });
      setTransferTargetUserId('');
      setTransferConfirmName('');
      setNotice('Workspace ownership transferred. Your role is now ADMIN.');
      await refreshSession();
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Ownership transfer failed.');
    } finally {
      setTransferringOwnership(false);
    }
  };

  const handleRevokeInvitation = async (invitationId: string) => {
    if (!activeWorkspace) return;
    try {
      await apiRequest(`/workspaces/${activeWorkspace.id}/invitations/${invitationId}`, {
        method: 'DELETE',
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to revoke invitation.');
    }
  };

  const handleCreateBackup = async () => {
    if (!activeWorkspace) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/workspaces/${activeWorkspace.id}/backups`, { method: 'POST' });
      setNotice('Tenant-scoped verified workspace backup created (with media SHA-256 checksums).');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Backup creation failed.');
    }
  };

  const handleRestoreBackup = async (filename: string) => {
    if (!activeWorkspace) return;
    setRestoringFilename(filename);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/workspaces/${activeWorkspace.id}/backups/restore`, {
        method: 'POST',
        body: { filename },
      });
      setNotice(`Restored workspace "${activeWorkspace.name}" from verified snapshot ${filename}.`);
      await refreshSession();
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Workspace snapshot restore failed.');
    } finally {
      setRestoringFilename(null);
    }
  };

  const handleCopyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`Copied ${label} to clipboard.`);
    } catch {
      setError(`Could not access clipboard — please copy the ${label} manually.`);
    }
  };

  const handleExportWorkspace = async () => {
    if (!activeWorkspace) return;
    setError(null);
    try {
      await downloadAuthenticatedBlob(
        `/workspaces/${activeWorkspace.id}/export`,
        `creator-os-${activeWorkspace.id}-export.json`
      );
      setNotice('Downloaded workspace JSON data export.');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Workspace export failed.');
    }
  };

  const handleLogoutAllDevices = async () => {
    try {
      await apiRequest('/auth/logout-all', { method: 'POST' });
      await logout();
      navigate('/login');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to revoke all sessions.');
    }
  };

  const handleDeleteWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace) return;
    setDeletingWs(true);
    setError(null);
    try {
      await apiRequest(`/workspaces/${activeWorkspace.id}`, {
        method: 'DELETE',
        body: { confirmName: deleteConfirmName.trim() },
      });
      setDeleteConfirmName('');
      await refreshSession();
      navigate('/overview');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Workspace deletion failed.');
    } finally {
      setDeletingWs(false);
    }
  };

  useEffect(() => {
    const expectedOrigin = getApiOrigin();
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== expectedOrigin) return;
      if (oauthPopupRef.current && event.source !== oauthPopupRef.current) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        oauthPopupRef.current = null;
        setNotice(`Akun ${String(event.data.platform || '').toUpperCase()} berhasil tersambung.`);
        setError(null);
        void loadAll();
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        oauthPopupRef.current = null;
        setError(event.data.message || 'Otorisasi OAuth gagal diselesaikan.');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [loadAll]);

  const handleConnectPlatform = async (platform: PlatformKey) => {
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
        setError('Popup diblokir browser. Izinkan popup untuk menyambungkan akun.');
      } else {
        oauthPopupRef.current = popup;
        setNotice(`Jendela otorisasi ${platform.toUpperCase()} dibuka. Selesaikan login di popup.`);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal memulai koneksi OAuth.');
    } finally {
      setBusyPlatform(null);
    }
  };

  const handleDisconnectPlatform = async (platform: PlatformKey) => {
    if (!activeWorkspace) return;
    setError(null);
    setNotice(null);
    setBusyPlatform(platform);
    try {
      await apiRequest(`/workspaces/${activeWorkspace.id}/integrations/${platform}`, {
        method: 'DELETE',
      });
      setNotice(`Koneksi ${platform.toUpperCase()} diputuskan.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal memutuskan koneksi.');
    } finally {
      setBusyPlatform(null);
    }
  };

  const handleSaveChannelDefaults = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace) return;
    setSavingDefaults(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ workspace: Workspace }>(
        `/workspaces/${activeWorkspace.id}`,
        {
          method: 'PATCH',
          body: {
            defaults: {
              defaultHashtags: defaultHashtags.trim(),
              captionToneNotes: captionToneNotes.trim(),
              autoDeleteAssetAfterPublish: autoDeleteAfterPublish,
            },
          },
        }
      );
      updateActiveWorkspaceState(res.workspace);
      setNotice('Bawaan channel berhasil disimpan.');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal menyimpan bawaan channel.');
    } finally {
      setSavingDefaults(false);
    }
  };

  const aiAvailable = Boolean(
    aiStatus?.configuredOnServer && aiStatus?.enabled && !aiStatus?.workspaceKillSwitchEnabled
  );

  return (
    <AppShell breadcrumbs={[{ label: 'Settings' }]}>
      <div className="space-y-6 max-w-4xl">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-3xl lg:text-[34px] font-bold text-[#111A24] tracking-tight">
              Settings
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Akun tersambung, bawaan channel, batas AI, serta pengelolaan workspace & backup.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Link
              to="/assets"
              className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-[#111A24] font-medium hover:border-[#2454D8]"
            >
              Pustaka Video
            </Link>
            <Link
              to="/calendar"
              className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-[#111A24] font-medium hover:border-[#2454D8]"
            >
              Kalender
            </Link>
            <Link
              to="/comments"
              className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-[#111A24] font-medium hover:border-[#2454D8]"
            >
              Komentar
            </Link>
            <Link
              to="/channel-identity"
              className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-[#111A24] font-medium hover:border-[#2454D8]"
            >
              Identitas Channel
            </Link>
          </div>
        </div>

        {/* Tabs */}
        <div role="tablist" aria-label="Kategori pengaturan" className="flex items-center gap-1 overflow-x-auto pb-1 border-b border-slate-300">
          {(
            [
              ['channel', 'Akun & Bawaan'],
              ['modes', 'Mode & AI Companion'],
              ['team', `Tim & Kuota (${members.length})`],
              ['workspace', 'Workspace & Backup'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={`px-3.5 py-2 text-xs font-semibold rounded-t-lg whitespace-nowrap border-b-2 transition-colors ${
                tab === key
                  ? 'border-[#2454D8] text-[#111A24] bg-white'
                  : 'border-transparent text-slate-600 hover:text-[#111A24]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {error && (
          <div role="alert" className="p-3.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#B91C1C]">
            {error}
          </div>
        )}

        {notice && (
          <div role="status" className="p-3.5 rounded-xl bg-[#ECFDF5] border border-[#BBF7D0] text-sm text-[#15803D]">
            {notice}
          </div>
        )}

        {loading ? (
          <div className="h-60 rounded-xl bg-white/70 border border-slate-200 animate-pulse" />
        ) : tab === 'channel' ? (
          <div className="space-y-10">
            {/* Akun tersambung (Mockup Screen 6) */}
            <section className="space-y-3">
              <div className="flex items-baseline justify-between border-b-2 border-[#111A24] pb-2">
                <h2 className="font-display text-base font-bold text-[#111A24]">Akun tersambung</h2>
                <Link to="/connections" className="text-xs font-semibold text-[#2454D8] hover:underline">
                  Detail OAuth & Callback →
                </Link>
              </div>
              <div className="divide-y divide-slate-300 border-b border-slate-300">
                {(['youtube', 'instagram', 'tiktok'] as PlatformKey[]).map((key) => {
                  const snap = platforms.find((p) => p.platform === key);
                  const connected = snap?.connectionStatus === 'CONNECTED';
                  const name = key === 'youtube' ? 'YouTube' : key === 'instagram' ? 'Instagram' : 'TikTok';
                  const subText = connected
                    ? key === 'tiktok' && !snap?.directPostEnabled
                      ? 'Masuk draft lewat API'
                      : 'Upload dikirim lewat API'
                    : snap?.serverCredentialsConfigured
                      ? 'Belum tersambung — mode manual aktif'
                      : 'Kredensial server belum diatur — mode manual aktif';

                  return (
                    <div key={key} className="py-4 flex items-center justify-between gap-4">
                      <div className="flex items-start gap-8 sm:gap-14 min-w-0">
                        <span className="text-sm font-bold text-[#111A24] w-24 shrink-0">{name}</span>
                        <div className="min-w-0">
                          <p className={`text-sm font-semibold ${connected ? 'text-[#15803D]' : 'text-slate-600'}`}>
                            {connected ? 'Tersambung' : 'Belum tersambung'}
                            {snap?.accountHandle ? ` (${snap.accountHandle})` : ''}
                          </p>
                          <p className="text-xs text-slate-600 mt-0.5">{subText}</p>
                        </div>
                      </div>

                      {connected ? (
                        <button
                          type="button"
                          disabled={busyPlatform === key}
                          onClick={() => void handleDisconnectPlatform(key)}
                          className="px-4 py-2 rounded-lg border border-slate-400 bg-white/80 hover:bg-white text-xs font-semibold text-[#111A24] shrink-0"
                        >
                          Putuskan
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busyPlatform === key || !snap?.serverCredentialsConfigured}
                          onClick={() => void handleConnectPlatform(key)}
                          className="px-4 py-2 rounded-lg border border-slate-400 bg-white/80 hover:bg-white disabled:opacity-50 text-xs font-semibold text-[#111A24] shrink-0"
                        >
                          {snap?.serverCredentialsConfigured ? 'Hubungkan' : 'Manual'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Bawaan channel (Mockup Screen 6) */}
            <form onSubmit={handleSaveChannelDefaults} className="space-y-4">
              <div className="border-b-2 border-[#111A24] pb-2">
                <h2 className="font-display text-base font-bold text-[#111A24]">Bawaan channel</h2>
              </div>

              <div className="space-y-4">
                <div>
                  <label htmlFor="set-def-hashtags" className="block text-xs font-bold text-[#111A24] mb-1.5">
                    Tagar bawaan
                  </label>
                  <input
                    id="set-def-hashtags"
                    type="text"
                    value={defaultHashtags}
                    onChange={(e) => setDefaultHashtags(e.target.value)}
                    placeholder="#teknologi #penjelasan"
                    className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white text-sm text-[#111A24]"
                  />
                </div>

                <div>
                  <label htmlFor="set-def-tone" className="block text-xs font-bold text-[#111A24] mb-1.5">
                    Gaya bahasa untuk caption
                  </label>
                  <textarea
                    id="set-def-tone"
                    rows={3}
                    value={captionToneNotes}
                    onChange={(e) => setCaptionToneNotes(e.target.value)}
                    placeholder="Santai, jelas, satu ide per kalimat."
                    className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white text-sm text-[#111A24]"
                  />
                </div>

                <label className="inline-flex items-center gap-2.5 text-sm text-[#111A24] cursor-pointer min-h-[40px]">
                  <input
                    type="checkbox"
                    checked={autoDeleteAfterPublish}
                    onChange={(e) => setAutoDeleteAfterPublish(e.target.checked)}
                    className="w-4 h-4 rounded accent-[#2454D8]"
                  />
                  <span>Hapus file video dari server setelah semua platform selesai</span>
                </label>
              </div>

              <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-slate-600">
                  AI Companion:{' '}
                  <span className="font-semibold text-[#111A24]">
                    {aiAvailable ? `${aiStatus?.providerName || 'Aktif'}` : 'Nonaktif / fallback aturan lokal'}
                  </span>
                </p>

                <button
                  type="submit"
                  disabled={savingDefaults}
                  className="px-5 py-2.5 rounded-lg bg-[#2454D8] hover:bg-[#1D46B8] text-white text-xs font-bold disabled:opacity-50"
                >
                  {savingDefaults ? 'Menyimpan...' : 'Simpan bawaan'}
                </button>
              </div>
            </form>
          </div>
        ) : tab === 'modes' ? (
          <div className="space-y-6">
            {/* Four Independent Operating Modes */}
            <section className="bg-[#151A22] border border-[#2A3340] rounded-xl divide-y divide-[#2A3340]">
              <div className="p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="max-w-xl space-y-1">
                  <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                    1. Content Assistance Mode
                  </h2>
                  <p className="text-xs text-[#A0AAB7] leading-relaxed">
                    Manual mode powers Ideas, Research Vault, 8-Beat Scripts, and Storyboards with zero AI calls. AI API/Gateway remains locked until server-side credentials are enabled.
                  </p>
                </div>
                <DualModeSwitch
                  label="Content Assistance"
                  manualLabel="Manual (Active)"
                  futureLabel="AI API / Gateway"
                  futureDisabledReason={aiStatus?.explanation || 'Configure server-side AI provider secrets to unlock optional AI drafts.'}
                  activeValue={activeWorkspace?.defaults.contentAssistanceMode === 'AI_GATEWAY' && aiAvailable ? 'FUTURE' : 'MANUAL'}
                  futureAvailable={aiAvailable}
                  showConfigureLink={false}
                />
              </div>

              <div className="p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="max-w-xl space-y-1">
                  <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                    2. Platform Metadata Authoring Mode
                  </h2>
                  <p className="text-xs text-[#A0AAB7] leading-relaxed">
                    Independent per destination variant (YouTube Shorts, Instagram Reels, TikTok). Manual text and AI suggestions are stored separately — switching modes never overwrites manual edits.
                  </p>
                </div>
                <DualModeSwitch
                  label="Metadata Authoring"
                  manualLabel="Manual (Active)"
                  futureLabel="AI-assisted"
                  futureDisabledReason={aiStatus?.explanation || 'Requires an enabled server-side AI provider.'}
                  activeValue="MANUAL"
                  futureAvailable={aiAvailable}
                  showConfigureLink={false}
                />
              </div>

              <div className="p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="max-w-xl space-y-1">
                  <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                    3. Media & Video Intake Mode
                  </h2>
                  <p className="text-xs text-[#A0AAB7] leading-relaxed">
                    Creators upload finished master videos, platform renders, thumbnails, audio, and subtitles directly into private storage. Original files remain unmodified.
                  </p>
                </div>
                <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs font-medium text-[#C8F36A]">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Manual Upload (Primary Mode)</span>
                </div>
              </div>

              <div className="p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="max-w-xl space-y-1">
                  <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                    4. Publishing Delivery Mode
                  </h2>
                  <p className="text-xs text-[#A0AAB7] leading-relaxed">
                    Independent from AI metadata mode. Manual Upload ZIP handoff is always available; Official API delivery unlocks per connected platform in Connected Accounts.
                  </p>
                </div>
                <Link
                  to="/connections"
                  className="px-3.5 py-2 rounded-lg bg-[#1B222D] border border-[#2A3340] text-xs font-medium text-[#F3F5F7] hover:border-[#8B7CFF]"
                >
                  Inspect Official API Readiness →
                </Link>
              </div>
            </section>

            {/* AI Provider Boundary & Workspace Kill Switch */}
            {aiStatus && (
              <section className="bg-[#151A22] border border-[#2A3340] rounded-xl p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#8B7CFF]" />
                    <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                      Optional Server-Side AI Provider Boundary
                    </h2>
                  </div>
                  <span className="text-xs font-mono text-[#F59E0B]">{aiStatus.status}</span>
                </div>
                <p className="text-xs text-[#A0AAB7] leading-relaxed max-w-3xl">
                  {aiStatus.explanation}
                </p>
                <div className="p-4 rounded-lg bg-[#0D1015] border border-[#2A3340] space-y-2 text-xs">
                  <p className="font-medium text-[#F3F5F7]">
                    Server-Side Environment Variables (never pasted in browser forms):
                  </p>
                  <p className="font-mono text-[#A0AAB7] break-all">
                    {aiStatus.requiredSecretNames.join(', ')}
                  </p>
                </div>

                {(currentRole === 'OWNER' || currentRole === 'ADMIN') && (
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#2A3340]">
                    <div className="text-xs">
                      <p className="font-medium text-[#F3F5F7]">Workspace AI Kill Switch</p>
                      <p className="text-[#707C8C]">
                        Immediately blocks all optional AI requests for this workspace regardless of server configuration.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleToggleWorkspaceAiKillSwitch}
                      className={`px-3.5 py-2 rounded-lg text-xs font-semibold border ${
                        activeWorkspace?.aiKillSwitchEnabled
                          ? 'bg-[#2A161A] border-[#F87171]/50 text-[#FCA5A5]'
                          : 'bg-[#1B222D] border-[#2A3340] text-[#F3F5F7]'
                      }`}
                    >
                      {activeWorkspace?.aiKillSwitchEnabled ? 'Kill Switch ACTIVE (Click to Lift)' : 'Activate Workspace Kill Switch'}
                    </button>
                  </div>
                )}
              </section>
            )}
          </div>
        ) : tab === 'team' ? (
          <div className="space-y-6">
            {/* Quotas & Usage */}
            {quotas && usage && (
              <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-4 space-y-1">
                  <p className="text-xs text-[#A0AAB7]">Team Seats</p>
                  <p className="font-mono text-xl font-semibold text-[#F3F5F7]">
                    {usage.seatsUsed} / {quotas.maxSeats}
                  </p>
                </div>
                <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-4 space-y-1">
                  <p className="text-xs text-[#A0AAB7]">Monthly Publishes</p>
                  <p className="font-mono text-xl font-semibold text-[#F3F5F7]">
                    {usage.monthlyPublishesUsed} / {quotas.maxMonthlyPublishes}
                  </p>
                </div>
                <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-4 space-y-1">
                  <p className="text-xs text-[#A0AAB7]">Storage Used</p>
                  <p className="font-mono text-xl font-semibold text-[#F3F5F7]">
                    {(usage.storageBytesUsed / (1024 * 1024)).toFixed(1)} MB /{' '}
                    {Math.round(quotas.maxStorageBytes / (1024 * 1024))} MB
                  </p>
                </div>
                <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-4 space-y-1">
                  <p className="text-xs text-[#A0AAB7]">Monthly AI Calls</p>
                  <p className="font-mono text-xl font-semibold text-[#F3F5F7]">
                    {usage.monthlyAiRequestsUsed} / {quotas.maxMonthlyAiRequests}
                  </p>
                </div>
              </section>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Members List & Ownership Transfer */}
              <div className="lg:col-span-7 space-y-5">
                <section className="bg-[#151A22] border border-[#2A3340] rounded-xl overflow-hidden">
                  <div className="px-5 py-4 border-b border-[#2A3340] flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Users className="w-4 h-4 text-[#8B7CFF]" />
                      <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                        Workspace Members (Your role: {currentRole})
                      </h2>
                    </div>
                  </div>
                  <ul className="divide-y divide-[#2A3340]">
                    {members.map((m) => {
                      const isSelf = m.userId === user?.id;
                      const canManageMembers = currentRole === 'OWNER' || currentRole === 'ADMIN';
                      const canEditTargetRole =
                        canManageMembers &&
                        !isSelf &&
                        !(currentRole === 'ADMIN' && m.role === 'OWNER');
                      const allowedRoles: WorkspaceRole[] =
                        currentRole === 'OWNER'
                          ? ['OWNER', ...INVITABLE_ROLES]
                          : INVITABLE_ROLES;
                      const canRemoveTarget =
                        canEditTargetRole && !activeWorkspace?.isDemo && m.role !== 'OWNER';

                      return (
                        <li
                          key={m.userId}
                          className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                        >
                          <div>
                            <p className="text-sm font-medium text-[#F3F5F7]">
                              {m.displayName}{' '}
                              {isSelf && (
                                <span className="ml-1 font-mono text-[11px] text-[#8B7CFF]">(You)</span>
                              )}
                            </p>
                            <p className="text-[#707C8C]">{m.email}</p>
                          </div>
                          <div className="flex items-center gap-2">
                            {canEditTargetRole ? (
                              <select
                                aria-label={`Role for ${m.email}`}
                                value={m.role}
                                onChange={(e) =>
                                  handleRoleChange(m.userId, e.target.value as WorkspaceRole)
                                }
                                className="px-2.5 py-1.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs font-mono text-[#F3F5F7]"
                              >
                                {allowedRoles.map((r) => (
                                  <option key={r} value={r}>
                                    {r}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <span className="font-mono text-[#C8F36A]">{m.role}</span>
                            )}
                            {canRemoveTarget && (
                              <button
                                type="button"
                                onClick={() => handleRemoveMember(m.userId, m.email)}
                                aria-label={`Remove ${m.email}`}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#2A161A] border border-[#F87171]/40 text-[#FCA5A5] hover:bg-[#3A1B21]"
                              >
                                <UserMinus className="w-3.5 h-3.5" />
                                <span>Remove</span>
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>

                {/* Owner-only Transfer Ownership */}
                {currentRole === 'OWNER' && !activeWorkspace?.isDemo && members.length > 1 && (
                  <form
                    onSubmit={handleTransferOwnership}
                    className="bg-[#151A22] border border-[#F59E0B]/40 rounded-xl p-5 space-y-3"
                  >
                    <h3 className="font-display text-sm font-semibold text-[#FCD34D]">
                      Transfer Workspace Ownership (Owner Only)
                    </h3>
                    <p className="text-xs text-[#A0AAB7]">
                      Promotes another workspace member to OWNER and moves your role to ADMIN. Type{' '}
                      <span className="font-mono text-[#F3F5F7]">{activeWorkspace?.name}</span> to confirm.
                    </p>
                    <select
                      aria-label="New workspace owner"
                      value={transferTargetUserId}
                      onChange={(e) => setTransferTargetUserId(e.target.value)}
                      required
                      className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                    >
                      <option value="">Select target member…</option>
                      {members
                        .filter((m) => m.userId !== user?.id)
                        .map((m) => (
                          <option key={m.userId} value={m.userId}>
                            {m.displayName} ({m.email}) — {m.role}
                          </option>
                        ))}
                    </select>
                    <input
                      type="text"
                      value={transferConfirmName}
                      onChange={(e) => setTransferConfirmName(e.target.value)}
                      placeholder={activeWorkspace?.name || ''}
                      aria-label="Confirm workspace name for ownership transfer"
                      className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs text-[#F3F5F7]"
                    />
                    <button
                      type="submit"
                      disabled={
                        transferringOwnership ||
                        !transferTargetUserId ||
                        transferConfirmName.trim() !== activeWorkspace?.name
                      }
                      className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#F59E0B] text-[#0D1015] disabled:opacity-40"
                    >
                      {transferringOwnership ? 'Transferring…' : 'Transfer Ownership'}
                    </button>
                  </form>
                )}
              </div>

              {/* Invite Form, One-Time Token Banner, Accept Invite Form & Pending Invitations */}
              <div className="lg:col-span-5 space-y-5">
                <form
                  onSubmit={handleInviteMember}
                  className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-3"
                >
                  <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                    Invite Collaborator
                  </h2>
                  <p className="text-xs text-[#707C8C]">
                    Generates a single-use hashed invitation link for ADMIN, EDITOR, ANALYST, or VIEWER. Recipients must explicitly accept with a matching account email.
                  </p>
                  <input
                    type="email"
                    required
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="collaborator@studio.com"
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                  <select
                    aria-label="Invitation role"
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value as WorkspaceRole)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  >
                    {INVITABLE_ROLES.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                  <button
                    type="submit"
                    disabled={inviting || (currentRole !== 'OWNER' && currentRole !== 'ADMIN')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] disabled:opacity-40"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{inviting ? 'Generating Invite…' : 'Generate One-Time Invite Link'}</span>
                  </button>
                </form>

                {issuedInvite && (
                  <section className="bg-[#14241B] border border-[#4ADE80]/40 rounded-xl p-4 space-y-2.5 text-xs">
                    <p className="font-semibold text-[#86EFAC]">
                      One-Time Invitation Ready for {issuedInvite.email} ({issuedInvite.role})
                    </p>
                    <p className="text-[#A0AAB7] leading-relaxed">{issuedInvite.deliveryNote}</p>
                    <div className="p-2.5 rounded-lg bg-[#0D1015] border border-[#2A3340] font-mono text-[11px] text-[#F3F5F7] break-all">
                      {issuedInvite.inviteUrl}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => handleCopyText('invitation link', issuedInvite.inviteUrl)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#1B222D] border border-[#2A3340] text-[#F3F5F7]"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy Invite Link</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCopyText('invitation token', issuedInvite.inviteToken)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#1B222D] border border-[#2A3340] text-[#C8F36A]"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        <span>Copy Token</span>
                      </button>
                    </div>
                  </section>
                )}

                <form
                  onSubmit={handleAcceptInvitation}
                  className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-3"
                >
                  <h2 className="font-display text-sm font-semibold text-[#F3F5F7]">
                    Accept Workspace Invitation Token
                  </h2>
                  <p className="text-xs text-[#707C8C]">
                    Paste a single-use invitation token sent to <span className="font-mono text-[#F3F5F7]">{user?.email}</span>.
                  </p>
                  <input
                    type="text"
                    value={acceptTokenInput}
                    onChange={(e) => setAcceptTokenInput(e.target.value)}
                    placeholder="Paste one-time invite token…"
                    aria-label="Workspace invitation token"
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs font-mono text-[#F3F5F7]"
                  />
                  <button
                    type="submit"
                    disabled={acceptingInvite || !acceptTokenInput.trim()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#C8F36A] text-[#0D1015] disabled:opacity-40"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>{acceptingInvite ? 'Accepting…' : 'Accept Invitation'}</span>
                  </button>
                </form>

                {invitations.length > 0 && (
                  <section className="bg-[#151A22] border border-[#2A3340] rounded-xl overflow-hidden">
                    <div className="px-5 py-3 border-b border-[#2A3340]">
                      <h3 className="text-xs font-semibold text-[#F3F5F7]">Invitations</h3>
                    </div>
                    <ul className="divide-y divide-[#2A3340] text-xs">
                      {invitations.map((inv) => (
                        <li key={inv.id} className="px-5 py-3 flex items-center justify-between gap-2">
                          <div>
                            <p className="text-[#F3F5F7]">{inv.email}</p>
                            <p className="text-[#707C8C] font-mono">
                              {inv.role} · {inv.status}
                            </p>
                          </div>
                          {inv.status === 'PENDING' && (
                            <button
                              type="button"
                              onClick={() => handleRevokeInvitation(inv.id)}
                              className="text-[#FCA5A5] hover:underline"
                            >
                              Revoke
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>
            </div>
          </div>
        ) : (
          /* WORKSPACE CONFIG, SESSIONS, BACKUPS, AUDIT LOG & DELETE */
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-5 space-y-5">
              <form
                onSubmit={handleSaveWorkspace}
                className="bg-[#151A22] border border-[#2A3340] rounded-xl p-6 space-y-4"
              >
                <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                  Workspace Configuration
                </h2>
                <div>
                  <label htmlFor="ws-name" className="block text-xs text-[#A0AAB7] mb-1">
                    Workspace Name
                  </label>
                  <input
                    id="ws-name"
                    type="text"
                    required
                    value={wsName}
                    onChange={(e) => setWsName(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>
                <div>
                  <label htmlFor="ws-tz" className="block text-xs text-[#A0AAB7] mb-1">
                    Timezone (default Asia/Jakarta)
                  </label>
                  <input
                    id="ws-tz"
                    type="text"
                    required
                    value={wsTz}
                    onChange={(e) => setWsTz(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm font-mono text-[#F3F5F7]"
                  />
                </div>
                <div>
                  <label htmlFor="ws-lang" className="block text-xs text-[#A0AAB7] mb-1">
                    Default Language (en / id)
                  </label>
                  <select
                    id="ws-lang"
                    value={wsLang}
                    onChange={(e) => setWsLang(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  >
                    <option value="en">English (en)</option>
                    <option value="id">Bahasa Indonesia (id)</option>
                  </select>
                </div>
                <button
                  type="submit"
                  disabled={savingWs}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015]"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingWs ? 'Saving...' : 'Save Workspace Settings'}</span>
                </button>
              </form>

              {/* Durable Sessions & Revocation */}
              <section className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                    Active Sessions ({sessions.length})
                  </h2>
                  <button
                    type="button"
                    onClick={handleLogoutAllDevices}
                    className="inline-flex items-center gap-1 text-xs text-[#FCA5A5] hover:underline"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Sign Out All Devices</span>
                  </button>
                </div>
                <p className="text-xs text-[#707C8C]">
                  Sessions use server-persisted HttpOnly cookies that survive reloads and server restarts.
                </p>
                <ul className="space-y-2 text-xs">
                  {sessions.slice(0, 5).map((s) => (
                    <li key={s.id} className="p-2.5 rounded-lg bg-[#0D1015] border border-[#2A3340]">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-[#F3F5F7] truncate max-w-[200px]">
                          {s.userAgent || 'Browser session'}
                        </span>
                        {s.isCurrent && <span className="font-mono text-[#C8F36A]">CURRENT</span>}
                      </div>
                      <p className="text-[11px] text-[#707C8C] mt-0.5 font-mono">
                        Last active: {s.lastActiveAt.slice(0, 16).replace('T', ' ')} UTC
                      </p>
                    </li>
                  ))}
                </ul>
              </section>

              {/* Tenant-Scoped Backups & Export */}
              <section className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-3">
                <div>
                  <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                    Tenant-Scoped Workspace Backups & Export
                  </h2>
                  <p className="text-xs text-[#707C8C] mt-0.5">
                    Snapshots capture only this workspace&apos;s records plus SHA-256 media checksums. Restoring never affects other workspaces.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleExportWorkspace}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-[#1B222D] border border-[#2A3340] text-[#F3F5F7]"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export Workspace JSON</span>
                  </button>
                  {(currentRole === 'OWNER' || currentRole === 'ADMIN') && (
                    <button
                      type="button"
                      onClick={handleCreateBackup}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-[#0D1015] border border-[#2A3340] text-[#C8F36A]"
                    >
                      <DatabaseBackup className="w-3.5 h-3.5" />
                      <span>Create Workspace Snapshot ({backups.length})</span>
                    </button>
                  )}
                </div>
                {backups.length > 0 && (
                  <ul className="space-y-2 pt-1 text-xs">
                    {backups.slice(0, 6).map((b) => (
                      <li
                        key={b.filename}
                        className="p-2.5 rounded-lg bg-[#0D1015] border border-[#2A3340] flex flex-wrap items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <p className="font-mono text-[#F3F5F7] truncate">{b.filename}</p>
                          <p className="text-[11px] text-[#707C8C] font-mono">
                            {(b.sizeBytes / 1024).toFixed(1)} KB
                            {typeof b.mediaCount === 'number' ? ` · ${b.mediaCount} media files` : ''} ·{' '}
                            {b.modifiedAt.slice(0, 16).replace('T', ' ')} UTC
                          </p>
                        </div>
                        {currentRole === 'OWNER' && (
                          <button
                            type="button"
                            disabled={restoringFilename !== null}
                            onClick={() => handleRestoreBackup(b.filename)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#1B222D] border border-[#2A3340] text-[#C8F36A] hover:border-[#8B7CFF] disabled:opacity-40"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>{restoringFilename === b.filename ? 'Restoring…' : 'Restore'}</span>
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {migrations.length > 0 && (
                  <p className="text-[11px] font-mono text-[#707C8C]">
                    Latest migration: v{migrations[migrations.length - 1].fromSchemaVersion} → v
                    {migrations[migrations.length - 1].toSchemaVersion} (
                    {migrations[migrations.length - 1].migratedAt.slice(0, 10)})
                  </p>
                )}
              </section>

              {/* Owner-Only Workspace Deletion */}
              {currentRole === 'OWNER' && !activeWorkspace?.isDemo && (
                <form
                  onSubmit={handleDeleteWorkspace}
                  className="bg-[#2A161A]/40 border border-[#F87171]/40 rounded-xl p-5 space-y-3"
                >
                  <div className="flex items-center gap-2 text-[#FCA5A5]">
                    <ShieldAlert className="w-4 h-4" />
                    <h2 className="font-display text-sm font-semibold">
                      Delete Workspace (Owner Only)
                    </h2>
                  </div>
                  <p className="text-xs text-[#A0AAB7]">
                    Creates an automatic pre-deletion backup before removing all workspace records. Type{' '}
                    <span className="font-mono text-[#F3F5F7]">{activeWorkspace?.name}</span> to confirm.
                  </p>
                  <input
                    value={deleteConfirmName}
                    onChange={(e) => setDeleteConfirmName(e.target.value)}
                    placeholder={activeWorkspace?.name || ''}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#F87171]/40 text-xs text-[#F3F5F7]"
                  />
                  <button
                    type="submit"
                    disabled={deletingWs || deleteConfirmName.trim() !== activeWorkspace?.name}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#F87171] text-[#0D1015] disabled:opacity-40"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{deletingWs ? 'Deleting…' : 'Delete Workspace'}</span>
                  </button>
                </form>
              )}
            </div>

            <section className="lg:col-span-7 bg-[#151A22] border border-[#2A3340] rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-[#2A3340]">
                <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                  Append-Only Audit Log ({auditEvents.length})
                </h2>
                <p className="text-xs text-[#707C8C]">
                  Security, RBAC, OAuth connections, mode changes, uploads, exports, and publications.
                </p>
              </div>
              {auditEvents.length === 0 ? (
                <p className="p-6 text-xs text-[#707C8C]">No audit events recorded yet.</p>
              ) : (
                <ul className="divide-y divide-[#2A3340] max-h-[640px] overflow-y-auto">
                  {auditEvents.map((evt) => (
                    <li key={evt.id} className="px-5 py-3 text-xs space-y-0.5">
                      <p className="text-[#F3F5F7]">{evt.summary}</p>
                      <p className="text-[#707C8C] font-mono tabular-nums">
                        {evt.action} · {evt.actorEmail} · {evt.createdAt.replace('T', ' ').slice(0, 19)} UTC
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
      </div>
    </AppShell>
  );
}

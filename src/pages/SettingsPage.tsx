import React, { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  CheckCircle2,
  DatabaseBackup,
  Download,
  LogOut,
  Plus,
  Save,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import type {
  AIProviderStatusSnapshot,
  AuditEvent,
  MigrationReport,
  Workspace,
  WorkspaceInvitation,
  WorkspaceQuotaConfig,
  WorkspaceRole,
  WorkspaceUsageSnapshot,
} from '../../shared/domain';
import { AppShell } from '../components/AppShell';
import { DualModeSwitch } from '../components/ModeToggle';
import { useAuth } from '../context/AuthContext';
import { apiRequest, ApiError, downloadAuthenticatedBlob } from '../lib/api';

type SettingsTab = 'modes' | 'team' | 'workspace';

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
  createdAt: string;
}

const ROLES: WorkspaceRole[] = ['OWNER', 'ADMIN', 'EDITOR', 'ANALYST', 'VIEWER'];

export function SettingsPage() {
  const { activeWorkspace, updateActiveWorkspaceState, refreshSession, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const initialTab: SettingsTab = location.pathname.includes('/workspace')
    ? 'workspace'
    : 'modes';
  const [tab, setTab] = useState<SettingsTab>(initialTab);

  const [aiStatus, setAiStatus] = useState<AIProviderStatusSnapshot | null>(null);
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

  // Invite form
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<WorkspaceRole>('EDITOR');
  const [inviting, setInviting] = useState(false);

  // Owner-only delete confirmation
  const [deleteConfirmName, setDeleteConfirmName] = useState('');
  const [deletingWs, setDeletingWs] = useState(false);

  const loadAll = useCallback(async () => {
    if (!activeWorkspace) return;
    setLoading(true);
    setError(null);
    try {
      const [intRes, audRes, memRes, sessRes] = await Promise.all([
        apiRequest<{ aiProvider: AIProviderStatusSnapshot }>(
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
    try {
      const res = await apiRequest<{ invitation: WorkspaceInvitation }>(
        `/workspaces/${activeWorkspace.id}/invitations`,
        {
          method: 'POST',
          body: { email: inviteEmail.trim(), role: inviteRole },
        }
      );
      setInviteEmail('');
      setNotice(
        `Invitation recorded for ${res.invitation.email} as ${res.invitation.role} (${res.invitation.status}).`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to send invitation.');
    } finally {
      setInviting(false);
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
      setNotice('Point-in-time verified workspace backup created.');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Backup creation failed.');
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

  const aiAvailable = Boolean(
    aiStatus?.configuredOnServer && aiStatus?.enabled && !aiStatus?.workspaceKillSwitchEnabled
  );

  return (
    <AppShell breadcrumbs={[{ label: 'Settings' }]}>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl lg:text-[28px] font-semibold text-[#F3F5F7]">
              Settings, Operating Modes & Governance
            </h1>
            <p className="mt-1 text-sm text-[#A0AAB7]">
              Independent operating modes, 5-role workspace RBAC, quotas, active sessions, backups, and audit logs.
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <Link
              to="/connections"
              className="px-3 py-1.5 rounded-lg bg-[#151A22] border border-[#2A3340] text-[#F3F5F7] hover:border-[#8B7CFF]"
            >
              Connected Accounts
            </Link>
            <Link
              to="/channel-identity"
              className="px-3 py-1.5 rounded-lg bg-[#151A22] border border-[#2A3340] text-[#F3F5F7] hover:border-[#8B7CFF]"
            >
              Channel Identity
            </Link>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-1 overflow-x-auto pb-1 border-b border-[#2A3340]">
          {(
            [
              ['modes', 'Operating Modes & AI Boundary'],
              ['team', `Team RBAC & Quotas (${members.length})`],
              ['workspace', 'Workspace, Sessions & Backups'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`px-3.5 py-2 text-xs font-medium rounded-t-lg whitespace-nowrap border-b-2 transition-colors ${
                tab === key
                  ? 'border-[#8B7CFF] text-[#F3F5F7] bg-[#151A22]'
                  : 'border-transparent text-[#A0AAB7] hover:text-[#F3F5F7]'
              }`}
            >
              {label}
            </button>
          ))}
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

        {loading ? (
          <div className="h-60 rounded-xl bg-[#151A22] border border-[#2A3340] animate-pulse" />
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
              {/* Members List */}
              <section className="lg:col-span-7 bg-[#151A22] border border-[#2A3340] rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-[#2A3340] flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Users className="w-4 h-4 text-[#8B7CFF]" />
                    <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                      Workspace Members (Your role: {currentRole})
                    </h2>
                  </div>
                </div>
                <ul className="divide-y divide-[#2A3340]">
                  {members.map((m) => (
                    <li key={m.userId} className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                      <div>
                        <p className="text-sm font-medium text-[#F3F5F7]">{m.displayName}</p>
                        <p className="text-[#707C8C]">{m.email}</p>
                      </div>
                      {currentRole === 'OWNER' || currentRole === 'ADMIN' ? (
                        <select
                          aria-label={`Role for ${m.email}`}
                          value={m.role}
                          onChange={(e) => handleRoleChange(m.userId, e.target.value as WorkspaceRole)}
                          className="px-2.5 py-1.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs font-mono text-[#F3F5F7]"
                        >
                          {ROLES.map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="font-mono text-[#C8F36A]">{m.role}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </section>

              {/* Invite Form & Pending Invitations */}
              <div className="lg:col-span-5 space-y-5">
                <form
                  onSubmit={handleInviteMember}
                  className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-3"
                >
                  <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                    Invite Collaborator
                  </h2>
                  <p className="text-xs text-[#707C8C]">
                    Roles: OWNER, ADMIN, EDITOR, ANALYST, VIEWER.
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
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value as WorkspaceRole)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  >
                    {ROLES.map((r) => (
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
                    <span>{inviting ? 'Inviting…' : 'Send Workspace Invite'}</span>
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

              {/* Backups & Export */}
              <section className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-3">
                <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                  Data Export & Verified Backups
                </h2>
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
                      <span>Snapshot Backup ({backups.length})</span>
                    </button>
                  )}
                </div>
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

import React, { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import type {
  Asset,
  BackgroundJob,
  ContentProject,
  ManualPublishStatus,
  MetadataValidationIssue,
  PlatformKey,
  PlatformVariant,
  PublishJob,
} from '../../shared/domain';

type TikTokPrivacyLevel = 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY';
import { AppShell } from '../components/AppShell';
import { DualModeSwitch } from '../components/ModeToggle';
import { useAuth } from '../context/AuthContext';
import { apiRequest, ApiError, downloadAuthenticatedBlob } from '../lib/api';

type HydratedPublishJob = PublishJob & {
  projectTitle: string;
  asset: Asset | null;
  variant: PlatformVariant | null;
  validation: MetadataValidationIssue[];
  officialApiStatus: { available: boolean; reason: string };
};

const PLATFORM_LABELS: Record<PlatformKey, string> = {
  youtube: 'YouTube Shorts',
  instagram: 'Instagram Reels',
  tiktok: 'TikTok',
};

const MANUAL_STATUS_OPTIONS: ManualPublishStatus[] = [
  'DRAFT',
  'READY_FOR_MANUAL_UPLOAD',
  'MANUAL_UPLOAD_IN_PROGRESS',
  'MANUALLY_PUBLISHED_PENDING_CONFIRMATION',
  'NEEDS_CORRECTION',
  'CANCELLED',
];

export function PublishingPage() {
  const { activeWorkspace } = useAuth();
  const [searchParams] = useSearchParams();
  const preselectedProject = searchParams.get('projectId') || '';

  const [jobs, setJobs] = useState<HydratedPublishJob[]>([]);
  const [backgroundJobs, setBackgroundJobs] = useState<BackgroundJob[]>([]);
  const [projects, setProjects] = useState<ContentProject[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Create new destination handoff
  const [projectId, setProjectId] = useState(preselectedProject);
  const [platform, setPlatform] = useState<PlatformKey>('youtube');
  const [assetId, setAssetId] = useState('');
  const [plannedDate, setPlannedDate] = useState('');
  const [creating, setCreating] = useState(false);

  // Manual Publication Confirmation modal
  const [confirmingJob, setConfirmingJob] = useState<HydratedPublishJob | null>(null);
  const [publicUrl, setPublicUrl] = useState('');
  const [publishedAt, setPublishedAt] = useState('');
  const [confirmNotes, setConfirmNotes] = useState('');
  const [confirming, setConfirming] = useState(false);

  // Official API Live Publish Confirmation modal
  const [officialJob, setOfficialJob] = useState<HydratedPublishJob | null>(null);
  const [officialConfirmed, setOfficialConfirmed] = useState(false);
  const [tiktokPrivacy, setTiktokPrivacy] = useState<TikTokPrivacyLevel>('SELF_ONLY');
  const [executingOfficial, setExecutingOfficial] = useState(false);

  const loadData = useCallback(async () => {
    if (!activeWorkspace) return;
    setLoading(true);
    setError(null);
    try {
      const [pubRes, projRes, assetRes, bgRes] = await Promise.all([
        apiRequest<{ jobs: HydratedPublishJob[] }>(`/workspaces/${activeWorkspace.id}/publishing`),
        apiRequest<{ projects: ContentProject[] }>(`/workspaces/${activeWorkspace.id}/projects`),
        apiRequest<{ assets: Asset[] }>(`/workspaces/${activeWorkspace.id}/assets`),
        apiRequest<{ jobs: BackgroundJob[] }>(`/workspaces/${activeWorkspace.id}/jobs`),
      ]);
      setJobs(pubRes.jobs);
      setProjects(projRes.projects);
      setAssets(assetRes.assets);
      setBackgroundJobs(bgRes.jobs);
      if (!projectId && projRes.projects[0]) {
        setProjectId(projRes.projects[0].id);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load Publishing Center.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace?.id]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreateJob = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace || !projectId) return;
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/workspaces/${activeWorkspace.id}/publishing`, {
        method: 'POST',
        body: {
          projectId,
          platform,
          deliveryMode: 'MANUAL_UPLOAD',
          assetId: assetId || null,
          plannedDate: plannedDate ? `${plannedDate}T16:00:00.000Z` : null,
          timezone: activeWorkspace.timezone || 'Asia/Jakarta',
        },
      });
      setPlannedDate('');
      setNotice(`Created ${PLATFORM_LABELS[platform]} Manual Upload destination handoff.`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to create publishing handoff.');
    } finally {
      setCreating(false);
    }
  };

  const handleUpdateJob = async (jobId: string, patch: Record<string, unknown>) => {
    if (!activeWorkspace) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/workspaces/${activeWorkspace.id}/publishing/${jobId}`, {
        method: 'PATCH',
        body: patch,
      });
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update publishing job.');
    }
  };

  const handleDownloadZip = async (job: HydratedPublishJob) => {
    if (!activeWorkspace) return;
    setError(null);
    setNotice(null);
    try {
      await downloadAuthenticatedBlob(
        `/workspaces/${activeWorkspace.id}/publishing/${job.id}/package`,
        `creator-os-${job.platform}-handoff.zip`
      );
      setNotice(
        `Downloaded ZIP handoff package for ${PLATFORM_LABELS[job.platform]} (includes unmodified video + metadata TXT/MD/JSON + checklist).`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to download ZIP package.');
    }
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setError('Clipboard copy failed in this browser context.');
    }
  };

  const handleConfirmManualPublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace || !confirmingJob) return;
    setConfirming(true);
    setError(null);
    try {
      await apiRequest(`/workspaces/${activeWorkspace.id}/publishing/${confirmingJob.id}/confirm-manual`, {
        method: 'POST',
        body: {
          userProvidedPublicUrl: publicUrl.trim(),
          userProvidedPublishedAt: publishedAt.trim(),
          confirmationNotes: confirmNotes.trim(),
        },
      });
      setConfirmingJob(null);
      setPublicUrl('');
      setPublishedAt('');
      setConfirmNotes('');
      setNotice('Recorded user-confirmed manual publication (publicationMethod = MANUAL, user-provided).');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to confirm manual publication.');
    } finally {
      setConfirming(false);
    }
  };

  const handleExecuteOfficialPublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace || !officialJob || !officialConfirmed) return;
    setExecutingOfficial(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        publishJob: PublishJob;
        backgroundJob?: BackgroundJob;
        deduplicated?: boolean;
      }>(`/workspaces/${activeWorkspace.id}/publishing/${officialJob.id}/execute-official`, {
        method: 'POST',
        body: {
          userConfirmedLivePublish: true,
          tiktokPrivacyLevel: officialJob.platform === 'tiktok' ? tiktokPrivacy : undefined,
        },
      });
      setOfficialJob(null);
      setOfficialConfirmed(false);
      setNotice(
        res.deduplicated
          ? 'Idempotency guard matched an existing publish job — duplicate upload prevented.'
          : `Queued Official ${PLATFORM_LABELS[officialJob.platform]} API publish (${res.publishJob.status}${res.backgroundJob ? ` · job ${res.backgroundJob.id}` : ''}). Track live execution in Background Jobs below.`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Official API publish failed.');
      await loadData();
    } finally {
      setExecutingOfficial(false);
    }
  };

  const handleBgJobAction = async (jobId: string, action: 'retry' | 'cancel') => {
    if (!activeWorkspace) return;
    setError(null);
    try {
      await apiRequest(`/workspaces/${activeWorkspace.id}/jobs/${jobId}/${action}`, {
        method: 'POST',
      });
      setNotice(`Background job ${action === 'retry' ? 're-queued' : 'cancelled'}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Unable to ${action} job.`);
    }
  };

  const videoAssets = assets.filter(
    (a) => a.assetType === 'MASTER_VIDEO' || a.assetType === 'PLATFORM_VIDEO' || a.detectedMimeType.startsWith('video/')
  );

  const anyOfficialReady = jobs.some((j) => j.officialApiStatus.available);

  return (
    <AppShell breadcrumbs={[{ label: 'Publishing Center' }]}>
      <div className="space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl lg:text-[28px] font-semibold text-[#F3F5F7]">
              Publishing Center
            </h1>
            <p className="mt-1 text-sm text-[#A0AAB7]">
              Manual Upload ZIP handoffs work out of the box. Official API publishing unlocks per platform once OAuth credentials, scopes, and platform eligibility pass.
            </p>
          </div>
          <DualModeSwitch
            label="Workspace Delivery Default"
            manualLabel="Manual Upload"
            futureLabel="Official API"
            futureDisabledReason="Connect YouTube, Instagram Professional, or TikTok accounts in Connected Accounts to unlock Official API delivery per destination."
            activeValue="MANUAL"
            futureAvailable={anyOfficialReady}
          />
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

        {/* Prepare Destination Handoff Form */}
        <form
          onSubmit={handleCreateJob}
          className="bg-[#151A22] border border-[#2A3340] rounded-xl p-6 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
              Prepare New Destination Handoff
            </h2>
            <Link to="/connections" className="text-xs text-[#8B7CFF] hover:underline">
              Configure Official Social Connections →
            </Link>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label htmlFor="pub-proj" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                Content Project
              </label>
              <select
                id="pub-proj"
                required
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              >
                <option value="">Select project...</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="pub-plat" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                Destination Platform
              </label>
              <select
                id="pub-plat"
                value={platform}
                onChange={(e) => setPlatform(e.target.value as PlatformKey)}
                className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              >
                <option value="youtube">YouTube Shorts</option>
                <option value="instagram">Instagram Reels</option>
                <option value="tiktok">TikTok</option>
              </select>
            </div>

            <div>
              <label htmlFor="pub-asset" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                Uploaded Video Asset
              </label>
              <select
                id="pub-asset"
                value={assetId}
                onChange={(e) => setAssetId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
              >
                <option value="">Select video later</option>
                {videoAssets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.originalName}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="pub-date" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                Planned Publish Date
              </label>
              <input
                id="pub-date"
                type="date"
                value={plannedDate}
                onChange={(e) => setPlannedDate(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm font-mono text-[#F3F5F7]"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={creating || !projectId}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF] disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{creating ? 'Creating...' : 'Create Destination Handoff'}</span>
            </button>
          </div>
        </form>

        {/* Destination Handoff Cards */}
        {loading ? (
          <div className="space-y-4">
            {[1, 2].map((i) => (
              <div key={i} className="h-44 rounded-xl bg-[#151A22] border border-[#2A3340] animate-pulse" />
            ))}
          </div>
        ) : jobs.length === 0 ? (
          <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-10 text-center space-y-2">
            <Send className="w-8 h-8 text-[#707C8C] mx-auto" />
            <p className="text-base font-medium text-[#F3F5F7]">No destination handoffs created yet</p>
            <p className="text-xs text-[#A0AAB7] max-w-md mx-auto">
              Select a project and destination above to bundle your uploaded video and platform metadata into a downloadable manual upload package or Official API job.
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            {jobs.map((job) => {
              const meta = job.variant?.manual;
              const isFinalPublished =
                job.status === 'MANUALLY_PUBLISHED' || job.status === 'PUBLISHED_API';
              const fullCopyText = meta
                ? [
                    meta.title,
                    '',
                    meta.captionDescription,
                    '',
                    meta.hashtags.join(' '),
                    meta.ctaText ? `\nCTA: ${meta.ctaText}` : '',
                  ]
                    .filter(Boolean)
                    .join('\n')
                : '';

              return (
                <article
                  key={job.id}
                  className="bg-[#151A22] border border-[#2A3340] rounded-xl p-6 space-y-5"
                >
                  <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4 pb-4 border-b border-[#2A3340]">
                    <div className="space-y-1">
                      <p className="text-xs text-[#A0AAB7]">
                        {PLATFORM_LABELS[job.platform]} · Status:{' '}
                        <span className={isFinalPublished ? 'text-[#4ADE80] font-semibold' : 'text-[#C8F36A] font-medium'}>
                          {job.status.replace(/_/g, ' ')}
                        </span>
                        {job.variant ? ` · Metadata: ${job.variant.authoringMode} v${job.variant.version}` : ''}
                      </p>
                      <h3 className="font-display text-lg font-semibold text-[#F3F5F7]">
                        {job.projectTitle}
                      </h3>
                      <p className="text-xs text-[#707C8C] font-mono tabular-nums">
                        Planned: {job.plannedDate ? `${job.plannedDate.slice(0, 10)} (${job.timezone})` : 'Unscheduled'}
                        {job.handoffExportedAt ? ` · Last ZIP export: ${job.handoffExportedAt.replace('T', ' ').slice(0, 16)} UTC` : ''}
                        {job.providerMediaId ? ` · Provider Media ID: ${job.providerMediaId}` : ''}
                      </p>
                      {job.providerErrorMessage && (
                        <p className="text-xs text-[#FCA5A5]">{job.providerErrorMessage}</p>
                      )}
                    </div>

                    <DualModeSwitch
                      label={`${PLATFORM_LABELS[job.platform]} Delivery`}
                      manualLabel="Manual Upload"
                      futureLabel="Official API"
                      futureDisabledReason={job.officialApiStatus.reason}
                      activeValue={job.deliveryMode === 'OFFICIAL_API' ? 'FUTURE' : 'MANUAL'}
                      futureAvailable={job.officialApiStatus.available}
                      onSelect={(next) => {
                        if (next === 'FUTURE' && job.officialApiStatus.available) {
                          setOfficialJob(job);
                          setOfficialConfirmed(false);
                          setTiktokPrivacy('SELF_ONLY');
                        } else if (next === 'MANUAL') {
                          void handleUpdateJob(job.id, { deliveryMode: 'MANUAL_UPLOAD' });
                        }
                      }}
                      showConfigureLink={false}
                    />
                  </div>

                  {/* Asset & Status Controls */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div>
                      <label htmlFor={`job-asset-${job.id}`} className="block text-xs text-[#A0AAB7] mb-1">
                        Selected Video File
                      </label>
                      <select
                        id={`job-asset-${job.id}`}
                        disabled={isFinalPublished}
                        value={job.assetId || ''}
                        onChange={(e) => handleUpdateJob(job.id, { assetId: e.target.value || null })}
                        className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs text-[#F3F5F7] disabled:opacity-60"
                      >
                        <option value="">No video selected</option>
                        {videoAssets.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.originalName}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label htmlFor={`job-status-${job.id}`} className="block text-xs text-[#A0AAB7] mb-1">
                        Handoff / Publish State
                      </label>
                      {isFinalPublished ? (
                        <div className="px-3 py-2 rounded-lg bg-[#14241B] border border-[#4ADE80]/40 text-xs font-medium text-[#86EFAC]">
                          {job.status === 'PUBLISHED_API'
                            ? 'PUBLISHED VIA OFFICIAL API'
                            : 'MANUALLY PUBLISHED (User-confirmed)'}
                        </div>
                      ) : (
                        <select
                          id={`job-status-${job.id}`}
                          value={MANUAL_STATUS_OPTIONS.includes(job.status as ManualPublishStatus) ? job.status : 'DRAFT'}
                          onChange={(e) => handleUpdateJob(job.id, { status: e.target.value })}
                          className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs text-[#F3F5F7]"
                        >
                          {MANUAL_STATUS_OPTIONS.map((st) => (
                            <option key={st} value={st}>
                              {st.replace(/_/g, ' ')}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    <div className="flex flex-col justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => handleDownloadZip(job)}
                        className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF]"
                      >
                        <Package className="w-3.5 h-3.5" />
                        <span>Download ZIP Handoff Package</span>
                      </button>
                    </div>
                  </div>

                  {/* Quick Copy-to-Clipboard Metadata Bar */}
                  {meta && (
                    <div className="p-4 rounded-lg bg-[#0D1015] border border-[#2A3340] space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-medium text-[#F3F5F7]">
                          Destination Metadata Ready to Paste ({PLATFORM_LABELS[job.platform]})
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleCopy(`${job.id}-title`, meta.title)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#151A22] border border-[#2A3340] text-xs text-[#A0AAB7] hover:text-[#F3F5F7]"
                          >
                            {copiedKey === `${job.id}-title` ? <Check className="w-3 h-3 text-[#4ADE80]" /> : <Copy className="w-3 h-3" />}
                            <span>Copy Title</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCopy(`${job.id}-caption`, meta.captionDescription)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#151A22] border border-[#2A3340] text-xs text-[#A0AAB7] hover:text-[#F3F5F7]"
                          >
                            {copiedKey === `${job.id}-caption` ? <Check className="w-3 h-3 text-[#4ADE80]" /> : <Copy className="w-3 h-3" />}
                            <span>Copy Caption</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCopy(`${job.id}-tags`, meta.hashtags.join(' '))}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#151A22] border border-[#2A3340] text-xs text-[#A0AAB7] hover:text-[#F3F5F7]"
                          >
                            {copiedKey === `${job.id}-tags` ? <Check className="w-3 h-3 text-[#4ADE80]" /> : <Copy className="w-3 h-3" />}
                            <span>Copy Hashtags</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCopy(`${job.id}-all`, fullCopyText)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#1B222D] border border-[#384354] text-xs text-[#F3F5F7]"
                          >
                            {copiedKey === `${job.id}-all` ? <Check className="w-3 h-3 text-[#4ADE80]" /> : <Copy className="w-3 h-3" />}
                            <span>Copy All</span>
                          </button>
                        </div>
                      </div>
                      <p className="text-xs text-[#A0AAB7] line-clamp-2">
                        <strong className="text-[#F3F5F7]">{meta.title || '(No title)'}</strong> — {meta.captionDescription || '(No caption)'}
                      </p>
                    </div>
                  )}

                  {/* Publication Confirmation / Official API Trigger */}
                  {isFinalPublished ? (
                    <div className="p-4 rounded-lg bg-[#14241B] border border-[#4ADE80]/30 space-y-1.5 text-xs">
                      <div className="flex items-center gap-2 text-[#86EFAC] font-medium">
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        <span>
                          {job.status === 'PUBLISHED_API'
                            ? `Published via Official ${PLATFORM_LABELS[job.platform]} API (${job.confirmationProvenance})`
                            : 'Manually Published by Creator (publicationMethod: MANUAL · User-Provided Confirmation)'}
                        </span>
                      </div>
                      <p className="text-[#A0AAB7]">
                        Published timestamp:{' '}
                        <span className="font-mono text-[#F3F5F7]">{job.userProvidedPublishedAt}</span>
                      </p>
                      {job.userProvidedPublicUrl && (
                        <a
                          href={job.userProvidedPublicUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[#C8F36A] hover:underline break-all"
                        >
                          <span>{job.userProvidedPublicUrl}</span>
                          <ExternalLink className="w-3 h-3 shrink-0" />
                        </a>
                      )}
                      {job.confirmationNotes && (
                        <p className="text-[#A0AAB7]">Notes: {job.confirmationNotes}</p>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <p className="text-xs text-[#707C8C]">
                        {job.officialApiStatus.available
                          ? `Official ${PLATFORM_LABELS[job.platform]} API is authorized, or continue with Manual Upload confirmation.`
                          : `After uploading natively on ${PLATFORM_LABELS[job.platform]}, record the live URL and timestamp here.`}
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        {job.officialApiStatus.available && (
                          <button
                            type="button"
                            onClick={() => {
                              setOfficialJob(job);
                              setOfficialConfirmed(false);
                              setTiktokPrivacy('SELF_ONLY');
                            }}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF]"
                          >
                            <Send className="w-3.5 h-3.5" />
                            <span>Publish via Official API</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmingJob(job);
                            setPublicUrl(job.userProvidedPublicUrl || '');
                            setPublishedAt(new Date().toISOString().slice(0, 16));
                            setConfirmNotes(job.confirmationNotes || '');
                          }}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#1B222D] border border-[#C8F36A]/50 text-[#C8F36A] hover:bg-[#232C3A]"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Confirm Manual Publication</span>
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}

        {/* Durable Background Jobs Queue */}
        <section className="bg-[#151A22] border border-[#2A3340] rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[#2A3340] flex items-center justify-between">
            <div>
              <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                Durable Background Job Queue ({backgroundJobs.length})
              </h2>
              <p className="text-xs text-[#707C8C]">
                Persisted idempotent execution history for Official API publishes, analytics syncs, and exports. Survives server restarts.
              </p>
            </div>
            <button
              type="button"
              onClick={() => loadData()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs text-[#A0AAB7] hover:text-[#F3F5F7]"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
          </div>
          {backgroundJobs.length === 0 ? (
            <p className="p-5 text-xs text-[#707C8C]">
              No background execution jobs queued yet. Official API publishes and analytics sync jobs appear here with attempt counts and retry/cancel controls.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#2A3340] text-[#707C8C]">
                    <th className="py-2.5 px-4 font-medium">Type & Platform</th>
                    <th className="py-2.5 px-4 font-medium">Status</th>
                    <th className="py-2.5 px-4 font-medium">Attempts</th>
                    <th className="py-2.5 px-4 font-medium">Result / Diagnostics</th>
                    <th className="py-2.5 px-4 font-medium text-right">Controls</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2A3340]">
                  {backgroundJobs.map((bj) => (
                    <tr key={bj.id}>
                      <td className="py-3 px-4 font-mono text-[#F3F5F7]">
                        {bj.type} {bj.platform ? `(${bj.platform})` : ''}
                      </td>
                      <td className="py-3 px-4 font-mono">
                        <span
                          className={
                            bj.status === 'SUCCEEDED'
                              ? 'text-[#C8F36A]'
                              : bj.status === 'DEAD_LETTER' || bj.status === 'FAILED'
                                ? 'text-[#FCA5A5]'
                                : 'text-[#F59E0B]'
                          }
                        >
                          {bj.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-[#A0AAB7]">
                        {bj.attempts}/{bj.maxAttempts}
                      </td>
                      <td className="py-3 px-4 text-[#A0AAB7] max-w-md truncate">
                        {bj.lastErrorMessage || bj.resultSummary || bj.idempotencyKey}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap space-x-1.5">
                        {(bj.status === 'DEAD_LETTER' || bj.status === 'RETRY_SCHEDULED' || bj.status === 'FAILED') && (
                          <button
                            type="button"
                            onClick={() => handleBgJobAction(bj.id, 'retry')}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#1B222D] text-[#F3F5F7] hover:bg-[#242D3C]"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Retry</span>
                          </button>
                        )}
                        {bj.status !== 'SUCCEEDED' && bj.status !== 'CANCELLED' && (
                          <button
                            type="button"
                            onClick={() => handleBgJobAction(bj.id, 'cancel')}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#2A161A] text-[#FCA5A5]"
                          >
                            <XCircle className="w-3 h-3" />
                            <span>Cancel</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Confirm Manual Publication Modal */}
        {confirmingJob && (
          <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
            <form
              onSubmit={handleConfirmManualPublish}
              className="w-full max-w-lg bg-[#151A22] border border-[#2A3340] rounded-xl p-6 space-y-4"
            >
              <div>
                <h3 className="font-display text-lg font-semibold text-[#F3F5F7]">
                  Confirm Manual Publication
                </h3>
                <p className="text-xs text-[#A0AAB7] mt-1">
                  {confirmingJob.projectTitle} · {PLATFORM_LABELS[confirmingJob.platform]}. Recorded as{' '}
                  <strong className="text-[#F3F5F7]">user-provided</strong> confirmation.
                </p>
              </div>

              <div>
                <label htmlFor="conf-url" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                  Public URL (user-provided)
                </label>
                <input
                  id="conf-url"
                  type="url"
                  required
                  value={publicUrl}
                  onChange={(e) => setPublicUrl(e.target.value)}
                  placeholder="https://youtube.com/shorts/..."
                  className="w-full px-3.5 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                />
              </div>

              <div>
                <label htmlFor="conf-time" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                  Actual Publish Date & Time (user-provided)
                </label>
                <input
                  id="conf-time"
                  type="datetime-local"
                  required
                  value={publishedAt}
                  onChange={(e) => setPublishedAt(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm font-mono text-[#F3F5F7]"
                />
              </div>

              <div>
                <label htmlFor="conf-notes" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                  Confirmation Notes (optional)
                </label>
                <textarea
                  id="conf-notes"
                  rows={2}
                  value={confirmNotes}
                  onChange={(e) => setConfirmNotes(e.target.value)}
                  placeholder="e.g., Uploaded natively via YouTube Studio mobile app and pinned source comment."
                  className="w-full px-3.5 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                />
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setConfirmingJob(null)}
                  className="px-3.5 py-2 rounded-lg text-xs text-[#A0AAB7] hover:text-[#F3F5F7]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={confirming}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-[#C8F36A] text-[#0D1015] hover:bg-[#D5F784] disabled:opacity-60"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{confirming ? 'Recording...' : 'Confirm Manually Published'}</span>
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Official API Live Publish Confirmation Modal */}
        {officialJob && (
          <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
            <form
              onSubmit={handleExecuteOfficialPublish}
              className="w-full max-w-lg bg-[#151A22] border border-[#2A3340] rounded-xl p-6 space-y-4"
            >
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="w-5 h-5 text-[#F59E0B] mt-0.5 shrink-0" />
                <div>
                  <h3 className="font-display text-lg font-semibold text-[#F3F5F7]">
                    Confirm Live Official API Publish
                  </h3>
                  <p className="text-xs text-[#A0AAB7] mt-1">
                    Destination: <strong className="text-[#F3F5F7]">{PLATFORM_LABELS[officialJob.platform]}</strong> · Project:{' '}
                    <strong className="text-[#F3F5F7]">{officialJob.projectTitle}</strong>
                  </p>
                </div>
              </div>

              {officialJob.platform === 'tiktok' && (
                <div>
                  <label htmlFor="tiktok-privacy" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    TikTok Direct Post Privacy Level
                  </label>
                  <select
                    id="tiktok-privacy"
                    value={tiktokPrivacy}
                    onChange={(e) => setTiktokPrivacy(e.target.value as TikTokPrivacyLevel)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs text-[#F3F5F7]"
                  >
                    <option value="SELF_ONLY">SELF_ONLY (Private — required for unaudited TikTok apps)</option>
                    <option value="MUTUAL_FOLLOW_FRIENDS">MUTUAL_FOLLOW_FRIENDS (Requires audited TikTok app)</option>
                    <option value="PUBLIC_TO_EVERYONE">PUBLIC_TO_EVERYONE (Requires audited TikTok app)</option>
                  </select>
                </div>
              )}

              <label className="flex items-start gap-2.5 p-3 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs text-[#F3F5F7] cursor-pointer">
                <input
                  type="checkbox"
                  checked={officialConfirmed}
                  onChange={(e) => setOfficialConfirmed(e.target.checked)}
                  className="mt-0.5 accent-[#8B7CFF]"
                />
                <span>
                  I confirm that I have reviewed the attached video asset and platform metadata, and authorize Creator OS to submit this live upload to the official {PLATFORM_LABELS[officialJob.platform]} API.
                </span>
              </label>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setOfficialJob(null)}
                  className="px-3.5 py-2 rounded-lg text-xs text-[#A0AAB7] hover:text-[#F3F5F7]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={executingOfficial || !officialConfirmed}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] disabled:opacity-40"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{executingOfficial ? 'Submitting…' : 'Execute Official API Publish'}</span>
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    </AppShell>
  );
}

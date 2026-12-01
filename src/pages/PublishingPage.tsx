import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  ExternalLink,
  FileVideo,
  Package,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Upload,
  XCircle,
} from 'lucide-react';
import type {
  Asset,
  BackgroundJob,
  ChannelProfile,
  ContentProject,
  PlatformIntegrationSnapshot,
  PlatformKey,
  PlatformMetadataFields,
  PlatformVariant,
  PublishJob,
  ResearchClaim,
} from '../../shared/domain';
import { AppShell } from '../components/AppShell';
import { useAuth } from '../context/AuthContext';
import { apiRequest, ApiError, downloadAuthenticatedBlob, resolveApiUrl, uploadAssetWithProgress } from '../lib/api';

type ProjectSummary = ContentProject & {
  claimsCount?: number;
  claimsVerifiedCount?: number;
};

type HydratedPublishJob = PublishJob & {
  projectTitle: string;
  claimsTotal?: number;
  claimsVerified?: number;
  asset: Asset | null;
  variant: PlatformVariant | null;
  officialApiStatus: { available: boolean; reason: string };
};

interface ProjectBundleResponse {
  project: ContentProject;
  claims: ResearchClaim[];
  assets: Asset[];
  workspaceAssets: Asset[];
  variants: PlatformVariant[];
}

type MetadataTabKey = 'all' | PlatformKey;
type TikTokPrivacyLevel = 'SELF_ONLY' | 'MUTUAL_FOLLOW_FRIENDS' | 'PUBLIC_TO_EVERYONE';

const PLATFORM_ORDER: PlatformKey[] = ['youtube', 'instagram', 'tiktok'];

const PLATFORM_LABELS: Record<PlatformKey, string> = {
  youtube: 'YouTube',
  instagram: 'Instagram',
  tiktok: 'TikTok',
};

const VISIBILITY_LABELS: Record<'PUBLIC' | 'UNLISTED' | 'PRIVATE', string> = {
  PUBLIC: 'Publik',
  UNLISTED: 'Tidak Publik (Unlisted)',
  PRIVATE: 'Pribadi (Private)',
};

const TIKTOK_PRIVACY_LABELS: Record<TikTokPrivacyLevel, string> = {
  SELF_ONLY: 'Hanya Saya / Privat (SELF_ONLY)',
  MUTUAL_FOLLOW_FRIENDS: 'Teman Saling Ikuti',
  PUBLIC_TO_EVERYONE: 'Semua Orang (Publik)',
};

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function formatDuration(sec: number | null): string {
  if (!sec || sec <= 0) return '0:00';
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

function emptyDraftFields(): PlatformMetadataFields {
  return {
    title: '',
    captionDescription: '',
    hashtags: [],
    keywordsTags: [],
    categoryOrAudience: '',
    ctaText: '',
    pinnedCommentDraft: '',
    coverAssetId: null,
    coverAltText: '',
    visibility: 'PUBLIC',
    madeForKids: false,
    extraOptions: {},
  };
}

function extractHashtags(text: string): string[] {
  const matches = text.match(/#[a-zA-Z0-9_\u00C0-\u024F]+/g) || [];
  return Array.from(new Set(matches));
}

export function PublishingPage() {
  const { activeWorkspace, isDemoSession } = useAuth();
  const [searchParams] = useSearchParams();
  const initialProjectParam = searchParams.get('projectId') || '';

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [jobs, setJobs] = useState<HydratedPublishJob[]>([]);
  const [backgroundJobs, setBackgroundJobs] = useState<BackgroundJob[]>([]);
  const [platforms, setPlatforms] = useState<PlatformIntegrationSnapshot[]>([]);
  const [channels, setChannels] = useState<ChannelProfile[]>([]);

  const [selectedProjectId, setSelectedProjectId] = useState(initialProjectParam);
  const [projectClaims, setProjectClaims] = useState<ResearchClaim[]>([]);
  const [projectVariants, setProjectVariants] = useState<PlatformVariant[]>([]);
  const [selectedAssetId, setSelectedAssetId] = useState<string>('');
  const [videoStreamUrl, setVideoStreamUrl] = useState<string | null>(null);

  const [previewPlatform, setPreviewPlatform] = useState<PlatformKey>('youtube');
  const [showSafeZoneOverlay, setShowSafeZoneOverlay] = useState(true);
  const [metaTab, setMetaTab] = useState<MetadataTabKey>('youtube');
  const [mobileMetaOpen, setMobileMetaOpen] = useState(false);

  const [drafts, setDrafts] = useState<Record<PlatformKey, PlatformMetadataFields>>({
    youtube: emptyDraftFields(),
    instagram: emptyDraftFields(),
    tiktok: emptyDraftFields(),
  });
  const [dirtyPlatforms, setDirtyPlatforms] = useState<Record<PlatformKey, boolean>>({
    youtube: false,
    instagram: false,
    tiktok: false,
  });

  const [selectedTargets, setSelectedTargets] = useState<Record<PlatformKey, boolean>>({
    youtube: true,
    instagram: true,
    tiktok: true,
  });
  const [scheduleMode, setScheduleMode] = useState<'now' | 'schedule'>('now');
  const [scheduledDateTime, setScheduledDateTime] = useState('');
  const [showAdvancedMeta, setShowAdvancedMeta] = useState(false);
  const [tiktokPrivacyLevel, setTiktokPrivacyLevel] = useState<TikTokPrivacyLevel>('SELF_ONLY');
  const [tiktokPublishModeChoice, setTiktokPublishModeChoice] = useState<'AUTO' | 'INBOX_UPLOAD' | 'DIRECT_POST'>('AUTO');

  const [loading, setLoading] = useState(true);
  const [uploadingVideo, setUploadingVideo] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [videoUploadError, setVideoUploadError] = useState<string | null>(null);
  const [generatingFromScript, setGeneratingFromScript] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [postUploadTikTokCaption, setPostUploadTikTokCaption] = useState<string | null>(null);
  const [showAssetPicker, setShowAssetPicker] = useState(false);

  // Manual Confirmation modal
  const [confirmingJob, setConfirmingJob] = useState<HydratedPublishJob | null>(null);
  const [publicUrl, setPublicUrl] = useState('');
  const [publishedAt, setPublishedAt] = useState('');
  const [confirmNotes, setConfirmNotes] = useState('');
  const [confirming, setConfirming] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadWorkspaceOverview = useCallback(async () => {
    if (!activeWorkspace) return;
    setLoading(true);
    setError(null);
    try {
      const [pubRes, projRes, assetRes, bgRes, chRes] = await Promise.all([
        apiRequest<{ jobs: HydratedPublishJob[]; platforms: PlatformIntegrationSnapshot[] }>(
          `/workspaces/${activeWorkspace.id}/publishing`
        ),
        apiRequest<{ projects: ProjectSummary[] }>(`/workspaces/${activeWorkspace.id}/projects`),
        apiRequest<{ assets: Asset[] }>(`/workspaces/${activeWorkspace.id}/assets`),
        apiRequest<{ jobs: BackgroundJob[] }>(`/workspaces/${activeWorkspace.id}/jobs`),
        apiRequest<{ channels: ChannelProfile[] }>(`/workspaces/${activeWorkspace.id}/channels`),
      ]);
      setJobs(pubRes.jobs);
      setPlatforms(pubRes.platforms);
      setProjects(projRes.projects);
      setAssets(assetRes.assets);
      setBackgroundJobs(bgRes.jobs);
      setChannels(chRes.channels);

      setSelectedProjectId((prev) => {
        if (prev && projRes.projects.some((p) => p.id === prev)) return prev;
        const readyFirst = projRes.projects.find((p) => p.status === 'READY_TO_PUBLISH');
        return readyFirst?.id || projRes.projects[0]?.id || '';
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal memuat halaman Publish.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace?.id]);

  useEffect(() => {
    void loadWorkspaceOverview();
  }, [loadWorkspaceOverview]);

  const loadProjectBundle = useCallback(async () => {
    if (!activeWorkspace || !selectedProjectId) {
      setProjectClaims([]);
      setProjectVariants([]);
      return;
    }
    try {
      const bundle = await apiRequest<ProjectBundleResponse>(
        `/workspaces/${activeWorkspace.id}/projects/${selectedProjectId}`
      );
      setProjectClaims(bundle.claims);
      setProjectVariants(bundle.variants);

      const nextDrafts: Record<PlatformKey, PlatformMetadataFields> = {
        youtube: emptyDraftFields(),
        instagram: emptyDraftFields(),
        tiktok: emptyDraftFields(),
      };
      for (const p of PLATFORM_ORDER) {
        const found = bundle.variants.find((v) => v.platform === p);
        if (found) {
          nextDrafts[p] = { ...found.manual };
        }
      }
      setDrafts(nextDrafts);
      setDirtyPlatforms({ youtube: false, instagram: false, tiktok: false });

      // Auto-select latest video asset linked to this project, or workspace video
      const projectVideos = bundle.assets.filter(
        (a) =>
          !a.deletedAt &&
          (a.assetType === 'MASTER_VIDEO' ||
            a.assetType === 'PLATFORM_VIDEO' ||
            a.detectedMimeType.startsWith('video/'))
      );
      const workspaceVideos = bundle.workspaceAssets.filter(
        (a) =>
          !a.deletedAt &&
          (a.assetType === 'MASTER_VIDEO' ||
            a.assetType === 'PLATFORM_VIDEO' ||
            a.detectedMimeType.startsWith('video/'))
      );
      const chosen = projectVideos[0] || workspaceVideos[0] || null;
      setSelectedAssetId((prev) => {
        if (prev && workspaceVideos.some((v) => v.id === prev)) return prev;
        return chosen?.id || '';
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal memuat detail konten.');
    }
  }, [activeWorkspace?.id, selectedProjectId]);

  useEffect(() => {
    void loadProjectBundle();
  }, [loadProjectBundle]);

  const videoAssets = useMemo(
    () =>
      assets.filter(
        (a) =>
          !a.deletedAt &&
          (a.assetType === 'MASTER_VIDEO' ||
            a.assetType === 'PLATFORM_VIDEO' ||
            a.detectedMimeType.startsWith('video/'))
      ),
    [assets]
  );

  const selectedAsset = useMemo(
    () => videoAssets.find((a) => a.id === selectedAssetId) || null,
    [videoAssets, selectedAssetId]
  );

  useEffect(() => {
    if (!activeWorkspace || !selectedAssetId) {
      setVideoStreamUrl(null);
      return;
    }
    let mounted = true;
    apiRequest<{ url: string }>(`/workspaces/${activeWorkspace.id}/assets/${selectedAssetId}/access-url`)
      .then((res) => {
        if (!mounted) return;
        setVideoStreamUrl(resolveApiUrl(res.url));
      })
      .catch(() => {
        if (mounted) setVideoStreamUrl(null);
      });
    return () => {
      mounted = false;
    };
  }, [activeWorkspace?.id, selectedAssetId]);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) || null,
    [projects, selectedProjectId]
  );

  const claimsTotal = projectClaims.length;
  const claimsVerified = projectClaims.filter((c) => c.verificationStatus === 'VERIFIED').length;
  const hasUnverifiedClaims = claimsTotal > 0 && claimsVerified < claimsTotal;

  const platformStatusByKey = useMemo(() => {
    const map: Partial<Record<PlatformKey, PlatformIntegrationSnapshot>> = {};
    for (const p of platforms) {
      map[p.platform] = p;
    }
    return map;
  }, [platforms]);

  const activeChannelHandle = useMemo(() => {
    const ch = channels.find((c) => c.id === selectedProject?.channelId) || channels[0];
    if (!ch?.handle) return '@namachannel';
    return ch.handle.startsWith('@') ? ch.handle : `@${ch.handle}`;
  }, [channels, selectedProject]);

  const activeMetaFieldPlatform: PlatformKey = metaTab === 'all' ? 'youtube' : metaTab;
  const currentDraft = drafts[activeMetaFieldPlatform];
  const currentTitle = currentDraft.title;
  const currentCaption = currentDraft.captionDescription;

  const updateMetadataField = (field: 'title' | 'captionDescription', value: string) => {
    const targets: PlatformKey[] = metaTab === 'all' ? PLATFORM_ORDER : [metaTab];
    setDrafts((prev) => {
      const next = { ...prev };
      for (const p of targets) {
        const updated = { ...next[p], [field]: value };
        if (field === 'captionDescription') {
          const parsedTags = extractHashtags(value);
          if (parsedTags.length > 0) updated.hashtags = parsedTags;
        }
        next[p] = updated;
      }
      return next;
    });
    setDirtyPlatforms((prev) => {
      const next = { ...prev };
      for (const p of targets) next[p] = true;
      return next;
    });
  };

  const updateMetadataPatch = (patch: Partial<PlatformMetadataFields>) => {
    const targets: PlatformKey[] = metaTab === 'all' ? PLATFORM_ORDER : [metaTab];
    setDrafts((prev) => {
      const next = { ...prev };
      for (const p of targets) {
        next[p] = { ...next[p], ...patch };
      }
      return next;
    });
    setDirtyPlatforms((prev) => {
      const next = { ...prev };
      for (const p of targets) next[p] = true;
      return next;
    });
  };

  const handleUploadVideoFile = async (file: File) => {
    if (!activeWorkspace) return;
    setUploadingVideo(true);
    setUploadProgress(0);
    setVideoUploadError(null);
    setError(null);
    setNotice(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      if (selectedProjectId) fd.append('projectId', selectedProjectId);
      fd.append('assetType', 'MASTER_VIDEO');
      fd.append('platformTarget', 'all');

      const res = await uploadAssetWithProgress<{ asset?: Asset }>(
        activeWorkspace.id,
        fd,
        (pct) => setUploadProgress(pct)
      );
      if (!res?.asset) {
        throw new Error('Upload video gagal (respons server kosong).');
      }

      setAssets((prev) => [res.asset!, ...prev.filter((a) => a.id !== res.asset!.id)]);
      setSelectedAssetId(res.asset.id);
      setShowAssetPicker(false);
      setNotice(`Video "${res.asset.originalName}" berhasil diunggah dan dipilih.`);
    } catch (err) {
      const msg = err instanceof ApiError || err instanceof Error ? err.message : 'Gagal mengunggah video.';
      setVideoUploadError(msg);
      setError(msg);
    } finally {
      setUploadingVideo(false);
      setUploadProgress(0);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleGenerateFromScript = async () => {
    if (!activeWorkspace || !selectedProjectId) return;
    setGeneratingFromScript(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ drafts: Record<PlatformKey, PlatformMetadataFields> }>(
        `/workspaces/${activeWorkspace.id}/projects/${selectedProjectId}/variants/draft-from-script`,
        { method: 'POST', body: {} }
      );
      setDrafts(res.drafts);
      setDirtyPlatforms({ youtube: true, instagram: true, tiktok: true });
      setNotice('Judul dan caption diisi dari naskah proyek dan bawaan channel.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal membuat metadata dari naskah.');
    } finally {
      setGeneratingFromScript(false);
    }
  };

  const ensureAndSaveSelectedVariants = async (
    platformsToSave: PlatformKey[]
  ): Promise<Record<PlatformKey, PlatformVariant | null>> => {
    const result: Record<PlatformKey, PlatformVariant | null> = {
      youtube: projectVariants.find((v) => v.platform === 'youtube') || null,
      instagram: projectVariants.find((v) => v.platform === 'instagram') || null,
      tiktok: projectVariants.find((v) => v.platform === 'tiktok') || null,
    };
    if (!activeWorkspace || !selectedProjectId) return result;

    const fallbackTitle = drafts.youtube.title.trim() || selectedProject?.title || '';
    const fallbackCaption =
      drafts.youtube.captionDescription.trim() ||
      selectedProject?.summary?.trim() ||
      fallbackTitle;

    for (const p of platformsToSave) {
      const existing = result[p];
      const currentDraft = drafts[p];
      const needsSync =
        dirtyPlatforms[p] || !existing || existing.approvalState !== 'APPROVED';
      if (!needsSync) continue;

      const resolvedDraft: PlatformMetadataFields = {
        ...currentDraft,
        title: currentDraft.title.trim() || fallbackTitle,
        captionDescription: currentDraft.captionDescription.trim() || fallbackCaption,
      };
      const saved = await apiRequest<{ variant: PlatformVariant }>(
        `/workspaces/${activeWorkspace.id}/projects/${selectedProjectId}/variants/${p}`,
        {
          method: 'PATCH',
          body: {
            manual: resolvedDraft,
            approvalState: 'APPROVED',
          },
        }
      );
      result[p] = saved.variant;
    }
    setDirtyPlatforms((prev) => {
      const next = { ...prev };
      for (const p of platformsToSave) next[p] = false;
      return next;
    });
    return result;
  };

  const selectedPlatformsList = PLATFORM_ORDER.filter((p) => selectedTargets[p]);

  const handlePublishAll = async () => {
    if (!activeWorkspace || !selectedProjectId || selectedPlatformsList.length === 0) return;
    if (hasUnverifiedClaims) {
      setError('Semua klaim di Fact Ledger harus terverifikasi sebelum video bisa di-publish.');
      return;
    }
    if (!selectedAssetId) {
      setError('Pilih atau unggah file video terlebih dahulu.');
      return;
    }
    if (scheduleMode === 'schedule' && !scheduledDateTime) {
      setError('Pilih tanggal dan jam penjadwalan terlebih dahulu.');
      return;
    }

    setSubmitting(true);
    setError(null);
    setNotice(null);
    setPostUploadTikTokCaption(null);

    try {
      const savedVariants = await ensureAndSaveSelectedVariants(selectedPlatformsList);
      const plannedIso =
        scheduleMode === 'schedule' && scheduledDateTime
          ? new Date(scheduledDateTime).toISOString()
          : null;

      const summaryMsgs: string[] = [];
      const failedMsgs: string[] = [];

      for (const p of selectedPlatformsList) {
        try {
          const snap = platformStatusByKey[p];
          const canOfficial =
            !isDemoSession &&
            Boolean(snap?.officialApiPublishingEnabled || (p === 'tiktok' && snap?.inboxUploadEnabled));
          const deliveryMode = canOfficial ? 'OFFICIAL_API' : 'MANUAL_UPLOAD';
          const tiktokPublishMode =
            p === 'tiktok'
              ? tiktokPublishModeChoice !== 'AUTO'
                ? tiktokPublishModeChoice
                : snap?.directPostEnabled
                  ? 'DIRECT_POST'
                  : 'INBOX_UPLOAD'
              : undefined;

          const created = await apiRequest<{ job: PublishJob }>(
            `/workspaces/${activeWorkspace.id}/publishing`,
            {
              method: 'POST',
              body: {
                projectId: selectedProjectId,
                platform: p,
                deliveryMode,
                assetId: selectedAssetId,
                variantId: savedVariants[p]?.id || null,
                plannedDate: plannedIso,
                timezone: activeWorkspace.timezone || 'Asia/Jakarta',
                tiktokPublishMode,
              },
            }
          );

          if (canOfficial) {
            await apiRequest(
              `/workspaces/${activeWorkspace.id}/publishing/${created.job.id}/execute-official`,
              {
                method: 'POST',
                body: {
                  userConfirmedLivePublish: true,
                  tiktokPrivacyLevel: p === 'tiktok' ? tiktokPrivacyLevel : undefined,
                  tiktokPublishMode,
                  scheduledAt: plannedIso || undefined,
                },
              }
            );
            summaryMsgs.push(
              p === 'tiktok' && tiktokPublishMode === 'INBOX_UPLOAD'
                ? 'TikTok (masuk draft)'
                : `${PLATFORM_LABELS[p]} (antrean API)`
            );
          } else {
            await apiRequest(`/workspaces/${activeWorkspace.id}/publishing/${created.job.id}`, {
              method: 'PATCH',
              body: { status: 'READY_FOR_MANUAL_UPLOAD' },
            });
            summaryMsgs.push(`${PLATFORM_LABELS[p]} (siap upload manual / ZIP)`);
          }
        } catch (platformErr) {
          const detail =
            platformErr instanceof ApiError
              ? platformErr.message
              : 'Gagal menyiapkan publish.';
          failedMsgs.push(`${PLATFORM_LABELS[p]}: ${detail}`);
        }
      }

      if (selectedTargets.tiktok && summaryMsgs.some((m) => m.startsWith('TikTok'))) {
        const ttCaption = [drafts.tiktok.captionDescription, drafts.tiktok.hashtags.join(' ')]
          .filter(Boolean)
          .join(' ')
          .trim();
        if (ttCaption) setPostUploadTikTokCaption(ttCaption);
      }

      if (summaryMsgs.length > 0) {
        setNotice(`Berhasil disiapkan untuk ${summaryMsgs.join(', ')}.`);
      }
      if (failedMsgs.length > 0) {
        setError(failedMsgs.join(' · '));
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal menjalankan proses publish.');
    } finally {
      await Promise.all([loadWorkspaceOverview(), loadProjectBundle()]);
      setSubmitting(false);
    }
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setError('Gagal menyalin ke clipboard.');
    }
  };

  const handleDownloadZip = async (job: HydratedPublishJob) => {
    if (!activeWorkspace) return;
    setError(null);
    try {
      await downloadAuthenticatedBlob(
        `/workspaces/${activeWorkspace.id}/publishing/${job.id}/package`,
        `creator-os-${job.platform}-handoff.zip`
      );
      setNotice(`Paket ZIP ${PLATFORM_LABELS[job.platform]} berhasil diunduh.`);
      await loadWorkspaceOverview();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal mengunduh paket ZIP.');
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
      setNotice('Publikasi manual berhasil dikonfirmasi.');
      await loadWorkspaceOverview();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal konfirmasi publikasi.');
    } finally {
      setConfirming(false);
    }
  };

  const handleBgJobAction = async (jobId: string, action: 'retry' | 'cancel') => {
    if (!activeWorkspace) return;
    setError(null);
    try {
      await apiRequest(`/workspaces/${activeWorkspace.id}/jobs/${jobId}/${action}`, { method: 'POST' });
      setNotice(action === 'retry' ? 'Antrean dijalankan ulang.' : 'Antrean dibatalkan.');
      await loadWorkspaceOverview();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Gagal ${action} job.`);
    }
  };

  const previewCaptionText = drafts[previewPlatform].captionDescription || drafts[previewPlatform].title;
  const previewHeadlineText = drafts[previewPlatform].title || selectedProject?.title || 'Judul video kamu';
  const uploadDisabledReason = !selectedProjectId
    ? 'Buat atau pilih konten proyek terlebih dahulu.'
    : hasUnverifiedClaims
      ? 'Verifikasi semua klaim di Fact Ledger sebelum upload.'
      : !selectedAssetId
        ? 'Pilih atau unggah file video terlebih dahulu.'
        : selectedPlatformsList.length === 0
          ? 'Centang minimal 1 platform tujuan.'
          : null;
  const uploadDisabled = submitting || Boolean(uploadDisabledReason);

  return (
    <AppShell fullBleed>
      <input
        ref={fileInputRef}
        type="file"
        accept="video/mp4,video/webm,video/quicktime,video/x-m4v,.mp4,.mov,.webm,.m4v"
        className="sr-only"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleUploadVideoFile(file);
        }}
      />

      {/* Split Workspace matching Mockup Screen 1 (Desktop) & Screen 2 (Mobile) */}
      <div className="max-w-[1440px] mx-auto lg:grid lg:grid-cols-[360px_1fr] min-h-[calc(100vh-3.5rem)]">
        {/* LEFT PANEL (Desktop): 9:16 Preview + File Bar */}
        <aside className="hidden lg:flex flex-col bg-[#CED6E0] border-r border-slate-300/80 px-6 py-6 gap-5">
          {/* Platform Preview Pill Switcher */}
          <div className="flex items-center justify-between gap-2">
            <div
              role="tablist"
              aria-label="Pratinjau platform"
              className="inline-flex items-center bg-white rounded-full p-1 shadow-xs border border-slate-200/80"
            >
              {PLATFORM_ORDER.map((p) => {
                const active = previewPlatform === p;
                return (
                  <button
                    key={p}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setPreviewPlatform(p)}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                      active ? 'bg-[#111A24] text-white' : 'text-[#111A24] hover:bg-slate-100'
                    }`}
                  >
                    {PLATFORM_LABELS[p]}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setShowSafeZoneOverlay((prev) => !prev)}
              aria-pressed={showSafeZoneOverlay}
              title={showSafeZoneOverlay ? 'Sembunyikan overlay UI platform' : 'Tampilkan overlay UI platform'}
              className="p-2 rounded-full bg-white/80 hover:bg-white text-slate-700 border border-slate-200/80"
            >
              {showSafeZoneOverlay ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            </button>
          </div>

          {/* 9:16 Vertical Phone Preview */}
          <div className="relative w-full aspect-[9/16] rounded-2xl overflow-hidden bg-[#102436] shadow-md border border-slate-300/60">
            {videoStreamUrl ? (
              <video
                key={videoStreamUrl}
                src={videoStreamUrl}
                controls
                playsInline
                preload="metadata"
                onError={() =>
                  setVideoUploadError(
                    'Video gagal dimuat di pratinjau browser (cek codec MP4 H.264 / WebM atau muat ulang halaman).'
                  )
                }
                className="w-full h-full object-cover bg-[#0B1622]"
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center text-slate-200 gap-3">
                <FileVideo className="w-10 h-10 text-slate-400" aria-hidden="true" />
                <p className="text-sm font-semibold">Belum ada video dipilih</p>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Unggah file MP4/WebM vertikal (9:16) atau pilih dari pustaka workspace.
                </p>
                <button
                  type="button"
                  disabled={uploadingVideo}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#2454D8] hover:bg-[#1D46B8] text-white text-xs font-semibold disabled:opacity-60"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{uploadingVideo ? `Mengunggah (${uploadProgress}%)...` : 'Unggah video'}</span>
                </button>
                {videoUploadError && (
                  <p role="alert" className="text-[11px] text-[#FCA5A5] leading-snug">
                    {videoUploadError}
                  </p>
                )}
              </div>
            )}

            {/* Non-blocking Safe-Zone Overlay */}
            {showSafeZoneOverlay && (
              <div className="pointer-events-none absolute inset-0 flex flex-col justify-between">
                <div className="p-4 pt-6 bg-gradient-to-b from-[#0B1622]/70 via-transparent to-transparent">
                  <p className="font-display text-lg font-bold text-white leading-snug drop-shadow-sm line-clamp-2">
                    {previewHeadlineText}
                  </p>
                </div>

                <div className="relative flex-1 flex justify-end items-end pb-4 pr-2">
                  {/* Right action icons dead zone (Like/Comment/Share) */}
                  <div
                    aria-hidden="true"
                    className="w-12 h-44 rounded-lg cos-safezone-hatch border border-white/15"
                  />
                </div>

                {/* Bottom UI Safe Zone (lifted above native video scrubber when video is loaded) */}
                <div
                  className={`bg-[#0B1622]/85 px-4 py-3 text-white space-y-1 ${
                    videoStreamUrl ? 'mb-12' : ''
                  }`}
                >
                  <p className="text-xs font-semibold text-white">{activeChannelHandle}</p>
                  <p className="text-[11px] text-slate-200 leading-snug line-clamp-3">
                    {previewCaptionText || 'Caption video akan tampil di area ini.'}
                  </p>
                </div>
              </div>
            )}
          </div>

          {videoStreamUrl && videoUploadError && (
            <p role="alert" className="text-xs font-medium text-[#B91C1C]">
              {videoUploadError}
            </p>
          )}

          <p className="text-[11px] text-slate-600 leading-relaxed">
            Area bergaris dan blok bawah adalah perkiraan bagian yang tertutup tombol {PLATFORM_LABELS[previewPlatform]}.
          </p>

          {/* File Metadata & Replace Bar */}
          <div className="mt-auto pt-3 border-t border-slate-300/90 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-bold text-[#111A24] truncate">
                {selectedAsset ? selectedAsset.originalName : 'Belum ada file video'}
              </p>
              <p className="text-[11px] font-mono text-slate-600 truncate">
                {selectedAsset
                  ? `${formatDuration(selectedAsset.durationSec)}${
                      selectedAsset.width && selectedAsset.height
                        ? `, ${selectedAsset.width} × ${selectedAsset.height}`
                        : ''
                    }, ${formatFileSize(selectedAsset.sizeBytes)}`
                  : 'Format MP4 / WebM · Rasio 9:16'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowAssetPicker((prev) => !prev)}
              className="px-3.5 py-1.5 rounded-lg border border-slate-400 bg-white/70 hover:bg-white text-xs font-semibold text-[#111A24] shrink-0"
            >
              Ganti
            </button>
          </div>

          {showAssetPicker && (
            <div className="bg-white rounded-lg border border-slate-200 p-3 space-y-2 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#111A24]">Pilih atau unggah video</span>
                <button
                  type="button"
                  disabled={uploadingVideo}
                  onClick={() => fileInputRef.current?.click()}
                  className="text-xs font-semibold text-[#2454D8] hover:underline"
                >
                  {uploadingVideo ? `Mengunggah (${uploadProgress}%)...` : '+ Unggah baru'}
                </button>
              </div>
              {videoAssets.length > 0 && (
                <select
                  aria-label="Pilih file video dari pustaka"
                  value={selectedAssetId}
                  onChange={(e) => {
                    setSelectedAssetId(e.target.value);
                    setShowAssetPicker(false);
                  }}
                  className="w-full px-2.5 py-2 rounded-md border border-slate-300 text-xs text-[#111A24] bg-white"
                >
                  <option value="">-- Pilih video --</option>
                  {videoAssets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.originalName} ({formatFileSize(a.sizeBytes)})
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
        </aside>

        {/* RIGHT PANEL (Desktop) / FULL STACK (Mobile) */}
        <section className="px-4 sm:px-6 lg:px-10 py-6 lg:py-8 space-y-6">
          {/* Header Row */}
          <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-3">
            <h1 className="font-display text-3xl lg:text-[34px] font-bold text-[#111A24] tracking-tight">
              Publish video
            </h1>

            {/* Fact Ledger Status + Project Selector */}
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <span>Konten:</span>
              <select
                aria-label="Pilih konten proyek"
                value={selectedProjectId}
                onChange={(e) => setSelectedProjectId(e.target.value)}
                className="bg-transparent font-semibold text-[#111A24] underline decoration-slate-400 underline-offset-4 focus:outline-none max-w-[220px]"
              >
                {projects.length === 0 && <option value="">Belum ada konten</option>}
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
              <span aria-hidden="true">·</span>
              {claimsTotal === 0 ? (
                <Link to={selectedProjectId ? `/content/${selectedProjectId}` : '/content'} className="text-slate-600 hover:underline">
                  Belum ada klaim tercatat
                </Link>
              ) : hasUnverifiedClaims ? (
                <Link
                  to={`/content/${selectedProjectId}?tab=research`}
                  className="font-semibold text-[#B91C1C] hover:underline inline-flex items-center gap-1"
                >
                  <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {claimsVerified} dari {claimsTotal} klaim terverifikasi
                  </span>
                </Link>
              ) : (
                <span className="font-semibold text-[#15803D] inline-flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {claimsVerified} dari {claimsTotal} klaim terverifikasi
                  </span>
                </span>
              )}
            </div>
          </div>

          {/* Mobile Compact Video Card (Screen 2) */}
          <div className="lg:hidden bg-[#CED6E0]/75 border border-slate-300/80 rounded-xl p-4 flex items-center gap-4">
            <div className="w-16 h-28 rounded-lg overflow-hidden bg-[#102436] shrink-0 flex items-center justify-center">
              {videoStreamUrl ? (
                <video src={videoStreamUrl} muted playsInline preload="metadata" className="w-full h-full object-cover" />
              ) : (
                <FileVideo className="w-6 h-6 text-slate-400" />
              )}
            </div>
            <div className="min-w-0 flex-1 space-y-2">
              <div>
                <p className="text-sm font-bold text-[#111A24] truncate">
                  {selectedAsset ? selectedAsset.originalName : 'Belum ada video dipilih'}
                </p>
                <p className="text-xs font-mono text-slate-600">
                  {selectedAsset
                    ? `${formatDuration(selectedAsset.durationSec)}, ${formatFileSize(selectedAsset.sizeBytes)}`
                    : 'Unggah MP4/WebM untuk lanjut'}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setShowAssetPicker((prev) => !prev)}
                  className="px-3.5 py-2 rounded-lg border border-slate-400 bg-white/80 text-xs font-semibold text-[#111A24]"
                >
                  Ganti video
                </button>
                <button
                  type="button"
                  disabled={uploadingVideo}
                  onClick={() => fileInputRef.current?.click()}
                  className="px-3.5 py-2 rounded-lg bg-[#2454D8] text-white text-xs font-semibold disabled:opacity-60"
                >
                  {uploadingVideo ? `Mengunggah (${uploadProgress}%)...` : 'Unggah'}
                </button>
              </div>
              {videoUploadError && (
                <p role="alert" className="text-xs font-medium text-[#B91C1C]">
                  {videoUploadError}
                </p>
              )}
            </div>
          </div>

          {showAssetPicker && (
            <div className="lg:hidden bg-white rounded-xl border border-slate-200 p-4 space-y-2">
              <label htmlFor="mob-video-select" className="block text-xs font-semibold text-[#111A24]">
                Pilih video dari workspace
              </label>
              <select
                id="mob-video-select"
                value={selectedAssetId}
                onChange={(e) => {
                  setSelectedAssetId(e.target.value);
                  setShowAssetPicker(false);
                }}
                className="w-full px-3 py-2.5 rounded-lg border border-slate-300 text-sm text-[#111A24]"
              >
                <option value="">-- Pilih video --</option>
                {videoAssets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.originalName} ({formatFileSize(a.sizeBytes)})
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Fact Ledger Publish Blocker Banner */}
          {hasUnverifiedClaims && (
            <div
              role="alert"
              className="rounded-xl bg-[#FEF2F2] border border-[#FECACA] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-start gap-2.5 text-sm text-[#991B1B]">
                <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="font-semibold">Publish ditahan oleh Fact Ledger</p>
                  <p className="text-xs text-[#B91C1C] mt-0.5">
                    Baru {claimsVerified} dari {claimsTotal} klaim yang terverifikasi di konten ini. Baca dan centang semua sumber klaim dulu sebelum upload.
                  </p>
                </div>
              </div>
              <Link
                to={`/content/${selectedProjectId}?tab=research`}
                className="px-4 py-2 rounded-lg bg-[#B91C1C] hover:bg-[#991B1B] text-white text-xs font-semibold whitespace-nowrap self-start sm:self-center"
              >
                Buka Fact Ledger →
              </Link>
            </div>
          )}

          {error && (
            <div role="alert" className="rounded-xl bg-[#FEF2F2] border border-[#FECACA] p-3.5 text-sm text-[#B91C1C]">
              {error}
            </div>
          )}

          {notice && (
            <div
              role="status"
              className="rounded-xl bg-[#ECFDF5] border border-[#BBF7D0] p-3.5 text-sm text-[#166534] flex flex-col sm:flex-row sm:items-center justify-between gap-2"
            >
              <span>{notice}</span>
              {postUploadTikTokCaption && (
                <button
                  type="button"
                  onClick={() => void handleCopy('tt-post-caption', postUploadTikTokCaption)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#15803D] text-white text-xs font-semibold shrink-0"
                >
                  {copiedKey === 'tt-post-caption' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedKey === 'tt-post-caption' ? 'Caption tersalin' : 'Salin caption TikTok'}</span>
                </button>
              )}
            </div>
          )}

          {/* Mobile Compact Summary Card (Screen 2) */}
          <div className="lg:hidden bg-white rounded-xl border border-slate-200 p-4 space-y-2">
            <h2 className="font-display text-base font-bold text-[#111A24]">
              {currentTitle || selectedProject?.title || 'Judul belum diisi'}
            </h2>
            <p className="text-sm text-slate-600 line-clamp-2">
              {currentCaption || 'Tambahkan caption dan tagar sebelum upload.'}
            </p>
            <button
              type="button"
              onClick={() => setMobileMetaOpen((prev) => !prev)}
              className="text-sm font-semibold text-[#2454D8] hover:underline"
            >
              {mobileMetaOpen ? 'Tutup editor metadata' : 'Edit metadata'}
            </button>
          </div>

          {/* Metadata Editor Card (Always visible on Desktop, toggleable on Mobile) */}
          <div className={`${mobileMetaOpen ? 'block' : 'hidden lg:block'} space-y-3`}>
            {/* Tab Bar + Buat dari naskah */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div role="tablist" aria-label="Metadata per platform" className="flex items-center gap-1">
                {(['all', 'youtube', 'instagram', 'tiktok'] as MetadataTabKey[]).map((key) => {
                  const active = metaTab === key;
                  const label = key === 'all' ? 'Semua' : PLATFORM_LABELS[key];
                  return (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setMetaTab(key)}
                      className={`px-4 py-2 text-xs font-semibold rounded-t-lg transition-colors ${
                        active
                          ? 'bg-[#111A24] text-white'
                          : 'text-[#111A24] hover:bg-slate-200/70'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={generatingFromScript || !selectedProjectId}
                onClick={handleGenerateFromScript}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#2454D8] text-[#2454D8] hover:bg-[#2454D8]/5 text-xs font-semibold disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{generatingFromScript ? 'Menyusun...' : 'Buat dari naskah'}</span>
              </button>
            </div>

            <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4 shadow-xs">
              <div>
                <label htmlFor="pub-meta-title" className="block text-xs font-semibold text-[#111A24] mb-1.5">
                  Judul {metaTab !== 'all' && metaTab !== 'youtube' ? '(referensi internal)' : ''}
                </label>
                <input
                  id="pub-meta-title"
                  type="text"
                  value={currentTitle}
                  maxLength={100}
                  onChange={(e) => updateMetadataField('title', e.target.value)}
                  placeholder="Kenapa internet kamu lewat dasar laut?"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white text-sm text-[#111A24] focus:border-[#2454D8] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="pub-meta-caption" className="block text-xs font-semibold text-[#111A24] mb-1.5">
                  Caption dan tagar
                </label>
                <textarea
                  id="pub-meta-caption"
                  rows={4}
                  value={currentCaption}
                  onChange={(e) => updateMetadataField('captionDescription', e.target.value)}
                  placeholder="Tulis pengantar singkat yang jelas dan tagar relevan..."
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white text-sm text-[#111A24] focus:border-[#2454D8] focus:outline-none"
                />
                <div className="mt-1.5 flex items-center justify-between text-xs text-slate-500">
                  <span>
                    {metaTab === 'youtube'
                      ? 'Hanya berlaku untuk YouTube.'
                      : metaTab === 'all'
                        ? 'Mengedit semua platform sekaligus.'
                        : `Berlaku untuk ${PLATFORM_LABELS[metaTab]}.`}
                  </span>
                  <span className="font-mono tabular-nums">{currentCaption.length} karakter</span>
                </div>
              </div>

              {/* Visibilitas & Pengaturan Platform */}
              <div className="pt-2 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                {metaTab === 'tiktok' ? (
                  <>
                    <div>
                      <label htmlFor="pub-tiktok-privacy" className="block text-xs font-semibold text-[#111A24] mb-1">
                        Visibilitas TikTok
                      </label>
                      <select
                        id="pub-tiktok-privacy"
                        value={tiktokPrivacyLevel}
                        onChange={(e) => {
                          const val = e.target.value as TikTokPrivacyLevel;
                          setTiktokPrivacyLevel(val);
                          updateMetadataPatch({
                            visibility: val === 'PUBLIC_TO_EVERYONE' ? 'PUBLIC' : val === 'MUTUAL_FOLLOW_FRIENDS' ? 'UNLISTED' : 'PRIVATE',
                          });
                        }}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs text-[#111A24] focus:border-[#2454D8] focus:outline-none"
                      >
                        {(['SELF_ONLY', 'MUTUAL_FOLLOW_FRIENDS', 'PUBLIC_TO_EVERYONE'] as TikTokPrivacyLevel[]).map(
                          (lvl) => (
                            <option key={lvl} value={lvl}>
                              {TIKTOK_PRIVACY_LABELS[lvl]}
                            </option>
                          )
                        )}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="pub-tiktok-mode" className="block text-xs font-semibold text-[#111A24] mb-1">
                        Mode kirim TikTok
                      </label>
                      <select
                        id="pub-tiktok-mode"
                        value={tiktokPublishModeChoice}
                        onChange={(e) =>
                          setTiktokPublishModeChoice(e.target.value as 'AUTO' | 'INBOX_UPLOAD' | 'DIRECT_POST')
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs text-[#111A24] focus:border-[#2454D8] focus:outline-none"
                      >
                        <option value="AUTO">Otomatis (Masuk Draft jika belum diaudit)</option>
                        <option value="INBOX_UPLOAD">Masuk Draft TikTok (Inbox Upload)</option>
                        <option value="DIRECT_POST">Direct Post (Privat SELF_ONLY jika belum audit)</option>
                      </select>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <label htmlFor="pub-meta-visibility" className="block text-xs font-semibold text-[#111A24] mb-1">
                        Visibilitas {metaTab === 'all' ? '(Semua Platform)' : PLATFORM_LABELS[metaTab]}
                      </label>
                      <select
                        id="pub-meta-visibility"
                        value={currentDraft.visibility}
                        onChange={(e) => {
                          const vis = e.target.value as 'PUBLIC' | 'UNLISTED' | 'PRIVATE';
                          updateMetadataPatch({ visibility: vis });
                          if (metaTab === 'all') {
                            setTiktokPrivacyLevel(
                              vis === 'PUBLIC'
                                ? 'PUBLIC_TO_EVERYONE'
                                : vis === 'UNLISTED'
                                  ? 'MUTUAL_FOLLOW_FRIENDS'
                                  : 'SELF_ONLY'
                            );
                          }
                        }}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs text-[#111A24] focus:border-[#2454D8] focus:outline-none"
                      >
                        {(['PUBLIC', 'UNLISTED', 'PRIVATE'] as const).map((v) => (
                          <option key={v} value={v}>
                            {VISIBILITY_LABELS[v]}
                          </option>
                        ))}
                      </select>
                    </div>

                    {(metaTab === 'youtube' || metaTab === 'all') && (
                      <label className="flex items-center gap-2.5 px-3 py-2 rounded-lg border border-slate-200 bg-[#F8FAFC] text-xs text-[#111A24] cursor-pointer min-h-[36px]">
                        <input
                          type="checkbox"
                          checked={currentDraft.madeForKids}
                          onChange={(e) => updateMetadataPatch({ madeForKids: e.target.checked })}
                          className="w-4 h-4 rounded accent-[#2454D8]"
                        />
                        <span>Dibuat untuk anak-anak (YouTube COPPA)</span>
                      </label>
                    )}
                  </>
                )}
              </div>

              {/* Opsi Tambahan Collapsible */}
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setShowAdvancedMeta((prev) => !prev)}
                  className="text-xs font-semibold text-[#2454D8] hover:underline"
                >
                  {showAdvancedMeta
                    ? 'Sembunyikan opsi tambahan'
                    : 'Opsi tambahan (Kata kunci, kategori, komentar pin, CTA)'}
                </button>

                {showAdvancedMeta && (
                  <div className="mt-3 pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="pub-meta-keywords" className="block text-xs font-semibold text-[#111A24] mb-1">
                        Kata kunci / Tags (pisahkan koma)
                      </label>
                      <input
                        id="pub-meta-keywords"
                        type="text"
                        value={currentDraft.keywordsTags.join(', ')}
                        onChange={(e) =>
                          updateMetadataPatch({
                            keywordsTags: e.target.value
                              .split(',')
                              .map((s) => s.trim())
                              .filter(Boolean),
                          })
                        }
                        placeholder="kabel laut, internet, edukasi"
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs text-[#111A24] focus:border-[#2454D8] focus:outline-none"
                      />
                    </div>

                    <div>
                      <label htmlFor="pub-meta-category" className="block text-xs font-semibold text-[#111A24] mb-1">
                        Kategori / Audiens
                      </label>
                      <input
                        id="pub-meta-category"
                        type="text"
                        value={currentDraft.categoryOrAudience}
                        onChange={(e) => updateMetadataPatch({ categoryOrAudience: e.target.value })}
                        placeholder="Education"
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs text-[#111A24] focus:border-[#2454D8] focus:outline-none"
                      />
                    </div>

                    <div>
                      <label htmlFor="pub-meta-cta" className="block text-xs font-semibold text-[#111A24] mb-1">
                        CTA penutup
                      </label>
                      <input
                        id="pub-meta-cta"
                        type="text"
                        value={currentDraft.ctaText}
                        onChange={(e) => updateMetadataPatch({ ctaText: e.target.value })}
                        placeholder="Tulis di komentar topik berikutnya"
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs text-[#111A24] focus:border-[#2454D8] focus:outline-none"
                      />
                    </div>

                    <div>
                      <label htmlFor="pub-meta-pin" className="block text-xs font-semibold text-[#111A24] mb-1">
                        Draf komentar disematkan (sumber / catatan)
                      </label>
                      <input
                        id="pub-meta-pin"
                        type="text"
                        value={currentDraft.pinnedCommentDraft}
                        onChange={(e) => updateMetadataPatch({ pinnedCommentDraft: e.target.value })}
                        placeholder="Sumber riset: ..."
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs text-[#111A24] focus:border-[#2454D8] focus:outline-none"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Kirim ke Section */}
          <div className="space-y-2">
            <h2 className="font-display text-sm font-bold text-[#111A24]">Kirim ke</h2>
            <div className="border-t border-b border-slate-300 divide-y divide-slate-300">
              {PLATFORM_ORDER.map((p) => {
                const snap = platformStatusByKey[p];
                const isConnected = snap?.connectionStatus === 'CONNECTED';
                const canOfficial =
                  !isDemoSession &&
                  Boolean(snap?.officialApiPublishingEnabled || (p === 'tiktok' && snap?.inboxUploadEnabled));

                const desc =
                  p === 'youtube'
                    ? `Terbit langsung atau terjadwal · ${VISIBILITY_LABELS[drafts.youtube.visibility]}`
                    : p === 'instagram'
                      ? `Terbit sebagai Reels · ${VISIBILITY_LABELS[drafts.instagram.visibility]}`
                      : canOfficial && !snap?.directPostEnabled
                        ? `Masuk draft · ${TIKTOK_PRIVACY_LABELS[tiktokPrivacyLevel]}`
                        : `Masuk draft / mode manual dengan ZIP · ${TIKTOK_PRIVACY_LABELS[tiktokPrivacyLevel]}`;

                return (
                  <label
                    key={p}
                    className="py-3 flex items-center justify-between gap-3 cursor-pointer select-none min-h-[48px]"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <input
                        type="checkbox"
                        checked={selectedTargets[p]}
                        onChange={(e) =>
                          setSelectedTargets((prev) => ({ ...prev, [p]: e.target.checked }))
                        }
                        className="w-5 h-5 rounded accent-[#2454D8] shrink-0"
                      />
                      <span className="text-sm font-bold text-[#111A24] w-24 shrink-0">
                        {PLATFORM_LABELS[p]}
                      </span>
                      <span className="hidden sm:inline text-xs text-slate-600 truncate">{desc}</span>
                    </div>

                    <span
                      className={`text-xs font-semibold shrink-0 ${
                        isConnected ? 'text-[#15803D]' : 'text-slate-600'
                      }`}
                    >
                      {isConnected ? 'Tersambung' : 'Mode manual'}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Waktu + Upload CTA Row */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pt-1">
            <fieldset className="space-y-2">
              <legend className="text-sm font-bold text-[#111A24]">Waktu</legend>
              <div className="flex flex-wrap items-center gap-5">
                <label className="inline-flex items-center gap-2 text-sm text-[#111A24] cursor-pointer min-h-[40px]">
                  <input
                    type="radio"
                    name="publish-schedule-mode"
                    checked={scheduleMode === 'now'}
                    onChange={() => setScheduleMode('now')}
                    className="w-4 h-4 accent-[#2454D8]"
                  />
                  <span>Sekarang</span>
                </label>
                <label className="inline-flex items-center gap-2 text-sm text-[#111A24] cursor-pointer min-h-[40px]">
                  <input
                    type="radio"
                    name="publish-schedule-mode"
                    checked={scheduleMode === 'schedule'}
                    onChange={() => setScheduleMode('schedule')}
                    className="w-4 h-4 accent-[#2454D8]"
                  />
                  <span>Jadwalkan</span>
                </label>

                {scheduleMode === 'schedule' && (
                  <input
                    type="datetime-local"
                    aria-label="Waktu penjadwalan publish"
                    value={scheduledDateTime}
                    onChange={(e) => setScheduledDateTime(e.target.value)}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-mono text-[#111A24]"
                  />
                )}
              </div>
            </fieldset>

            <div className="flex flex-col md:items-end gap-1.5 w-full md:w-auto">
              <button
                type="button"
                disabled={uploadDisabled}
                onClick={handlePublishAll}
                className="w-full md:w-auto px-7 py-3.5 rounded-xl bg-[#2454D8] hover:bg-[#1D46B8] disabled:bg-slate-400 disabled:cursor-not-allowed text-white font-display text-sm font-bold transition-colors shadow-xs"
              >
                {submitting
                  ? 'Memproses...'
                  : `Upload ke ${selectedPlatformsList.length} platform`}
              </button>
              {uploadDisabledReason && (
                <p className="text-[11px] font-medium text-slate-600 md:text-right">
                  {uploadDisabledReason}
                </p>
              )}
              {error && (
                <p role="alert" className="text-xs font-semibold text-[#B91C1C] md:text-right max-w-md">
                  {error}
                </p>
              )}
            </div>
          </div>

          {/* Existing Handoffs & Background Queue (Compact) */}
          <div className="pt-6 border-t border-slate-300 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-sm font-bold text-[#111A24]">
                Antrean & Riwayat Publish ({jobs.length})
              </h2>
              <button
                type="button"
                onClick={() => void loadWorkspaceOverview()}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-[#111A24]"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Segarkan</span>
              </button>
            </div>

            {loading ? (
              <div className="h-24 rounded-xl bg-white/60 border border-slate-200 animate-pulse" />
            ) : jobs.length === 0 ? (
              <p className="text-xs text-slate-600">Belum ada riwayat publish di workspace ini.</p>
            ) : (
              <div className="space-y-3">
                {jobs.slice(0, 8).map((job) => {
                  const meta = job.variant?.manual;
                  const copyBundle = meta
                    ? [meta.title, meta.captionDescription, meta.hashtags.join(' ')].filter(Boolean).join('\n\n')
                    : '';
                  const isDone = job.status === 'MANUALLY_PUBLISHED' || job.status === 'PUBLISHED_API';
                  return (
                    <div
                      key={job.id}
                      className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-bold text-[#111A24]">{PLATFORM_LABELS[job.platform]}</span>
                          <span
                            className={`px-2 py-0.5 rounded font-mono text-[11px] font-medium ${
                              isDone
                                ? 'bg-[#ECFDF5] text-[#15803D]'
                                : 'bg-[#EDF1F5] text-slate-700'
                            }`}
                          >
                            {job.status.replace(/_/g, ' ')}
                          </span>
                          {job.plannedDate && (
                            <span className="font-mono text-[11px] text-slate-500">
                              {job.plannedDate.slice(0, 16).replace('T', ' ')}
                            </span>
                          )}
                        </div>
                        <p className="text-sm font-medium text-[#111A24] truncate">{job.projectTitle}</p>
                        {job.providerErrorMessage && (
                          <p className="text-xs text-[#B91C1C]">{job.providerErrorMessage}</p>
                        )}
                        {job.userProvidedPublicUrl && (
                          <a
                            href={job.userProvidedPublicUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-medium text-[#2454D8] hover:underline"
                          >
                            <span>Lihat tautan terbit</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {copyBundle && (
                          <button
                            type="button"
                            onClick={() => void handleCopy(job.id, copyBundle)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-[#111A24] hover:bg-slate-50"
                          >
                            {copiedKey === job.id ? <Check className="w-3.5 h-3.5 text-[#15803D]" /> : <Copy className="w-3.5 h-3.5" />}
                            <span>{copiedKey === job.id ? 'Tersalin' : 'Salin caption'}</span>
                          </button>
                        )}
                        {job.asset && (
                          <button
                            type="button"
                            onClick={() => void handleDownloadZip(job)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-[#111A24] hover:bg-slate-50"
                          >
                            <Package className="w-3.5 h-3.5" />
                            <span>ZIP</span>
                          </button>
                        )}
                        {job.deliveryMode === 'MANUAL_UPLOAD' && !isDone && (
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmingJob(job);
                              setPublicUrl('');
                              setPublishedAt(new Date().toISOString().slice(0, 16));
                              setConfirmNotes('');
                            }}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#111A24] text-white text-xs font-semibold hover:bg-[#1B2736]"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Konfirmasi terbit</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {backgroundJobs.length > 0 && (
              <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-2.5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Worker Antrean API ({backgroundJobs.length})
                </h3>
                <div className="divide-y divide-slate-100">
                  {backgroundJobs.slice(0, 5).map((bg) => (
                    <div key={bg.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <p className="font-semibold text-[#111A24]">
                          {bg.type} · {bg.platform || 'workspace'} ·{' '}
                          <span className="font-mono text-slate-600">{bg.status}</span>
                        </p>
                        {bg.lastErrorMessage && (
                          <p className="text-[#B91C1C] truncate">{bg.lastErrorMessage}</p>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {(bg.status === 'FAILED' || bg.status === 'DEAD_LETTER') && (
                          <button
                            type="button"
                            onClick={() => void handleBgJobAction(bg.id, 'retry')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 text-[#111A24]"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Ulangi</span>
                          </button>
                        )}
                        {(bg.status === 'PENDING' || bg.status === 'RETRY_SCHEDULED' || bg.status === 'RUNNING') && (
                          <button
                            type="button"
                            onClick={() => void handleBgJobAction(bg.id, 'cancel')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-200 text-[#B91C1C]"
                          >
                            <XCircle className="w-3 h-3" />
                            <span>Batal</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Manual Publication Confirmation Modal */}
      {confirmingJob && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Konfirmasi Publikasi Manual"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111A24]/60"
          onClick={() => setConfirmingJob(null)}
        >
          <form
            onSubmit={handleConfirmManualPublish}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-xl bg-white border border-slate-200 p-6 space-y-4 shadow-2xl"
          >
            <h2 className="font-display text-lg font-bold text-[#111A24]">
              Konfirmasi Publish Manual ({PLATFORM_LABELS[confirmingJob.platform]})
            </h2>
            <p className="text-xs text-slate-600">
              Tempelkan tautan video yang sudah kamu upload di aplikasi {PLATFORM_LABELS[confirmingJob.platform]} untuk mencatat status terbit.
            </p>
            <div>
              <label htmlFor="conf-url" className="block text-xs font-semibold text-[#111A24] mb-1">
                URL Publik Video
              </label>
              <input
                id="conf-url"
                type="url"
                required
                value={publicUrl}
                onChange={(e) => setPublicUrl(e.target.value)}
                placeholder="https://..."
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm text-[#111A24]"
              />
            </div>
            <div>
              <label htmlFor="conf-at" className="block text-xs font-semibold text-[#111A24] mb-1">
                Waktu Terbit
              </label>
              <input
                id="conf-at"
                type="text"
                required
                value={publishedAt}
                onChange={(e) => setPublishedAt(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-mono text-[#111A24]"
              />
            </div>
            <div>
              <label htmlFor="conf-notes" className="block text-xs font-semibold text-[#111A24] mb-1">
                Catatan (opsional)
              </label>
              <input
                id="conf-notes"
                type="text"
                value={confirmNotes}
                onChange={(e) => setConfirmNotes(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm text-[#111A24]"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmingJob(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-[#111A24]"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={confirming}
                className="px-4 py-2 rounded-lg bg-[#2454D8] text-white text-xs font-semibold disabled:opacity-50"
              >
                {confirming ? 'Menyimpan...' : 'Simpan konfirmasi'}
              </button>
            </div>
          </form>
        </div>
      )}
    </AppShell>
  );
}

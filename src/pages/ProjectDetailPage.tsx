import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ExternalLink, FolderOpen, Save, Send } from 'lucide-react';
import type {
  ActivityEvent,
  Asset,
  ContentProject,
  MetadataValidationIssue,
  PlatformKey,
  PlatformVariant,
  ProjectLifecycleStatus,
  PublishJob,
  ResearchClaim,
  ResearchSource,
  ScriptVersion,
  StoryboardScene,
} from '../../shared/domain';
import { AppShell } from '../components/AppShell';
import { PlatformMetadataTab } from '../components/project/PlatformMetadataTab';
import { ResearchVaultTab } from '../components/project/ResearchVaultTab';
import { ScriptStudioTab } from '../components/project/ScriptStudioTab';
import { StoryboardStudioTab } from '../components/project/StoryboardStudioTab';
import { useAuth } from '../context/AuthContext';
import { apiRequest, ApiError } from '../lib/api';

interface ProjectBundle {
  project: ContentProject;
  sources: ResearchSource[];
  claims: ResearchClaim[];
  scriptVersions: ScriptVersion[];
  storyboardScenes: StoryboardScene[];
  assets: Asset[];
  workspaceAssets: Asset[];
  variants: PlatformVariant[];
  validations: Record<PlatformKey, MetadataValidationIssue[]>;
  publishJobs: PublishJob[];
  activityEvents: ActivityEvent[];
}

type ProjectTab = 'ledger' | 'overview' | 'research' | 'script' | 'storyboard' | 'metadata' | 'activity';

function formatClock(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const LIFECYCLE_OPTIONS: ProjectLifecycleStatus[] = [
  'IDEA',
  'RESEARCH',
  'SCRIPTING',
  'STORYBOARDING',
  'PRODUCTION',
  'METADATA',
  'READY_TO_PUBLISH',
  'PUBLISHED',
  'ARCHIVED',
];

export function ProjectDetailPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [searchParams] = useSearchParams();
  const { activeWorkspace } = useAuth();

  const tabParam = searchParams.get('tab') as ProjectTab | null;
  const initialTab: ProjectTab =
    tabParam && ['ledger', 'overview', 'research', 'script', 'storyboard', 'metadata', 'activity'].includes(tabParam)
      ? tabParam
      : 'ledger';

  const [bundle, setBundle] = useState<ProjectBundle | null>(null);
  const [activeTab, setActiveTab] = useState<ProjectTab>(initialTab);
  const [togglingClaimId, setTogglingClaimId] = useState<string | null>(null);

  useEffect(() => {
    if (
      tabParam &&
      ['ledger', 'overview', 'research', 'script', 'storyboard', 'metadata', 'activity'].includes(tabParam)
    ) {
      setActiveTab(tabParam);
    }
  }, [tabParam]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Editable project overview fields
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState<ProjectLifecycleStatus>('RESEARCH');
  const [targetDurationSec, setTargetDurationSec] = useState(55);
  const [wordsPerMinute, setWordsPerMinute] = useState(155);
  const [tone, setTone] = useState('');
  const [plannedPublishDate, setPlannedPublishDate] = useState('');
  const [transcriptNotes, setTranscriptNotes] = useState('');
  const [productionNotes, setProductionNotes] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const loadBundle = useCallback(async () => {
    if (!activeWorkspace || !projectId) return;
    setError(null);
    try {
      const res = await apiRequest<ProjectBundle>(
        `/workspaces/${activeWorkspace.id}/projects/${projectId}`
      );
      setBundle(res);
      setTitle(res.project.title);
      setSummary(res.project.summary);
      setCategory(res.project.category);
      setStatus(res.project.status);
      setTargetDurationSec(res.project.targetDurationSec);
      setWordsPerMinute(res.project.wordsPerMinute);
      setTone(res.project.tone);
      setPlannedPublishDate(res.project.plannedPublishDate ? res.project.plannedPublishDate.slice(0, 10) : '');
      setTranscriptNotes(res.project.transcriptNotes);
      setProductionNotes(res.project.productionNotes);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load content project.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace?.id, projectId]);

  useEffect(() => {
    setLoading(true);
    void loadBundle();
  }, [loadBundle]);

  const handleSaveProjectOverview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace || !projectId) return;
    setSavingMeta(true);
    setSavedNotice(null);
    setError(null);
    try {
      await apiRequest(`/workspaces/${activeWorkspace.id}/projects/${projectId}`, {
        method: 'PATCH',
        body: {
          title: title.trim(),
          summary: summary.trim(),
          category: category.trim(),
          status,
          targetDurationSec: Number(targetDurationSec) || 55,
          wordsPerMinute: Number(wordsPerMinute) || 155,
          tone: tone.trim(),
          plannedPublishDate: plannedPublishDate ? `${plannedPublishDate}T16:00:00.000Z` : null,
          transcriptNotes,
          productionNotes,
        },
      });
      await loadBundle();
      setSavedNotice('Project overview and notes saved.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update project.');
    } finally {
      setSavingMeta(false);
    }
  };

  if (loading) {
    return (
      <AppShell breadcrumbs={[{ label: 'Content Studio', to: '/content' }, { label: 'Loading...' }]}>
        <div className="space-y-4">
          <div className="h-16 rounded-xl bg-[#151A22] border border-[#2A3340] animate-pulse" />
          <div className="h-64 rounded-xl bg-[#151A22] border border-[#2A3340] animate-pulse" />
        </div>
      </AppShell>
    );
  }

  if (!bundle || !activeWorkspace) {
    return (
      <AppShell breadcrumbs={[{ label: 'Content Studio', to: '/content' }, { label: 'Not Found' }]}>
        <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-8 space-y-3">
          <p className="text-base font-semibold text-[#F3F5F7]">Project unavailable</p>
          <p className="text-sm text-[#FCA5A5]">{error || 'Project could not be found in this workspace.'}</p>
          <Link to="/content" className="text-sm text-[#8B7CFF] underline">
            Return to Content Studio
          </Link>
        </div>
      </AppShell>
    );
  }

  const latestBeats = bundle.scriptVersions[0]?.beats || [];

  const handleToggleClaimVerified = async (claim: ResearchClaim) => {
    if (!activeWorkspace || !bundle) return;
    if (claim.sourceIds.length === 0 && claim.verificationStatus !== 'VERIFIED') {
      setError('Tambahkan tautan sumber di tab Riset & Fact Ledger sebelum mencentang klaim.');
      return;
    }
    setTogglingClaimId(claim.id);
    setError(null);
    try {
      await apiRequest(
        `/workspaces/${activeWorkspace.id}/projects/${bundle.project.id}/claims/${claim.id}`,
        {
          method: 'PATCH',
          body: {
            verificationStatus: claim.verificationStatus === 'VERIFIED' ? 'UNVERIFIED' : 'VERIFIED',
          },
        }
      );
      await loadBundle();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal memperbarui status klaim.');
    } finally {
      setTogglingClaimId(null);
    }
  };

  return (
    <AppShell
      breadcrumbs={[
        { label: 'Konten', to: '/content' },
        { label: bundle.project.title },
      ]}
    >
      <div className="space-y-6">
        {/* Project Header (Mockup Screen 4) */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="font-display text-3xl lg:text-[34px] font-bold text-[#111A24] tracking-tight">
              {bundle.project.title}
            </h1>
            <p className="mt-1 text-xs text-slate-600">
              {bundle.project.category} · {bundle.project.status.replace(/_/g, ' ')} ·{' '}
              <span className="font-mono">v{bundle.project.version}</span>
            </p>
          </div>

          <Link
            to={`/publishing?projectId=${bundle.project.id}`}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#2454D8] hover:bg-[#1D46B8] text-white text-sm font-bold whitespace-nowrap self-start sm:self-center shadow-xs"
          >
            <span>Lanjut ke Publish</span>
          </Link>
        </div>

        {/* Project Workspace Sub-Navigation */}
        <div
          role="tablist"
          aria-label="Bagian proyek"
          className="flex items-center gap-1 overflow-x-auto pb-1 border-b border-slate-300"
        >
          {(
            [
              ['ledger', 'Naskah & Fact Ledger'],
              ['research', `Riset & Klaim (${bundle.sources.length}/${bundle.claims.length})`],
              ['script', `Editor Naskah (v${bundle.scriptVersions[0]?.versionNumber || 1})`],
              ['storyboard', `Storyboard (${bundle.storyboardScenes.length})`],
              ['metadata', 'Metadata Platform (3)'],
              ['overview', 'Detail Proyek'],
              ['activity', `Aset & Aktivitas (${bundle.assets.length})`],
            ] as Array<[ProjectTab, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={activeTab === key}
              onClick={() => setActiveTab(key)}
              className={`px-3.5 py-2 text-xs font-semibold rounded-t-lg whitespace-nowrap transition-colors border-b-2 ${
                activeTab === key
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

        {/* Default Editorial Naskah + Fact Ledger View (Mockup Screen 4) */}
        {activeTab === 'ledger' && (
          <div className="grid grid-cols-1 lg:grid-cols-[1.6fr_1fr] gap-8 items-start">
            {/* Left: Naskah per adegan */}
            <section className="space-y-3">
              <div className="flex items-center justify-between border-b-2 border-[#111A24] pb-2">
                <h2 className="font-display text-base font-bold text-[#111A24]">Naskah per adegan</h2>
                <button
                  type="button"
                  onClick={() => setActiveTab('script')}
                  className="text-xs font-semibold text-[#2454D8] hover:underline"
                >
                  Edit naskah →
                </button>
              </div>

              {latestBeats.length === 0 ? (
                <p className="text-sm text-slate-600 py-4">Belum ada adegan di naskah ini.</p>
              ) : (
                <div className="divide-y divide-slate-300 border-b border-slate-300">
                  {(() => {
                    let cursor = 0;
                    return latestBeats.map((beat) => {
                      const start = cursor;
                      const dur = Math.max(1, beat.estimatedDurationSec || 5);
                      cursor += dur;
                      const labelMap: Record<string, string> = {
                        HOOK: 'Hook',
                        CURIOSITY_GAP: 'Konflik',
                        SETUP: 'Setup',
                        ESCALATION: 'Eskalasi',
                        EXPLANATION: 'Penjelasan',
                        REVELATION: 'Reveal',
                        PAYOFF: 'Payoff',
                        ENDING_CTA: 'Penutup',
                      };
                      return (
                        <div
                          key={beat.id}
                          className="py-3.5 grid grid-cols-1 sm:grid-cols-[130px_1fr_0.8fr] gap-3 items-start text-sm"
                        >
                          <div>
                            <p className="font-bold text-[#111A24]">
                              {labelMap[beat.type] || beat.type}
                            </p>
                            <p className="text-xs font-mono text-slate-500 mt-0.5">
                              {formatClock(start)} sampai {formatClock(cursor)}
                            </p>
                          </div>
                          <p className="text-[#111A24] leading-relaxed">
                            {beat.narration || <span className="text-slate-400 italic">Narasi belum diisi</span>}
                          </p>
                          <p className="text-xs text-slate-600 leading-relaxed">
                            {beat.visualCue || '—'}
                          </p>
                        </div>
                      );
                    });
                  })()}
                </div>
              )}
            </section>

            {/* Right: Fact Ledger Card */}
            <aside className="bg-white rounded-xl border border-slate-200 p-5 space-y-4 shadow-xs">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="font-display text-base font-bold text-[#111A24]">Fact Ledger</h2>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Centang setelah sumbernya kamu baca sendiri.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('research')}
                  className="text-xs font-semibold text-[#2454D8] hover:underline shrink-0"
                >
                  + Tambah
                </button>
              </div>

              {bundle.claims.length === 0 ? (
                <div className="py-4 text-xs text-slate-600 space-y-2">
                  <p>Belum ada klaim fakta yang dicatat untuk video ini.</p>
                  <button
                    type="button"
                    onClick={() => setActiveTab('research')}
                    className="font-semibold text-[#2454D8] hover:underline"
                  >
                    Catat sumber & klaim →
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-slate-200 border-t border-slate-200">
                  {bundle.claims.map((claim) => {
                    const isVerified = claim.verificationStatus === 'VERIFIED';
                    const linkedSources = bundle.sources.filter((s) => claim.sourceIds.includes(s.id));
                    const hasSource = linkedSources.length > 0;

                    return (
                      <div key={claim.id} className="py-3.5 flex items-start gap-3">
                        <input
                          type="checkbox"
                          aria-label={`Verifikasi klaim: ${claim.statement}`}
                          checked={isVerified}
                          disabled={togglingClaimId === claim.id || (!hasSource && !isVerified)}
                          onChange={() => void handleToggleClaimVerified(claim)}
                          className="mt-0.5 w-4 h-4 rounded accent-[#15803D] shrink-0 disabled:opacity-40"
                        />
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className="text-sm font-medium text-[#111A24] leading-snug">
                            {claim.statement}
                          </p>
                          <div className="text-xs text-slate-500 space-y-0.5">
                            {hasSource ? (
                              linkedSources.map((src) => (
                                <p key={src.id} className="truncate">
                                  Sumber:{' '}
                                  {src.url ? (
                                    <a
                                      href={src.url}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="text-[#2454D8] hover:underline inline-flex items-center gap-1"
                                    >
                                      <span>{src.title || src.publisher || src.url}</span>
                                      <ExternalLink className="w-3 h-3 shrink-0" />
                                    </a>
                                  ) : (
                                    <span>{src.title}</span>
                                  )}
                                  {!isVerified && ' · belum dibaca'}
                                </p>
                              ))
                            ) : (
                              <p className="text-[#B91C1C]">
                                Belum ada tautan sumber — tambahkan sumber dulu sebelum centang.
                              </p>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </aside>
          </div>
        )}

        {activeTab === 'overview' && (
          <form onSubmit={handleSaveProjectOverview} className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-8 bg-[#151A22] border border-[#2A3340] rounded-xl p-6 space-y-5">
              {savedNotice && (
                <div role="status" className="p-3 rounded-lg bg-[#14241B] border border-[#4ADE80]/40 text-xs text-[#86EFAC]">
                  {savedNotice}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label htmlFor="proj-title" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Project Title
                  </label>
                  <input
                    id="proj-title"
                    type="text"
                    required
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>

                <div>
                  <label htmlFor="proj-status" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Lifecycle Status
                  </label>
                  <select
                    id="proj-status"
                    value={status}
                    onChange={(e) => setStatus(e.target.value as ProjectLifecycleStatus)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  >
                    {LIFECYCLE_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt.replace(/_/g, ' ')}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="proj-cat" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Category
                  </label>
                  <input
                    id="proj-cat"
                    type="text"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="proj-summary" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Core Summary & Thesis
                  </label>
                  <textarea
                    id="proj-summary"
                    rows={3}
                    value={summary}
                    onChange={(e) => setSummary(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>

                <div>
                  <label htmlFor="proj-dur" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Target Duration (sec)
                  </label>
                  <input
                    id="proj-dur"
                    type="number"
                    min={10}
                    max={600}
                    value={targetDurationSec}
                    onChange={(e) => setTargetDurationSec(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm font-mono tabular-nums text-[#F3F5F7]"
                  />
                </div>

                <div>
                  <label htmlFor="proj-wpm" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Voice-Over Pacing (WPM)
                  </label>
                  <input
                    id="proj-wpm"
                    type="number"
                    min={80}
                    max={260}
                    value={wordsPerMinute}
                    onChange={(e) => setWordsPerMinute(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm font-mono tabular-nums text-[#F3F5F7]"
                  />
                </div>

                <div>
                  <label htmlFor="proj-tone" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Editorial Tone
                  </label>
                  <input
                    id="proj-tone"
                    type="text"
                    value={tone}
                    onChange={(e) => setTone(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>

                <div>
                  <label htmlFor="proj-date" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Planned Target Date
                  </label>
                  <input
                    id="proj-date"
                    type="date"
                    value={plannedPublishDate}
                    onChange={(e) => setPlannedPublishDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm font-mono text-[#F3F5F7]"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="proj-transcript" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Manual Transcript & Recording Notes
                  </label>
                  <textarea
                    id="proj-transcript"
                    rows={3}
                    value={transcriptNotes}
                    onChange={(e) => setTranscriptNotes(e.target.value)}
                    placeholder="Manual transcript notes, voice-over takes, pacing observations..."
                    className="w-full px-3.5 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="proj-prod-notes" className="block text-xs font-medium text-[#A0AAB7] mb-1">
                    Production & Export Notes
                  </label>
                  <textarea
                    id="proj-prod-notes"
                    rows={2}
                    value={productionNotes}
                    onChange={(e) => setProductionNotes(e.target.value)}
                    placeholder="Render codec notes, subtitle safe zones, manual handoff notes..."
                    className="w-full px-3.5 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  />
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingMeta}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF] disabled:opacity-60"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingMeta ? 'Saving...' : 'Save Project Details'}</span>
                </button>
              </div>
            </div>

            <aside className="lg:col-span-4 space-y-5">
              <section className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-3">
                <h2 className="font-display text-sm font-semibold text-[#F3F5F7]">
                  Production Checklist
                </h2>
                <ul className="space-y-2 text-xs text-[#A0AAB7]">
                  <li>Sources logged: <span className="font-mono text-[#F3F5F7]">{bundle.sources.length}</span></li>
                  <li>Factual claims: <span className="font-mono text-[#F3F5F7]">{bundle.claims.length}</span></li>
                  <li>Script revisions: <span className="font-mono text-[#F3F5F7]">{bundle.scriptVersions.length}</span></li>
                  <li>Storyboard scenes: <span className="font-mono text-[#F3F5F7]">{bundle.storyboardScenes.length}</span></li>
                  <li>Uploaded media files: <span className="font-mono text-[#F3F5F7]">{bundle.assets.length}</span></li>
                  <li>Publishing handoffs: <span className="font-mono text-[#F3F5F7]">{bundle.publishJobs.length}</span></li>
                </ul>
                <div className="pt-2 flex flex-col gap-2">
                  <Link
                    to={`/assets?projectId=${bundle.project.id}`}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-[#1B222D] border border-[#2A3340] text-[#F3F5F7] hover:border-[#8B7CFF]"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    <span>Upload Finished Video</span>
                  </Link>
                  <Link
                    to={`/publishing?projectId=${bundle.project.id}`}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-[#1B222D] border border-[#2A3340] text-[#C8F36A] hover:border-[#C8F36A]"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Open Publishing Center</span>
                  </Link>
                </div>
              </section>
            </aside>
          </form>
        )}

        {activeTab === 'research' && (
          <ResearchVaultTab
            workspaceId={activeWorkspace.id}
            projectId={bundle.project.id}
            sources={bundle.sources}
            claims={bundle.claims}
            onRefresh={loadBundle}
          />
        )}

        {activeTab === 'script' && (
          <ScriptStudioTab
            workspaceId={activeWorkspace.id}
            projectId={bundle.project.id}
            wordsPerMinute={bundle.project.wordsPerMinute}
            targetDurationSec={bundle.project.targetDurationSec}
            scriptVersions={bundle.scriptVersions}
            claims={bundle.claims}
            onRefresh={loadBundle}
          />
        )}

        {activeTab === 'storyboard' && (
          <StoryboardStudioTab
            workspaceId={activeWorkspace.id}
            projectId={bundle.project.id}
            projectTitle={bundle.project.title}
            scenes={bundle.storyboardScenes}
            beats={latestBeats}
            assets={bundle.workspaceAssets}
            onRefresh={loadBundle}
          />
        )}

        {activeTab === 'metadata' && (
          <PlatformMetadataTab
            workspaceId={activeWorkspace.id}
            projectId={bundle.project.id}
            variants={bundle.variants}
            validations={bundle.validations}
            assets={bundle.workspaceAssets}
            onRefresh={loadBundle}
          />
        )}

        {activeTab === 'activity' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <section className="lg:col-span-6 bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                  Project Media Assets ({bundle.assets.length})
                </h2>
                <Link
                  to={`/assets?projectId=${bundle.project.id}`}
                  className="text-xs font-medium text-[#8B7CFF] hover:underline"
                >
                  Upload in Asset Library
                </Link>
              </div>
              {bundle.assets.length === 0 ? (
                <p className="text-xs text-[#707C8C]">
                  No media files linked to this project yet. Upload your finished MP4/WebM render or thumbnail in Asset Library.
                </p>
              ) : (
                <ul className="divide-y divide-[#2A3340]">
                  {bundle.assets.map((asset) => (
                    <li key={asset.id} className="py-3 first:pt-0 text-xs space-y-1">
                      <p className="text-sm font-medium text-[#F3F5F7]">{asset.originalName}</p>
                      <p className="text-[#A0AAB7] font-mono tabular-nums">
                        {asset.assetType} · {asset.detectedMimeType} · {(asset.sizeBytes / 1024).toFixed(1)} KB
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="lg:col-span-6 bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-4">
              <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                Project Activity History ({bundle.activityEvents.length})
              </h2>
              {bundle.activityEvents.length === 0 ? (
                <p className="text-xs text-[#707C8C]">No project activity recorded yet.</p>
              ) : (
                <ul className="divide-y divide-[#2A3340]">
                  {bundle.activityEvents.map((evt) => (
                    <li key={evt.id} className="py-3 first:pt-0 text-xs">
                      <p className="text-[#F3F5F7]">{evt.summary}</p>
                      <p className="mt-1 text-[#707C8C] font-mono tabular-nums">
                        {evt.action} · {evt.actorEmail} · {evt.createdAt.replace('T', ' ').slice(0, 16)}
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

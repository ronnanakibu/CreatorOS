import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowUpRight,
  Clapperboard,
  FolderOpen,
  Lock,
  Plus,
  Send,
  SlidersHorizontal,
} from 'lucide-react';
import type {
  AIProviderStatusSnapshot,
  AuditEvent,
  ContentProject,
  DemoAnalyticsPayload,
  PlatformIntegrationSnapshot,
  PlatformKey,
  PublishJob,
  Workspace,
} from '../../shared/domain';
import { AppShell } from '../components/AppShell';
import { useAuth } from '../context/AuthContext';
import { apiRequest, ApiError } from '../lib/api';

interface OverviewResponse {
  workspace: Workspace;
  summary: {
    totalIdeas: number;
    activeIdeas: number;
    totalProjects: number;
    projectStatusCounts: Record<string, number>;
    totalAssets: number;
    videoAssetsCount: number;
    totalPublishJobs: number;
    manuallyPublishedCount: number;
    readyForManualUploadCount: number;
    channelsCount: number;
  };
  upcomingJobs: Array<PublishJob & { projectTitle: string }>;
  recentProjects: ContentProject[];
  recentAudit: AuditEvent[];
  analytics: DemoAnalyticsPayload | null;
  aiProvider: AIProviderStatusSnapshot;
  platforms: PlatformIntegrationSnapshot[];
}

const PLATFORM_LABELS: Record<PlatformKey, string> = {
  youtube: 'YouTube Shorts',
  instagram: 'Instagram Reels',
  tiktok: 'TikTok',
};

function MiniPerformanceSparkline({
  series,
  platformFilter,
}: {
  series: NonNullable<DemoAnalyticsPayload['timeSeries']>;
  platformFilter: 'all' | PlatformKey;
}) {
  if (series.length === 0) return null;
  const values = series.map((pt) =>
    platformFilter === 'youtube'
      ? pt.youtubeViews
      : platformFilter === 'instagram'
        ? pt.instagramViews
        : platformFilter === 'tiktok'
          ? pt.tiktokViews
          : pt.youtubeViews + pt.instagramViews + pt.tiktokViews
  );
  const maxVal = Math.max(1, ...values);
  const w = 320;
  const h = 76;
  const pts = values
    .map((val, idx) => {
      const x = (idx / Math.max(1, values.length - 1)) * (w - 16) + 8;
      const y = h - 10 - (val / maxVal) * (h - 20);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-20" role="img" aria-label="DEMO views sparkline">
      <polyline fill="none" stroke="#8B7CFF" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" points={pts} />
      {values.map((val, idx) => {
        const x = (idx / Math.max(1, values.length - 1)) * (w - 16) + 8;
        const y = h - 10 - (val / maxVal) * (h - 20);
        return (
          <circle key={series[idx].date} cx={x} cy={y} r="3" fill="#C8F36A">
            <title>{`${series[idx].date}: ${val.toLocaleString()} DEMO views`}</title>
          </circle>
        );
      })}
    </svg>
  );
}

export function OverviewPage() {
  const { activeWorkspace } = useAuth();
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [platformFilter, setPlatformFilter] = useState<'all' | PlatformKey>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!activeWorkspace) return;
    let active = true;
    setLoading(true);
    setError(null);
    apiRequest<OverviewResponse>(`/workspaces/${activeWorkspace.id}/overview`)
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof ApiError ? err.message : 'Unable to load workspace overview.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeWorkspace?.id]);

  const filteredJobs = (data?.upcomingJobs || []).filter((j) =>
    platformFilter === 'all' ? true : j.platform === platformFilter
  );

  const connectedPlatformsCount = (data?.platforms || []).filter(
    (p) => p.connectionStatus === 'CONNECTED'
  ).length;

  return (
    <AppShell breadcrumbs={[{ label: 'Overview' }]}>
      <div className="space-y-8">
        {/* Page Header + Platform Filter */}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="font-display text-2xl lg:text-[28px] font-semibold text-[#F3F5F7]">
              Command Center
            </h1>
            <p className="mt-1 text-sm text-[#A0AAB7]">
              Persisted production status across ideas, research, scripts, uploaded video assets, and destination publishing handoffs.
            </p>
          </div>

          <div
            role="group"
            aria-label="Filter by platform"
            className="inline-flex shrink-0 items-center p-1 rounded-lg bg-[#151A22] border border-[#2A3340] gap-1 self-start max-w-full overflow-x-auto"
          >
            {(['all', 'youtube', 'instagram', 'tiktok'] as const).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setPlatformFilter(key)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                  platformFilter === key
                    ? 'bg-[#1B222D] text-[#F3F5F7]'
                    : 'text-[#A0AAB7] hover:text-[#F3F5F7]'
                }`}
              >
                {key === 'all' ? 'All Channels' : PLATFORM_LABELS[key]}
              </button>
            ))}
          </div>
        </div>

        {/* Operating Mode Summary Strip */}
        <section
          aria-label="Active operating modes"
          className="bg-[#151A22] border border-[#2A3340] rounded-xl px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
        >
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
            <div>
              <span className="text-[#707C8C]">Content Assistance: </span>
              <span className="text-[#F3F5F7] font-medium">
                {data?.workspace.defaults.contentAssistanceMode === 'AI_GATEWAY' ? 'AI Gateway' : 'Manual'}
              </span>
              <span className="text-[#707C8C]"> · {data?.aiProvider.status || 'NOT_CONFIGURED'}</span>
            </div>
            <div>
              <span className="text-[#707C8C]">Media Intake: </span>
              <span className="text-[#F3F5F7] font-medium">Manual Upload</span>
            </div>
            <div>
              <span className="text-[#707C8C]">Official Social Accounts: </span>
              <span className="text-[#F3F5F7] font-medium font-mono">{connectedPlatformsCount}/3 connected</span>
            </div>
          </div>
          <Link
            to="/settings"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#8B7CFF] hover:text-[#A598FF] whitespace-nowrap"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Manage Modes & Team</span>
          </Link>
        </section>

        {error && (
          <div role="alert" className="p-4 rounded-xl bg-[#2A161A] border border-[#F87171]/40 text-sm text-[#FCA5A5] flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {loading || !data ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-28 rounded-xl bg-[#151A22] border border-[#2A3340] animate-pulse" />
            ))}
          </div>
        ) : (
          <>
            {/* Real Persisted Operations Metrics */}
            <section aria-label="Workspace operations summary" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5">
                <p className="text-xs text-[#A0AAB7]">Content Projects</p>
                <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-[#F3F5F7]">
                  {data.summary.totalProjects}
                </p>
                <p className="mt-2 text-xs text-[#707C8C]">
                  {data.summary.activeIdeas} active ideas in Inbox
                </p>
              </div>

              <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5">
                <p className="text-xs text-[#A0AAB7]">Private Media Assets</p>
                <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-[#F3F5F7]">
                  {data.summary.totalAssets}
                </p>
                <p className="mt-2 text-xs text-[#707C8C]">
                  {data.summary.videoAssetsCount} video renders uploaded
                </p>
              </div>

              <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5">
                <p className="text-xs text-[#A0AAB7]">Ready for Upload</p>
                <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-[#C8F36A]">
                  {data.summary.readyForManualUploadCount}
                </p>
                <p className="mt-2 text-xs text-[#707C8C]">
                  {data.summary.totalPublishJobs} destination handoffs tracked
                </p>
              </div>

              <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5">
                <p className="text-xs text-[#A0AAB7]">Confirmed Published</p>
                <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-[#F3F5F7]">
                  {data.summary.manuallyPublishedCount}
                </p>
                <p className="mt-2 text-xs text-[#707C8C]">
                  Manual confirmation or Official API
                </p>
              </div>
            </section>

            {/* Two-Column Operational Split */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <div className="lg:col-span-7 space-y-6">
                <section className="bg-[#151A22] border border-[#2A3340] rounded-xl">
                  <div className="px-5 py-4 border-b border-[#2A3340] flex items-center justify-between gap-3">
                    <div>
                      <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                        Active Content Projects
                      </h2>
                      <p className="text-xs text-[#707C8C]">
                        Ideas, cited research, 8-beat scripts, storyboards, and platform metadata
                      </p>
                    </div>
                    <Link
                      to="/content"
                      className="text-xs font-medium text-[#8B7CFF] hover:text-[#A598FF] whitespace-nowrap"
                    >
                      Open Studio
                    </Link>
                  </div>

                  {data.recentProjects.length === 0 ? (
                    <div className="p-8 text-center space-y-3">
                      <Clapperboard className="w-7 h-7 text-[#707C8C] mx-auto" />
                      <p className="text-sm font-medium text-[#F3F5F7]">No content projects yet</p>
                      <p className="text-xs text-[#A0AAB7] max-w-sm mx-auto">
                        Start in Content Studio by logging an idea in your Idea Inbox or creating a new Knowledge Storytelling project directly.
                      </p>
                      <div className="pt-2 flex items-center justify-center gap-3">
                        <Link
                          to="/content/new"
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF]"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Create First Project</span>
                        </Link>
                        <Link
                          to="/assets"
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-[#1B222D] text-[#F3F5F7] border border-[#2A3340]"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                          <span>Upload Video</span>
                        </Link>
                      </div>
                    </div>
                  ) : (
                    <ul className="divide-y divide-[#2A3340]">
                      {data.recentProjects.map((project) => (
                        <li key={project.id}>
                          <Link
                            to={`/content/${project.id}`}
                            className="px-5 py-4 flex items-center justify-between gap-4 hover:bg-[#1B222D]/60 transition-colors"
                          >
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-[#F3F5F7] truncate">
                                {project.title}
                              </p>
                              <p className="mt-1 text-xs text-[#A0AAB7] truncate">
                                {project.category} · {project.status.replace(/_/g, ' ')} · Target{' '}
                                <span className="font-mono tabular-nums">{project.targetDurationSec}s</span>
                              </p>
                            </div>
                            <ArrowUpRight className="w-4 h-4 text-[#707C8C] shrink-0" />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section className="bg-[#151A22] border border-[#2A3340] rounded-xl">
                  <div className="px-5 py-4 border-b border-[#2A3340] flex items-center justify-between gap-3">
                    <div>
                      <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                        Publishing Handoffs
                      </h2>
                      <p className="text-xs text-[#707C8C]">
                        Manual upload preparation and Official API executions
                      </p>
                    </div>
                    <Link
                      to="/publishing"
                      className="text-xs font-medium text-[#8B7CFF] hover:text-[#A598FF] whitespace-nowrap"
                    >
                      Publishing Center
                    </Link>
                  </div>

                  {filteredJobs.length === 0 ? (
                    <div className="p-8 text-center space-y-2">
                      <Send className="w-6 h-6 text-[#707C8C] mx-auto" />
                      <p className="text-sm font-medium text-[#F3F5F7]">No publishing handoffs yet</p>
                      <p className="text-xs text-[#A0AAB7]">
                        Select a project, attach your uploaded video and destination metadata, and export a ZIP handoff package or execute Official API publish.
                      </p>
                    </div>
                  ) : (
                    <ul className="divide-y divide-[#2A3340]">
                      {filteredJobs.map((job) => (
                        <li key={job.id} className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-[#F3F5F7] truncate">{job.projectTitle}</p>
                            <p className="mt-0.5 text-xs text-[#A0AAB7]">
                              {PLATFORM_LABELS[job.platform]} · {job.status.replace(/_/g, ' ')} ·{' '}
                              {job.deliveryMode === 'OFFICIAL_API' ? 'Official API' : 'Manual Upload'}
                            </p>
                          </div>
                          <div className="text-xs font-mono tabular-nums text-[#A0AAB7] shrink-0">
                            {(job.status === 'MANUALLY_PUBLISHED' || job.status === 'PUBLISHED_API') &&
                            job.userProvidedPublishedAt
                              ? `Confirmed ${job.userProvidedPublishedAt.slice(0, 10)}`
                              : job.plannedDate
                                ? `Planned ${job.plannedDate.slice(0, 10)}`
                                : 'Unscheduled'}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>

              <div className="lg:col-span-5 space-y-6">
                <section className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                      Cross-Platform Performance
                    </h2>
                    <span className="text-xs font-mono text-[#A0AAB7]">
                      {data.analytics ? 'DEMO FIXTURE' : 'LIVE EMPTY'}
                    </span>
                  </div>

                  {data.analytics ? (
                    <div className="space-y-4">
                      <p className="text-xs text-[#FDE68A]">
                        {data.analytics.label} · Window: {data.analytics.window}
                      </p>
                      {data.analytics.timeSeries && (
                        <MiniPerformanceSparkline
                          series={data.analytics.timeSeries}
                          platformFilter={platformFilter}
                        />
                      )}
                      <div className="grid grid-cols-2 gap-3 pt-1">
                        <div className="p-3 rounded-lg bg-[#0D1015] border border-[#2A3340]">
                          <p className="text-[11px] text-[#707C8C]">DEMO Views</p>
                          <p className="mt-1 font-mono tabular-nums text-lg font-semibold text-[#F3F5F7]">
                            {data.analytics.kpis.views.value.toLocaleString()}
                          </p>
                        </div>
                        <div className="p-3 rounded-lg bg-[#0D1015] border border-[#2A3340]">
                          <p className="text-[11px] text-[#707C8C]">DEMO Engagement</p>
                          <p className="mt-1 font-mono tabular-nums text-lg font-semibold text-[#C8F36A]">
                            {data.analytics.kpis.engagementRate.value}
                          </p>
                        </div>
                      </div>
                      <Link
                        to="/analytics"
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#8B7CFF] hover:text-[#A598FF]"
                      >
                        <span>Open Analytics & CSV Import</span>
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </Link>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="flex items-start gap-2.5 text-sm text-[#A0AAB7]">
                        <Lock className="w-4 h-4 text-[#707C8C] mt-0.5 shrink-0" />
                        <p className="leading-relaxed">
                          No live social analytics connected yet. Connect official YouTube, Instagram Professional, or TikTok accounts, or import labeled CSV/JSON exports in Analytics.
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-3">
                        <Link
                          to="/analytics"
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#8B7CFF] hover:text-[#A598FF]"
                        >
                          <span>Import CSV/JSON Analytics</span>
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </Link>
                        <Link
                          to="/connections"
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#A0AAB7] hover:text-[#F3F5F7]"
                        >
                          <span>Connected Accounts</span>
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </Link>
                      </div>
                    </div>
                  )}
                </section>

                <section className="bg-[#151A22] border border-[#2A3340] rounded-xl">
                  <div className="px-5 py-4 border-b border-[#2A3340] flex items-center justify-between">
                    <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                      Workspace Audit Trail
                    </h2>
                    <Link
                      to="/settings"
                      className="text-xs text-[#A0AAB7] hover:text-[#F3F5F7]"
                    >
                      All Logs
                    </Link>
                  </div>
                  {data.recentAudit.length === 0 ? (
                    <p className="p-5 text-xs text-[#707C8C]">No audit events recorded yet.</p>
                  ) : (
                    <ul className="divide-y divide-[#2A3340]">
                      {data.recentAudit.slice(0, 6).map((evt) => (
                        <li key={evt.id} className="px-5 py-3 text-xs">
                          <p className="text-[#F3F5F7]">{evt.summary}</p>
                          <p className="mt-1 text-[#707C8C] font-mono tabular-nums">
                            {evt.action} · {evt.createdAt.replace('T', ' ').slice(0, 16)} UTC
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            </div>
          </>
        )}
      </div>
    </AppShell>
  );
}

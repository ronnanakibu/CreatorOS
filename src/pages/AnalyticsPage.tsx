import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { BarChart3, ExternalLink, Lock, RefreshCw, Upload, X } from 'lucide-react';
import type {
  AnalyticsSnapshot,
  DemoAnalyticsPayload,
  PlatformIntegrationSnapshot,
  PlatformKey,
  PublishJob,
} from '../../shared/domain';
import { AppShell } from '../components/AppShell';
import { useAuth } from '../context/AuthContext';
import { apiRequest, ApiError } from '../lib/api';

type EngagementFormulaId = 'ALL_INTERACTIONS_PER_VIEW' | 'LIKES_COMMENTS_PER_VIEW';

interface NormalizedMetricSummary {
  formulaId: EngagementFormulaId;
  formulaLabel: string;
  totalViews: number | null;
  totalLikes: number | null;
  totalComments: number | null;
  totalShares: number | null;
  totalSaves: number | null;
  engagementRatePct: number | null;
  snapshotCount: number;
  provenances: string[];
  latestObservedAt: string | null;
  caveat: string;
}

interface AnalyticsSummaryResponse {
  isDemo: boolean;
  demoFixture: DemoAnalyticsPayload | null;
  normalizedSummary: NormalizedMetricSummary;
  snapshots: AnalyticsSnapshot[];
  rawBatchCount?: number;
  normalizedFactCount?: number;
  confirmedPublications: Array<PublishJob & { projectTitle: string }>;
  platforms: PlatformIntegrationSnapshot[];
}

const PLATFORM_NAMES: Record<PlatformKey, string> = {
  youtube: 'YouTube Shorts',
  instagram: 'Instagram Reels',
  tiktok: 'TikTok',
};

const SAMPLE_CSV = `platform,date,title,views,likes,comments,shares,saves,avgViewDurationSec
youtube,2026-11-18,Why Planes Avoid Tibet,14200,790,68,94,,37
instagram,2026-11-19,Why Planes Avoid Tibet,9650,620,41,115,240,
tiktok,2026-11-20,Why Planes Avoid Tibet,18400,1410,92,204,,26`;

interface ChartPoint {
  date: string;
  views: number;
  likes: number;
}

function TrendSvgChart({
  points,
  provenanceLabel,
  windowLabel,
}: {
  points: ChartPoint[];
  provenanceLabel: string;
  windowLabel: string;
}) {
  if (points.length === 0) return null;
  const width = 640;
  const height = 210;
  const padL = 48;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const maxViews = Math.max(1, ...points.map((p) => p.views));

  const coords = points.map((p, idx) => {
    const x =
      points.length === 1
        ? padL + innerW / 2
        : padL + (idx / (points.length - 1)) * innerW;
    const y = padT + innerH - (p.views / maxViews) * innerH;
    return { ...p, x, y };
  });

  const linePath = coords
    .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(' ');
  const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padT + innerH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padT + innerH).toFixed(1)} Z`;

  return (
    <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
            Views Trend Over Time
          </h2>
          <p className="text-xs text-[#707C8C]">
            Window: {windowLabel} · Source: <span className="font-mono text-[#A0AAB7]">{provenanceLabel}</span>
          </p>
        </div>
        <span className="text-[11px] font-mono text-[#A0AAB7]">
          Peak: {maxViews.toLocaleString()} views
        </span>
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full min-w-[320px] h-52"
          role="img"
          aria-label={`Views trend chart (${provenanceLabel})`}
        >
          <defs>
            <linearGradient id="creatorOsTrendFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#8B7CFF" stopOpacity="0.32" />
              <stop offset="100%" stopColor="#8B7CFF" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          {[0, 0.5, 1].map((ratio) => {
            const y = padT + innerH - ratio * innerH;
            const tickVal = Math.round(maxViews * ratio);
            return (
              <g key={ratio}>
                <line
                  x1={padL}
                  y1={y}
                  x2={width - padR}
                  y2={y}
                  stroke="#2A3340"
                  strokeDasharray="3 4"
                />
                <text
                  x={padL - 8}
                  y={y + 4}
                  textAnchor="end"
                  fill="#707C8C"
                  fontSize="10"
                  fontFamily="monospace"
                >
                  {tickVal >= 1000 ? `${(tickVal / 1000).toFixed(1)}k` : tickVal}
                </text>
              </g>
            );
          })}
          {coords.length > 1 && <path d={areaPath} fill="url(#creatorOsTrendFill)" />}
          {coords.length > 1 && (
            <path d={linePath} fill="none" stroke="#8B7CFF" strokeWidth="2.5" strokeLinecap="round" />
          )}
          {coords.map((c) => (
            <g key={c.date}>
              <circle cx={c.x} cy={c.y} r="4" fill="#C8F36A" stroke="#0D1015" strokeWidth="1.5">
                <title>{`${c.date}: ${c.views.toLocaleString()} views, ${c.likes.toLocaleString()} likes`}</title>
              </circle>
              <text
                x={c.x}
                y={height - 10}
                textAnchor="middle"
                fill="#707C8C"
                fontSize="10"
                fontFamily="monospace"
              >
                {c.date.slice(5)}
              </text>
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
}

export function AnalyticsPage() {
  const { activeWorkspace } = useAuth();
  const { platform: platformParam } = useParams<{ platform?: PlatformKey }>();
  const [data, setData] = useState<AnalyticsSummaryResponse | null>(null);
  const [formula, setFormula] = useState<EngagementFormulaId>('ALL_INTERACTIONS_PER_VIEW');
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Manual CSV/JSON import modal state
  const [importOpen, setImportOpen] = useState(false);
  const [importFormat, setImportFormat] = useState<'csv' | 'json'>('csv');
  const [importSourceLabel, setImportSourceLabel] = useState('Creator Studio Export');
  const [importContent, setImportContent] = useState(SAMPLE_CSV);
  const [importing, setImporting] = useState(false);

  const activePlatform =
    platformParam && ['youtube', 'instagram', 'tiktok'].includes(platformParam)
      ? (platformParam as PlatformKey)
      : null;

  const loadAnalytics = useCallback(async () => {
    if (!activeWorkspace) return;
    setLoading(true);
    setError(null);
    try {
      const platformQuery = activePlatform || 'all';
      const res = await apiRequest<AnalyticsSummaryResponse>(
        `/workspaces/${activeWorkspace.id}/analytics/summary?formula=${formula}&platform=${platformQuery}`
      );
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load analytics.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace?.id, formula, activePlatform]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  async function handleSync() {
    if (!activeWorkspace) return;
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ queued: boolean; deduplicated: boolean }>(
        `/workspaces/${activeWorkspace.id}/analytics/sync`,
        { method: 'POST' }
      );
      setNotice(
        res.deduplicated
          ? 'An analytics sync job for this hour is already queued.'
          : 'Official analytics sync queued in durable background jobs.'
      );
      await loadAnalytics();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Analytics sync unavailable.');
    } finally {
      setSyncing(false);
    }
  }

  async function handleImportSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!activeWorkspace) return;
    setImporting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        importedCount: number;
        deduplicatedCount?: number;
        rowErrors?: Array<{ rowNumber: number; reason: string }>;
      }>(`/workspaces/${activeWorkspace.id}/analytics/import`, {
        method: 'POST',
        body: {
          format: importFormat,
          sourceLabel: importSourceLabel.trim() || 'Manual CSV/JSON Import',
          content: importContent,
        },
      });
      setImportOpen(false);
      const dedupePart = res.deduplicatedCount ? ` (${res.deduplicatedCount} duplicate row(s) skipped)` : '';
      const errPart = res.rowErrors?.length ? ` · ${res.rowErrors.length} invalid row(s) skipped` : '';
      setNotice(
        `Imported ${res.importedCount} snapshot(s) with explicit MANUAL_IMPORT provenance${dedupePart}${errPart}.`
      );
      await loadAnalytics();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to import analytics rows.');
    } finally {
      setImporting(false);
    }
  }

  // Build chart series from real/imported snapshots OR isolated demo fixture
  const snapshotChartPoints: ChartPoint[] = (() => {
    if (!data) return [];
    if (data.snapshots.length > 0) {
      const byDate = new Map<string, { views: number; likes: number }>();
      for (const s of data.snapshots) {
        const key = s.periodEnd.slice(0, 10);
        const prev = byDate.get(key) || { views: 0, likes: 0 };
        prev.views += s.metrics.views ?? 0;
        prev.likes += s.metrics.likes ?? 0;
        byDate.set(key, prev);
      }
      return Array.from(byDate.entries())
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([date, vals]) => ({ date, views: vals.views, likes: vals.likes }));
    }
    if (data.demoFixture?.timeSeries) {
      return data.demoFixture.timeSeries.map((pt) => ({
        date: pt.date,
        views:
          activePlatform === 'youtube'
            ? pt.youtubeViews
            : activePlatform === 'instagram'
              ? pt.instagramViews
              : activePlatform === 'tiktok'
                ? pt.tiktokViews
                : pt.youtubeViews + pt.instagramViews + pt.tiktokViews,
        likes: 0,
      }));
    }
    return [];
  })();

  const hasSnapshots = (data?.snapshots.length || 0) > 0;

  return (
    <AppShell
      breadcrumbs={
        activePlatform
          ? [{ label: 'Analytics', to: '/analytics' }, { label: PLATFORM_NAMES[activePlatform] }]
          : [{ label: 'Analytics' }]
      }
    >
      <div className="space-y-6">
        <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl lg:text-[28px] font-semibold text-[#F3F5F7]">
              Analytics & Measurement
            </h1>
            <p className="mt-1 text-sm text-[#A0AAB7]">
              Dual raw + normalized metrics with explicit source provenance, engagement formulas, and unavailable-metric disclosure.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Engagement rate formula"
              value={formula}
              onChange={(e) => setFormula(e.target.value as EngagementFormulaId)}
              className="px-3 py-1.5 rounded-lg bg-[#151A22] border border-[#2A3340] text-xs text-[#F3F5F7]"
            >
              <option value="ALL_INTERACTIONS_PER_VIEW">
                Formula: (Likes+Comments+Shares+Saves) / Views
              </option>
              <option value="LIKES_COMMENTS_PER_VIEW">
                Formula: (Likes+Comments) / Views
              </option>
            </select>

            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] hover:bg-[#9D90FF]"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Import CSV/JSON</span>
            </button>

            <button
              type="button"
              onClick={handleSync}
              disabled={syncing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#151A22] border border-[#2A3340] text-[#F3F5F7] hover:border-[#8B7CFF] disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              <span>Sync Official API</span>
            </button>
          </div>
        </div>

        {/* Platform Filter Tabs */}
        <div className="inline-flex items-center p-1 rounded-lg bg-[#151A22] border border-[#2A3340] gap-1 max-w-full overflow-x-auto">
          <Link
            to="/analytics"
            className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
              !activePlatform ? 'bg-[#1B222D] text-[#F3F5F7]' : 'text-[#A0AAB7] hover:text-[#F3F5F7]'
            }`}
          >
            All Platforms
          </Link>
          {(['youtube', 'instagram', 'tiktok'] as PlatformKey[]).map((key) => (
            <Link
              key={key}
              to={`/analytics/${key}`}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
                activePlatform === key ? 'bg-[#1B222D] text-[#F3F5F7]' : 'text-[#A0AAB7] hover:text-[#F3F5F7]'
              }`}
            >
              {PLATFORM_NAMES[key]}
            </Link>
          ))}
        </div>

        {notice && (
          <div className="p-3.5 rounded-lg bg-[#14261D] border border-[#22C55E]/40 text-xs text-[#86EFAC]">
            {notice}
          </div>
        )}
        {error && (
          <div role="alert" className="p-3.5 rounded-lg bg-[#2A161A] border border-[#F87171]/40 text-xs text-[#FCA5A5]">
            {error}
          </div>
        )}

        {loading || !data ? (
          <div className="h-56 rounded-xl bg-[#151A22] border border-[#2A3340] animate-pulse" />
        ) : hasSnapshots ? (
          /* REAL IMPORTED OR LIVE-SYNCED SNAPSHOTS VIEW */
          <div className="space-y-6">
            <div className="p-4 rounded-xl bg-[#151A22] border border-[#2A3340] text-xs text-[#A0AAB7] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <strong className="text-[#F3F5F7]">Provenance:</strong>{' '}
                <span className="font-mono text-[#C8F36A]">
                  {data.normalizedSummary.provenances.join(', ')}
                </span>{' '}
                · Formula: <span className="font-mono">{data.normalizedSummary.formulaLabel}</span>
              </div>
              <span className="text-[#707C8C]">
                {data.normalizedSummary.snapshotCount} snapshot(s)
                {typeof data.rawBatchCount === 'number'
                  ? ` · ${data.rawBatchCount} raw batch(es) · ${data.normalizedFactCount ?? 0} normalized fact(s)`
                  : ''}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5">
                <p className="text-xs text-[#A0AAB7]">Total Views</p>
                <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-[#F3F5F7]">
                  {data.normalizedSummary.totalViews !== null
                    ? data.normalizedSummary.totalViews.toLocaleString()
                    : 'Unavailable'}
                </p>
                <p className="mt-2 text-[11px] text-[#707C8C]">Raw sum across filtered snapshots</p>
              </div>
              <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5">
                <p className="text-xs text-[#A0AAB7]">Normalized Engagement Rate</p>
                <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-[#C8F36A]">
                  {data.normalizedSummary.engagementRatePct !== null
                    ? `${data.normalizedSummary.engagementRatePct}%`
                    : 'Unavailable'}
                </p>
                <p className="mt-2 text-[11px] text-[#707C8C]">{data.normalizedSummary.formulaLabel}</p>
              </div>
              <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5">
                <p className="text-xs text-[#A0AAB7]">Likes + Comments</p>
                <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-[#F3F5F7]">
                  {data.normalizedSummary.totalLikes !== null || data.normalizedSummary.totalComments !== null
                    ? ((data.normalizedSummary.totalLikes ?? 0) + (data.normalizedSummary.totalComments ?? 0)).toLocaleString()
                    : 'Unavailable'}
                </p>
                <p className="mt-2 text-[11px] text-[#707C8C]">
                  Likes: {data.normalizedSummary.totalLikes ?? 'N/A'} · Comments: {data.normalizedSummary.totalComments ?? 'N/A'}
                </p>
              </div>
              <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5">
                <p className="text-xs text-[#A0AAB7]">Shares & Saves</p>
                <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-[#F3F5F7]">
                  {data.normalizedSummary.totalShares !== null || data.normalizedSummary.totalSaves !== null
                    ? ((data.normalizedSummary.totalShares ?? 0) + (data.normalizedSummary.totalSaves ?? 0)).toLocaleString()
                    : 'Unavailable'}
                </p>
                <p className="mt-2 text-[11px] text-[#707C8C]">
                  Missing platform fields stay null (never zeroed)
                </p>
              </div>
            </div>

            <TrendSvgChart
              points={snapshotChartPoints}
              provenanceLabel={data.normalizedSummary.provenances.join(', ')}
              windowLabel={`${snapshotChartPoints[0]?.date || ''} to ${snapshotChartPoints[snapshotChartPoints.length - 1]?.date || ''}`}
            />

            <p className="text-xs text-[#707C8C]">{data.normalizedSummary.caveat}</p>

            {/* Raw Snapshot Ledger */}
            <section className="bg-[#151A22] border border-[#2A3340] rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-[#2A3340]">
                <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                  Raw Provider & Imported Metric Snapshots
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#2A3340] text-xs text-[#707C8C]">
                      <th className="py-3 px-4 font-medium">Post / Period</th>
                      <th className="py-3 px-4 font-medium">Platform & Provenance</th>
                      <th className="py-3 px-4 font-medium text-right">Views</th>
                      <th className="py-3 px-4 font-medium text-right">Likes</th>
                      <th className="py-3 px-4 font-medium text-right">Comments</th>
                      <th className="py-3 px-4 font-medium text-right">Shares</th>
                      <th className="py-3 px-4 font-medium text-right">Avg View Sec</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#2A3340] text-xs">
                    {data.snapshots.map((snap) => (
                      <tr key={snap.id}>
                        <td className="py-3 px-4">
                          <p className="font-medium text-[#F3F5F7]">{snap.postTitle}</p>
                          <p className="text-[#707C8C] font-mono">{snap.periodEnd}</p>
                        </td>
                        <td className="py-3 px-4">
                          <p className="text-[#F3F5F7]">{PLATFORM_NAMES[snap.platform]}</p>
                          <p className="font-mono text-[11px] text-[#C8F36A]">{snap.provenance}</p>
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">
                          {snap.metrics.views !== null ? snap.metrics.views.toLocaleString() : 'Unavailable'}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">
                          {snap.metrics.likes !== null ? snap.metrics.likes.toLocaleString() : 'Unavailable'}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">
                          {snap.metrics.comments !== null ? snap.metrics.comments.toLocaleString() : 'Unavailable'}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">
                          {snap.metrics.shares !== null ? snap.metrics.shares.toLocaleString() : 'Unavailable'}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-[#A0AAB7]">
                          {snap.metrics.avgViewDurationSec !== null
                            ? `${snap.metrics.avgViewDurationSec}s`
                            : 'Unavailable'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        ) : data.demoFixture ? (
          /* ISOLATED DEMO ANALYTICS VIEW */
          <div className="space-y-6">
            <div className="p-4 rounded-xl bg-[#261E11] border border-[#F59E0B]/40 text-xs text-[#FDE68A]">
              <strong>DEMO MODE:</strong> {data.demoFixture.label} · Freshness: {data.demoFixture.freshness} · Window: {data.demoFixture.window}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5">
                <p className="text-xs text-[#FDE68A]">DEMO Views</p>
                <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-[#F3F5F7]">
                  {data.demoFixture.kpis.views.value.toLocaleString()}
                </p>
                <p className="mt-2 text-xs text-[#707C8C]">{data.demoFixture.kpis.views.definition}</p>
              </div>
              <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5">
                <p className="text-xs text-[#FDE68A]">DEMO Followers</p>
                <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-[#F3F5F7]">
                  {data.demoFixture.kpis.followers.value.toLocaleString()}
                </p>
                <p className="mt-2 text-xs text-[#707C8C]">{data.demoFixture.kpis.followers.definition}</p>
              </div>
              <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5">
                <p className="text-xs text-[#FDE68A]">DEMO Engagement Rate</p>
                <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-[#C8F36A]">
                  {data.demoFixture.kpis.engagementRate.value}
                </p>
                <p className="mt-2 text-xs text-[#707C8C]">{data.demoFixture.kpis.engagementRate.formula}</p>
              </div>
              <div className="bg-[#151A22] border border-[#2A3340] rounded-xl p-5">
                <p className="text-xs text-[#FDE68A]">DEMO Published Posts</p>
                <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-[#F3F5F7]">
                  {data.demoFixture.kpis.publishedCount.value}
                </p>
                <p className="mt-2 text-xs text-[#707C8C]">{data.demoFixture.kpis.publishedCount.definition}</p>
              </div>
            </div>

            <TrendSvgChart
              points={snapshotChartPoints}
              provenanceLabel="DEMO_FIXTURE (Isolated)"
              windowLabel={data.demoFixture.window}
            />

            <section className="bg-[#151A22] border border-[#2A3340] rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-[#2A3340]">
                <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
                  Per-Platform Breakdown (DEMO Fixture)
                </h2>
                <p className="text-xs text-[#707C8C]">
                  Unavailable metrics remain explicitly marked Unavailable rather than zero.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#2A3340] text-xs text-[#707C8C]">
                      <th className="py-3 px-5 font-medium">Platform</th>
                      <th className="py-3 px-4 font-medium text-right">DEMO Views</th>
                      <th className="py-3 px-4 font-medium text-right">Likes</th>
                      <th className="py-3 px-4 font-medium text-right">Comments</th>
                      <th className="py-3 px-4 font-medium text-right">Shares</th>
                      <th className="py-3 px-5 font-medium text-right">Avg View Duration</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#2A3340] text-sm">
                    {data.demoFixture.platformBreakdown
                      .filter((row) => (!activePlatform ? true : row.platform === activePlatform))
                      .map((row) => (
                        <tr key={row.platform}>
                          <td className="py-3.5 px-5">
                            <p className="font-medium text-[#F3F5F7]">{PLATFORM_NAMES[row.platform]}</p>
                            <p className="text-xs text-[#707C8C]">{row.note}</p>
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono tabular-nums">{row.views.toLocaleString()}</td>
                          <td className="py-3.5 px-4 text-right font-mono tabular-nums">{row.likes.toLocaleString()}</td>
                          <td className="py-3.5 px-4 text-right font-mono tabular-nums">{row.comments.toLocaleString()}</td>
                          <td className="py-3.5 px-4 text-right font-mono tabular-nums">{row.shares.toLocaleString()}</td>
                          <td className="py-3.5 px-5 text-right font-mono tabular-nums text-[#A0AAB7]">
                            {row.avgViewDurationSec !== null ? `${row.avgViewDurationSec}s` : 'Unavailable'}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        ) : (
          /* HONEST LIVE WORKSPACE EMPTY STATE */
          <section className="bg-[#151A22] border border-[#2A3340] rounded-xl p-8 space-y-5">
            <div className="flex items-start gap-3">
              <Lock className="w-5 h-5 text-[#8B7CFF] mt-0.5 shrink-0" />
              <div className="space-y-1.5">
                <h2 className="font-display text-lg font-semibold text-[#F3F5F7]">
                  No Live Social Analytics Yet — Connect Official APIs or Import CSV/JSON
                </h2>
                <p className="text-sm text-[#A0AAB7] max-w-2xl leading-relaxed">
                  Creator OS never fabricates live views, followers, or engagement metrics. Connect official YouTube, Instagram Professional, or TikTok accounts in Connected Accounts, or upload a labeled CSV/JSON export from your native studio.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
              {data.platforms
                .filter((p) => (!activePlatform ? true : p.platform === activePlatform))
                .map((p) => (
                  <div key={p.platform} className="p-4 rounded-lg bg-[#0D1015] border border-[#2A3340] space-y-1.5">
                    <p className="text-sm font-medium text-[#F3F5F7]">{p.displayName}</p>
                    <p className="text-xs font-mono text-[#F59E0B]">{p.connectionStatus}</p>
                    <p className="text-xs text-[#707C8C]">{p.prerequisites[0]}</p>
                  </div>
                ))}
            </div>

            <div className="pt-2 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => setImportOpen(true)}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015]"
              >
                Import Labeled CSV/JSON Analytics
              </button>
              <Link
                to="/connections"
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#1B222D] border border-[#2A3340] text-[#F3F5F7] hover:border-[#8B7CFF]"
              >
                Open Connected Accounts
              </Link>
            </div>
          </section>
        )}

        {/* Confirmed Publications Log */}
        <section className="bg-[#151A22] border border-[#2A3340] rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[#2A3340]">
            <h2 className="font-display text-base font-semibold text-[#F3F5F7]">
              Confirmed Publications ({data?.confirmedPublications.length || 0})
            </h2>
            <p className="text-xs text-[#707C8C]">
              Manual user-confirmed links and Official API confirmed media IDs recorded in Publishing Center.
            </p>
          </div>
          {!data || data.confirmedPublications.length === 0 ? (
            <div className="p-6 text-xs text-[#707C8C] flex items-center gap-2">
              <BarChart3 className="w-4 h-4 shrink-0" />
              <span>No confirmed publications recorded yet.</span>
            </div>
          ) : (
            <ul className="divide-y divide-[#2A3340]">
              {data.confirmedPublications
                .filter((p) => (!activePlatform ? true : p.platform === activePlatform))
                .map((pub) => (
                  <li key={pub.id} className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div>
                      <p className="text-sm font-medium text-[#F3F5F7]">{pub.projectTitle}</p>
                      <p className="text-[#A0AAB7] mt-0.5">
                        {PLATFORM_NAMES[pub.platform]} · Method: {pub.publicationMethod} · Provenance: {pub.confirmationProvenance}
                      </p>
                    </div>
                    <div className="flex items-center gap-3 font-mono text-[#A0AAB7]">
                      <span>{pub.userProvidedPublishedAt}</span>
                      {pub.userProvidedPublicUrl && (
                        <a
                          href={pub.userProvidedPublicUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[#8B7CFF] hover:underline"
                        >
                          <span>Link</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </li>
                ))}
            </ul>
          )}
        </section>

        {/* Manual CSV/JSON Import Modal */}
        {importOpen && (
          <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
            <form
              onSubmit={handleImportSubmit}
              className="w-full max-w-xl bg-[#151A22] border border-[#2A3340] rounded-xl p-6 space-y-4 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-display text-lg font-semibold text-[#F3F5F7]">
                    Import Manual Analytics Export
                  </h2>
                  <p className="text-xs text-[#A0AAB7]">
                    Imported records are strictly tagged <span className="font-mono text-[#C8F36A]">MANUAL_IMPORT</span> and never labeled as live API data.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setImportOpen(false)}
                  className="p-1.5 text-[#A0AAB7] hover:text-[#F3F5F7]"
                  aria-label="Close import modal"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1 text-xs">
                  <span className="text-[#A0AAB7]">Format</span>
                  <select
                    value={importFormat}
                    onChange={(e) => setImportFormat(e.target.value as 'csv' | 'json')}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                  >
                    <option value="csv">CSV (platform,date,title,views,likes,...)</option>
                    <option value="json">JSON Array</option>
                  </select>
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="text-[#A0AAB7]">Source Label</span>
                  <input
                    value={importSourceLabel}
                    onChange={(e) => setImportSourceLabel(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-sm text-[#F3F5F7]"
                    placeholder="e.g. YouTube Studio Nov Export"
                  />
                </label>
              </div>

              <label className="block space-y-1 text-xs">
                <span className="text-[#A0AAB7]">Paste CSV or JSON rows</span>
                <textarea
                  rows={7}
                  value={importContent}
                  onChange={(e) => setImportContent(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0D1015] border border-[#2A3340] text-xs font-mono text-[#F3F5F7]"
                />
              </label>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setImportOpen(false)}
                  className="px-3.5 py-2 rounded-lg text-xs font-medium bg-[#1B222D] text-[#A0AAB7]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={importing}
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#8B7CFF] text-[#0D1015] disabled:opacity-50"
                >
                  {importing ? 'Importing…' : 'Import Labeled Snapshots'}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    </AppShell>
  );
}

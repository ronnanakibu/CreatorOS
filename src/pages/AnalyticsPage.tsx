import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { BarChart3, ExternalLink, RefreshCw, Upload, X } from 'lucide-react';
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
type RetentionActKey = 'HOOK' | 'KONFLIK' | 'REVEAL' | 'PAYOFF';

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

interface RetentionPoint {
  sec: number;
  retentionPct: number;
}

interface RetentionActSegment {
  key: RetentionActKey;
  label: string;
  startSec: number;
  endSec: number;
  startPct: number;
  endPct: number;
  dropPct: number;
  note: string;
}

interface RetentionMappingResult {
  projectId: string | null;
  videoTitle: string;
  platform: 'youtube';
  durationSec: number;
  provenance: 'MANUAL_IMPORT' | 'DEMO_STATIC' | 'UNAVAILABLE';
  observedAt: string | null;
  points: RetentionPoint[];
  segments: RetentionActSegment[];
  worstSegment: RetentionActSegment | null;
}

interface RetentionEndpointResponse {
  retention: RetentionMappingResult;
  perPlatform: Array<{
    platform: PlatformKey;
    views: number | null;
    likes: number | null;
    comments: number | null;
    shares: number | null;
    latestObservedAt: string | null;
    snapshotCount: number;
  }>;
  projects: Array<{ id: string; title: string; targetDurationSec: number }>;
  importedCurvesCount: number;
}

const PLATFORM_NAMES: Record<PlatformKey, string> = {
  youtube: 'YouTube Shorts',
  instagram: 'Instagram Reels',
  tiktok: 'TikTok',
};

const SAMPLE_CSV = `platform,date,title,views,likes,comments,shares,saves,avgViewDurationSec
youtube,2026-11-18,Kenapa Pesawat Menghindari Tibet,14200,790,68,94,,37
instagram,2026-11-19,Kenapa Pesawat Menghindari Tibet,9650,620,41,115,240,
tiktok,2026-11-20,Kenapa Pesawat Menghindari Tibet,18400,1410,92,204,,26`;

const SAMPLE_RETENTION_CSV = `time,retentionPct
0,100
5,88
10,79
15,74
20,63
25,51
30,45
35,42
40,39
45,35`;

interface ChartPoint {
  date: string;
  views: number;
  likes: number;
}

function formatShortDate(iso: string | null): string {
  if (!iso) return 'Belum ada data';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso.slice(0, 10);
  return parsed.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function formatMetric(val: number | null): string {
  if (val === null || val === undefined) return 'Belum tersedia';
  return val.toLocaleString('id-ID');
}

function RetentionCurveSvg({
  points,
  durationSec,
  activeSegment,
}: {
  points: RetentionPoint[];
  durationSec: number;
  activeSegment: RetentionActSegment | null;
}) {
  if (points.length === 0) return null;

  const width = 680;
  const height = 220;
  const padL = 42;
  const padR = 16;
  const padT = 18;
  const padB = 30;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const maxSec = Math.max(durationSec, points[points.length - 1]?.sec || 1, 1);

  const toX = (sec: number) => padL + (Math.min(Math.max(sec, 0), maxSec) / maxSec) * innerW;
  const toY = (pct: number) => padT + innerH - (Math.min(Math.max(pct, 0), 100) / 100) * innerH;

  const coords = points.map((pt) => ({
    ...pt,
    x: toX(pt.sec),
    y: toY(pt.retentionPct),
  }));

  const linePath = coords
    .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(' ');
  const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padT + innerH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padT + innerH).toFixed(1)} Z`;

  const highlightX = activeSegment ? toX(activeSegment.startSec) : 0;
  const highlightW = activeSegment
    ? Math.max(8, toX(activeSegment.endSec) - toX(activeSegment.startSec))
    : 0;

  return (
    <div className="w-full overflow-x-auto">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full min-w-[340px] h-52"
        role="img"
        aria-label="Grafik retensi penonton per adegan"
      >
        <defs>
          <linearGradient id="retentionAmberFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#F2B729" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#F2B729" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {[0, 50, 100].map((pct) => {
          const y = toY(pct);
          return (
            <g key={pct}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke="#263344"
                strokeDasharray="3 4"
              />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                fill="#94A3B8"
                fontSize="10"
                fontFamily="monospace"
              >
                {pct}%
              </text>
            </g>
          );
        })}

        {activeSegment && (
          <rect
            x={highlightX}
            y={padT}
            width={highlightW}
            height={innerH}
            fill="#F2B729"
            fillOpacity="0.14"
            stroke="#F2B729"
            strokeOpacity="0.35"
            strokeDasharray="4 3"
            rx="4"
          />
        )}

        {coords.length > 1 && <path d={areaPath} fill="url(#retentionAmberFill)" />}
        {coords.length > 1 && (
          <path
            d={linePath}
            fill="none"
            stroke="#F2B729"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}

        {coords.map((pt, idx) => (
          <circle
            key={`${pt.sec}-${idx}`}
            cx={pt.x}
            cy={pt.y}
            r={idx === 0 || idx === coords.length - 1 ? 4 : 2.5}
            fill="#F2B729"
            stroke="#111A24"
            strokeWidth="1.5"
          >
            <title>{`${pt.sec} dtk: ${pt.retentionPct}% bertahan`}</title>
          </circle>
        ))}

        {[0, Math.round(maxSec * 0.25), Math.round(maxSec * 0.5), Math.round(maxSec * 0.75), maxSec].map(
          (secTick, i) => (
            <text
              key={`${secTick}-${i}`}
              x={toX(secTick)}
              y={height - 8}
              textAnchor={i === 0 ? 'start' : i === 4 ? 'end' : 'middle'}
              fill="#94A3B8"
              fontSize="10"
              fontFamily="monospace"
            >
              {secTick}s
            </text>
          )
        )}
      </svg>
    </div>
  );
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
  const height = 200;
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
    <div className="bg-white border border-[#CBD5E1] rounded-xl p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-sm font-semibold text-[#111A24]">
            Tren Views Harian
          </h3>
          <p className="text-xs text-[#64748B]">
            Rentang: {windowLabel} · Sumber: <span className="font-mono text-[#334155]">{provenanceLabel}</span>
          </p>
        </div>
        <span className="text-xs font-mono tabular-nums text-[#334155]">
          Puncak: {maxViews.toLocaleString('id-ID')} views
        </span>
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full min-w-[320px] h-48"
          role="img"
          aria-label={`Grafik tren views (${provenanceLabel})`}
        >
          <defs>
            <linearGradient id="creatorOsTrendLightFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#2454D8" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#2454D8" stopOpacity="0.02" />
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
                  stroke="#E2E8F0"
                  strokeDasharray="3 4"
                />
                <text
                  x={padL - 8}
                  y={y + 4}
                  textAnchor="end"
                  fill="#64748B"
                  fontSize="10"
                  fontFamily="monospace"
                >
                  {tickVal >= 1000 ? `${(tickVal / 1000).toFixed(1)}k` : tickVal}
                </text>
              </g>
            );
          })}
          {coords.length > 1 && <path d={areaPath} fill="url(#creatorOsTrendLightFill)" />}
          {coords.length > 1 && (
            <path d={linePath} fill="none" stroke="#2454D8" strokeWidth="2.5" strokeLinecap="round" />
          )}
          {coords.map((c) => (
            <g key={c.date}>
              <circle cx={c.x} cy={c.y} r="4" fill="#F2B729" stroke="#111A24" strokeWidth="1.5">
                <title>{`${c.date}: ${c.views.toLocaleString('id-ID')} views, ${c.likes.toLocaleString('id-ID')} likes`}</title>
              </circle>
              <text
                x={c.x}
                y={height - 10}
                textAnchor="middle"
                fill="#64748B"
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
  const [retentionData, setRetentionData] = useState<RetentionEndpointResponse | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [selectedAct, setSelectedAct] = useState<RetentionActKey>('KONFLIK');
  const [formula, setFormula] = useState<EngagementFormulaId>('ALL_INTERACTIONS_PER_VIEW');
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Manual CSV/JSON snapshot metrics import modal
  const [importOpen, setImportOpen] = useState(false);
  const [importFormat, setImportFormat] = useState<'csv' | 'json'>('csv');
  const [importSourceLabel, setImportSourceLabel] = useState('Creator Studio Export');
  const [importContent, setImportContent] = useState(SAMPLE_CSV);
  const [importing, setImporting] = useState(false);

  // Manual retention curve import modal
  const [retentionModalOpen, setRetentionModalOpen] = useState(false);
  const [retentionFormat, setRetentionFormat] = useState<'csv' | 'json'>('csv');
  const [retentionVideoTitle, setRetentionVideoTitle] = useState('');
  const [retentionContent, setRetentionContent] = useState(SAMPLE_RETENTION_CSV);
  const [importingRetention, setImportingRetention] = useState(false);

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
      const retentionQuery = selectedProjectId
        ? `?projectId=${encodeURIComponent(selectedProjectId)}`
        : '';
      const [summaryRes, retentionRes] = await Promise.all([
        apiRequest<AnalyticsSummaryResponse>(
          `/workspaces/${activeWorkspace.id}/analytics/summary?formula=${formula}&platform=${platformQuery}`
        ),
        apiRequest<RetentionEndpointResponse>(
          `/workspaces/${activeWorkspace.id}/analytics/retention${retentionQuery}`
        ),
      ]);
      setData(summaryRes);
      setRetentionData(retentionRes);
      if (retentionRes.retention.worstSegment) {
        setSelectedAct(retentionRes.retention.worstSegment.key);
      } else if (retentionRes.retention.segments.length > 0) {
        setSelectedAct(retentionRes.retention.segments[0].key);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal memuat analytics.');
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace?.id, formula, activePlatform, selectedProjectId]);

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
          ? 'Sinkronisasi analytics untuk jam ini sudah ada di antrean.'
          : 'Sinkronisasi API resmi dimasukkan ke antrean latar belakang.'
      );
      await loadAnalytics();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Sinkronisasi API belum tersedia.');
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
      const dedupePart = res.deduplicatedCount ? ` (${res.deduplicatedCount} baris duplikat dilewati)` : '';
      const errPart = res.rowErrors?.length ? ` · ${res.rowErrors.length} baris invalid dilewati` : '';
      setNotice(
        `Berhasil mengimpor ${res.importedCount} snapshot metrik dengan label MANUAL_IMPORT${dedupePart}${errPart}.`
      );
      await loadAnalytics();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal mengimpor metrik CSV/JSON.');
    } finally {
      setImporting(false);
    }
  }

  async function handleRetentionImportSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!activeWorkspace) return;
    setImportingRetention(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/workspaces/${activeWorkspace.id}/analytics/retention/import`, {
        method: 'POST',
        body: {
          format: retentionFormat,
          projectId: selectedProjectId || null,
          videoTitle: retentionVideoTitle.trim() || undefined,
          content: retentionContent,
        },
      });
      setRetentionModalOpen(false);
      setNotice('Kurva retensi YouTube berhasil diimpor dan dipetakan ke 4 adegan.');
      await loadAnalytics();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal mengimpor kurva retensi.');
    } finally {
      setImportingRetention(false);
    }
  }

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

  const retention = retentionData?.retention ?? null;
  const activeSegment =
    retention?.segments.find((s) => s.key === selectedAct) || retention?.segments[0] || null;
  const hasSnapshots = (data?.snapshots.length || 0) > 0;
  const isDemoSurface = Boolean(data?.isDemo || retention?.provenance === 'DEMO_STATIC');

  const platformRows = (['youtube', 'instagram', 'tiktok'] as PlatformKey[]).map((key) => {
    const liveRow = retentionData?.perPlatform.find((r) => r.platform === key);
    const demoRow = data?.demoFixture?.platformBreakdown.find((r) => r.platform === key);
    if (liveRow && liveRow.snapshotCount > 0) {
      return {
        platform: key,
        followers: null as number | null,
        views: liveRow.views,
        likes: liveRow.likes,
        comments: liveRow.comments,
        lastObserved: formatShortDate(liveRow.latestObservedAt),
        sourceTag: 'Impor / Sinkronisasi',
      };
    }
    if (data?.isDemo && demoRow) {
      return {
        platform: key,
        followers: null as number | null,
        views: demoRow.views,
        likes: demoRow.likes,
        comments: demoRow.comments,
        lastObserved: data.demoFixture?.freshness || 'Contoh statis',
        sourceTag: 'Contoh DEMO',
      };
    }
    return {
      platform: key,
      followers: null as number | null,
      views: null as number | null,
      likes: null as number | null,
      comments: null as number | null,
      lastObserved: 'Belum ada data',
      sourceTag: 'Menunggu data',
    };
  });

  return (
    <AppShell
      breadcrumbs={
        activePlatform
          ? [{ label: 'Analytics', to: '/analytics' }, { label: PLATFORM_NAMES[activePlatform] }]
          : [{ label: 'Analytics' }]
      }
    >
      <div className="space-y-6">
        {/* Page Header (Screen 5) */}
        <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="font-display text-2xl lg:text-[28px] font-bold tracking-tight text-[#111A24]">
                Di mana penonton pergi?
              </h1>
              {retention?.provenance === 'MANUAL_IMPORT' ? (
                <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-[#DBEAFE] text-[#1E40AF]">
                  Data impor YouTube · MANUAL_IMPORT
                </span>
              ) : isDemoSurface ? (
                <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-[#FEF3C7] text-[#B45309] border border-[#F59E0B]/40">
                  Semua angka di layar ini contoh
                </span>
              ) : (
                <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-white border border-[#CBD5E1] text-[#475569]">
                  Belum ada kurva retensi
                </span>
              )}
            </div>
            <p className="text-sm text-[#475569]">
              Peta drop-off penonton per adegan naskah serta metrik tiap platform tanpa mencampur definisi views.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {retentionData && retentionData.projects.length > 0 && (
              <select
                aria-label="Pilih konten untuk Retention Mapper"
                value={selectedProjectId || retention?.projectId || ''}
                onChange={(e) => setSelectedProjectId(e.target.value)}
                className="px-3 py-2 rounded-lg bg-white border border-[#CBD5E1] text-xs font-medium text-[#111A24]"
              >
                <option value="">Konten terbaru</option>
                {retentionData.projects.map((proj) => (
                  <option key={proj.id} value={proj.id}>
                    {proj.title} ({proj.targetDurationSec}s)
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => setRetentionModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#2454D8] text-white hover:bg-[#1D46B8]"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Impor Retensi</span>
            </button>

            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-white border border-[#CBD5E1] text-[#111A24] hover:border-[#2454D8]"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Impor Metrik</span>
            </button>

            <button
              type="button"
              onClick={handleSync}
              disabled={syncing}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-white border border-[#CBD5E1] text-[#111A24] hover:border-[#2454D8] disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              <span>Sinkronkan API</span>
            </button>
          </div>
        </div>

        {notice && (
          <div className="p-3.5 rounded-xl bg-[#ECFDF5] border border-[#10B981]/40 text-xs font-medium text-[#065F46]">
            {notice}
          </div>
        )}
        {error && (
          <div role="alert" className="p-3.5 rounded-xl bg-[#FEF2F2] border border-[#EF4444]/40 text-xs font-medium text-[#991B1B]">
            {error}
          </div>
        )}

        {loading || !data ? (
          <div className="h-72 rounded-xl bg-white/70 border border-[#CBD5E1] animate-pulse" />
        ) : (
          <>
            {/* Dark Navy Retention Mapper Card (Screen 5 Primary Focus) */}
            <section className="bg-[#111A24] text-white rounded-2xl p-5 sm:p-6 shadow-sm space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-base sm:text-lg font-semibold text-white">
                    Retensi per adegan, YouTube
                  </h2>
                  <p className="text-xs sm:text-sm text-[#94A3B8] mt-0.5">
                    {retention?.videoTitle || 'Belum ada video terpilih'},{' '}
                    <span className="font-mono tabular-nums">{retention?.durationSec || 45} dtk</span>
                  </p>
                </div>
                {retention?.provenance === 'MANUAL_IMPORT' && retention.observedAt && (
                  <span className="text-xs font-mono text-[#94A3B8]">
                    Diimpor {formatShortDate(retention.observedAt)}
                  </span>
                )}
              </div>

              {retention && retention.points.length > 0 ? (
                <>
                  <RetentionCurveSvg
                    points={retention.points}
                    durationSec={retention.durationSec}
                    activeSegment={activeSegment}
                  />

                  <div
                    role="tablist"
                    aria-label="Adegan naskah Retention Mapper"
                    className="grid grid-cols-2 sm:grid-cols-4 gap-2"
                  >
                    {retention.segments.map((seg) => {
                      const isActive = activeSegment?.key === seg.key;
                      return (
                        <button
                          key={seg.key}
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          onClick={() => setSelectedAct(seg.key)}
                          className={`px-3 py-2.5 rounded-lg text-left transition-colors ${
                            isActive
                              ? 'bg-[#F2B729] text-[#111A24]'
                              : 'bg-[#1B2735] text-[#CBD5E1] hover:bg-[#233244]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1 text-xs font-semibold">
                            <span>{seg.label}</span>
                            <span className="font-mono tabular-nums">-{seg.dropPct}%</span>
                          </div>
                          <p
                            className={`text-[11px] font-mono tabular-nums mt-0.5 ${
                              isActive ? 'text-[#111A24]/80' : 'text-[#94A3B8]'
                            }`}
                          >
                            {seg.startSec}–{seg.endSec} dtk
                          </p>
                        </button>
                      );
                    })}
                  </div>

                  {activeSegment && (
                    <div className="rounded-xl bg-[#182330] border border-[#263344] p-4 space-y-1.5">
                      <p className="text-sm sm:text-base font-semibold text-[#F2B729] tabular-nums">
                        {activeSegment.dropPct}% penonton hilang di adegan ini{' '}
                        <span className="text-xs font-mono text-[#CBD5E1] font-normal">
                          ({activeSegment.startPct}% → {activeSegment.endPct}% pada {activeSegment.startSec}–{activeSegment.endSec} dtk)
                        </span>
                      </p>
                      <p className="text-xs sm:text-sm text-[#E2E8F0] leading-relaxed">
                        <strong className="text-white">Catatan untuk video berikutnya:</strong>{' '}
                        {activeSegment.note}
                      </p>
                    </div>
                  )}
                </>
              ) : (
                <div className="rounded-xl bg-[#182330] border border-[#263344] p-6 text-center space-y-3">
                  <p className="text-sm font-medium text-white">
                    Belum ada data retensi detik-demi-detik untuk workspace ini.
                  </p>
                  <p className="text-xs text-[#94A3B8] max-w-lg mx-auto">
                    Ekspor CSV/JSON retensi dari YouTube Studio lalu klik Impor Retensi untuk memetakan drop-off ke adegan Hook, Konflik, Reveal, dan Payoff.
                  </p>
                  <button
                    type="button"
                    onClick={() => setRetentionModalOpen(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-[#F2B729] text-[#111A24]"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Impor Kurva Retensi</span>
                  </button>
                </div>
              )}
            </section>

            {/* Per platform, 28 hari Table (Screen 5) */}
            <section className="bg-white border border-[#CBD5E1] rounded-2xl overflow-hidden shadow-xs">
              <div className="px-5 py-4 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-base font-semibold text-[#111A24]">
                    Per platform, 28 hari
                  </h2>
                  <p className="text-xs text-[#64748B] mt-0.5">
                    Ringkasan tiap kanal berdiri sendiri dan tidak pernah menjumlahkan views lintas platform.
                  </p>
                </div>
                <Link
                  to="/settings"
                  className="text-xs font-medium text-[#2454D8] hover:underline"
                >
                  Cek akun terhubung →
                </Link>
              </div>

              <div className="overflow-x-auto" role="region" aria-label="Perbandingan metrik per platform">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs text-[#475569]">
                      <th className="py-3 px-5 font-semibold">Platform</th>
                      <th className="py-3 px-4 font-semibold text-right">Followers</th>
                      <th className="py-3 px-4 font-semibold text-right">Views</th>
                      <th className="py-3 px-4 font-semibold text-right">Likes</th>
                      <th className="py-3 px-4 font-semibold text-right">Komentar</th>
                      <th className="py-3 px-5 font-semibold text-right">Data terakhir</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0] text-sm text-[#111A24]">
                    {platformRows
                      .filter((r) => (!activePlatform ? true : r.platform === activePlatform))
                      .map((row) => (
                        <tr key={row.platform} className="hover:bg-[#F8FAFC]/80">
                          <td className="py-3.5 px-5">
                            <p className="font-semibold text-[#111A24]">{PLATFORM_NAMES[row.platform]}</p>
                            <p className="text-[11px] text-[#64748B]">{row.sourceTag}</p>
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono tabular-nums text-xs text-[#64748B]">
                            {formatMetric(row.followers)}
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono tabular-nums font-medium">
                            {formatMetric(row.views)}
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                            {formatMetric(row.likes)}
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                            {formatMetric(row.comments)}
                          </td>
                          <td className="py-3.5 px-5 text-right text-xs text-[#64748B]">
                            {row.lastObserved}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>

              <div className="px-5 py-3 bg-[#F8FAFC] border-t border-[#E2E8F0] text-xs text-[#64748B]">
                Definisi views berbeda di tiap platform, jadi angkanya tidak dijumlahkan.
              </div>
            </section>

            {/* Filter & Formula Controls for Snapshot Details */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="inline-flex items-center p-1 rounded-xl bg-white border border-[#CBD5E1] gap-1 max-w-full overflow-x-auto">
                <Link
                  to="/analytics"
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap ${
                    !activePlatform ? 'bg-[#111A24] text-white' : 'text-[#475569] hover:text-[#111A24]'
                  }`}
                >
                  Semua Platform
                </Link>
                {(['youtube', 'instagram', 'tiktok'] as PlatformKey[]).map((key) => (
                  <Link
                    key={key}
                    to={`/analytics/${key}`}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap ${
                      activePlatform === key ? 'bg-[#111A24] text-white' : 'text-[#475569] hover:text-[#111A24]'
                    }`}
                  >
                    {PLATFORM_NAMES[key]}
                  </Link>
                ))}
              </div>

              <select
                aria-label="Rumus engagement rate"
                value={formula}
                onChange={(e) => setFormula(e.target.value as EngagementFormulaId)}
                className="px-3 py-1.5 rounded-lg bg-white border border-[#CBD5E1] text-xs text-[#111A24]"
              >
                <option value="ALL_INTERACTIONS_PER_VIEW">
                  Rumus: (Likes+Komentar+Shares+Saves) / Views
                </option>
                <option value="LIKES_COMMENTS_PER_VIEW">
                  Rumus: (Likes+Komentar) / Views
                </option>
              </select>
            </div>

            {hasSnapshots && (
              <div className="space-y-4">
                <TrendSvgChart
                  points={snapshotChartPoints}
                  provenanceLabel={data.normalizedSummary.provenances.join(', ')}
                  windowLabel={`${snapshotChartPoints[0]?.date || ''} s/d ${snapshotChartPoints[snapshotChartPoints.length - 1]?.date || ''}`}
                />

                <section className="bg-white border border-[#CBD5E1] rounded-2xl overflow-hidden">
                  <div className="px-5 py-4 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-display text-sm font-semibold text-[#111A24]">
                      Snapshot Metrik Terimpor ({data.snapshots.length})
                    </h3>
                    <span className="text-xs font-mono text-[#64748B]">
                      {data.normalizedSummary.caveat}
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs text-[#475569]">
                          <th className="py-2.5 px-4 font-medium">Konten & Periode</th>
                          <th className="py-2.5 px-4 font-medium">Platform & Sumber</th>
                          <th className="py-2.5 px-4 font-medium text-right">Views</th>
                          <th className="py-2.5 px-4 font-medium text-right">Likes</th>
                          <th className="py-2.5 px-4 font-medium text-right">Komentar</th>
                          <th className="py-2.5 px-4 font-medium text-right">Rata-rata Tonton</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0] text-xs text-[#111A24]">
                        {data.snapshots.map((snap) => (
                          <tr key={snap.id}>
                            <td className="py-3 px-4">
                              <p className="font-medium">{snap.postTitle}</p>
                              <p className="text-[#64748B] font-mono">{snap.periodEnd}</p>
                            </td>
                            <td className="py-3 px-4">
                              <p>{PLATFORM_NAMES[snap.platform]}</p>
                              <p className="font-mono text-[11px] text-[#2454D8]">{snap.provenance}</p>
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums">
                              {formatMetric(snap.metrics.views)}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums">
                              {formatMetric(snap.metrics.likes)}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums">
                              {formatMetric(snap.metrics.comments)}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-[#475569]">
                              {snap.metrics.avgViewDurationSec !== null
                                ? `${snap.metrics.avgViewDurationSec}s`
                                : 'Belum tersedia'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            )}

            {/* Confirmed Publications Log */}
            <section className="bg-white border border-[#CBD5E1] rounded-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-[#E2E8F0]">
                <h2 className="font-display text-base font-semibold text-[#111A24]">
                  Publikasi Terkonfirmasi ({data.confirmedPublications.length})
                </h2>
                <p className="text-xs text-[#64748B]">
                  Tautan konfirmasi manual atau ID unggahan resmi yang tercatat dari halaman Publish.
                </p>
              </div>
              {data.confirmedPublications.length === 0 ? (
                <div className="p-6 text-xs text-[#64748B] flex items-center gap-2">
                  <BarChart3 className="w-4 h-4 shrink-0" />
                  <span>Belum ada publikasi terkonfirmasi.</span>
                </div>
              ) : (
                <ul className="divide-y divide-[#E2E8F0]">
                  {data.confirmedPublications
                    .filter((p) => (!activePlatform ? true : p.platform === activePlatform))
                    .map((pub) => (
                      <li
                        key={pub.id}
                        className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                      >
                        <div>
                          <p className="text-sm font-semibold text-[#111A24]">{pub.projectTitle}</p>
                          <p className="text-[#475569] mt-0.5">
                            {PLATFORM_NAMES[pub.platform]} · Metode: {pub.publicationMethod} · Sumber:{' '}
                            {pub.confirmationProvenance}
                          </p>
                        </div>
                        <div className="flex items-center gap-3 font-mono text-[#475569]">
                          <span>{pub.userProvidedPublishedAt}</span>
                          {pub.userProvidedPublicUrl && (
                            <a
                              href={pub.userProvidedPublicUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[#2454D8] hover:underline"
                            >
                              <span>Buka tautan</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      </li>
                    ))}
                </ul>
              )}
            </section>
          </>
        )}

        {/* Retention Curve Import Modal */}
        {retentionModalOpen && (
          <div className="fixed inset-0 z-50 bg-[#111A24]/60 flex items-center justify-center p-4">
            <form
              onSubmit={handleRetentionImportSubmit}
              className="w-full max-w-xl bg-white border border-[#CBD5E1] rounded-2xl p-6 space-y-4 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-display text-lg font-semibold text-[#111A24]">
                    Impor Kurva Retensi YouTube
                  </h2>
                  <p className="text-xs text-[#64748B]">
                    Tempel CSV (`time,retentionPct`) atau JSON array. Dipetakan ke 4 adegan naskah dan ditandai{' '}
                    <span className="font-mono text-[#2454D8]">MANUAL_IMPORT</span>.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setRetentionModalOpen(false)}
                  className="p-1.5 text-[#64748B] hover:text-[#111A24]"
                  aria-label="Tutup modal impor retensi"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1 text-xs">
                  <span className="text-[#475569] font-medium">Format</span>
                  <select
                    value={retentionFormat}
                    onChange={(e) => setRetentionFormat(e.target.value as 'csv' | 'json')}
                    className="w-full px-3 py-2 rounded-lg bg-[#F8FAFC] border border-[#CBD5E1] text-sm text-[#111A24]"
                  >
                    <option value="csv">CSV (time / mm:ss, retentionPct)</option>
                    <option value="json">JSON Array</option>
                  </select>
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="text-[#475569] font-medium">Judul Video (opsional)</span>
                  <input
                    value={retentionVideoTitle}
                    onChange={(e) => setRetentionVideoTitle(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#F8FAFC] border border-[#CBD5E1] text-sm text-[#111A24]"
                    placeholder="Sesuai konten terpilih"
                  />
                </label>
              </div>

              <label className="block space-y-1 text-xs">
                <span className="text-[#475569] font-medium">Data Retensi</span>
                <textarea
                  rows={8}
                  value={retentionContent}
                  onChange={(e) => setRetentionContent(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#F8FAFC] border border-[#CBD5E1] text-xs font-mono text-[#111A24]"
                />
              </label>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRetentionModalOpen(false)}
                  className="px-3.5 py-2 rounded-lg text-xs font-medium bg-[#F1F5F9] text-[#475569]"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={importingRetention}
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#2454D8] text-white disabled:opacity-50"
                >
                  {importingRetention ? 'Memetakan…' : 'Simpan & Petakan Adegan'}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Manual CSV/JSON Metrics Import Modal */}
        {importOpen && (
          <div className="fixed inset-0 z-50 bg-[#111A24]/60 flex items-center justify-center p-4">
            <form
              onSubmit={handleImportSubmit}
              className="w-full max-w-xl bg-white border border-[#CBD5E1] rounded-2xl p-6 space-y-4 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-display text-lg font-semibold text-[#111A24]">
                    Impor Metrik Manual (CSV / JSON)
                  </h2>
                  <p className="text-xs text-[#64748B]">
                    Data yang diimpor ditandai <span className="font-mono text-[#2454D8]">MANUAL_IMPORT</span> dan tidak dicampur dengan API resmi.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setImportOpen(false)}
                  className="p-1.5 text-[#64748B] hover:text-[#111A24]"
                  aria-label="Tutup modal impor metrik"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1 text-xs">
                  <span className="text-[#475569] font-medium">Format</span>
                  <select
                    value={importFormat}
                    onChange={(e) => setImportFormat(e.target.value as 'csv' | 'json')}
                    className="w-full px-3 py-2 rounded-lg bg-[#F8FAFC] border border-[#CBD5E1] text-sm text-[#111A24]"
                  >
                    <option value="csv">CSV (platform,date,title,views,likes,...)</option>
                    <option value="json">JSON Array</option>
                  </select>
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="text-[#475569] font-medium">Label Sumber</span>
                  <input
                    value={importSourceLabel}
                    onChange={(e) => setImportSourceLabel(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#F8FAFC] border border-[#CBD5E1] text-sm text-[#111A24]"
                    placeholder="Contoh: YouTube Studio Ekspor"
                  />
                </label>
              </div>

              <label className="block space-y-1 text-xs">
                <span className="text-[#475569] font-medium">Tempel baris CSV atau JSON</span>
                <textarea
                  rows={7}
                  value={importContent}
                  onChange={(e) => setImportContent(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#F8FAFC] border border-[#CBD5E1] text-xs font-mono text-[#111A24]"
                />
              </label>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setImportOpen(false)}
                  className="px-3.5 py-2 rounded-lg text-xs font-medium bg-[#F1F5F9] text-[#475569]"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={importing}
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#2454D8] text-white disabled:opacity-50"
                >
                  {importing ? 'Mengimpor…' : 'Simpan Snapshot Metrik'}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    </AppShell>
  );
}

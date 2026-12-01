import crypto from 'node:crypto';
import type {
  ContentProject,
  RawAnalyticsBatch,
  ScriptVersion,
} from '../../shared/domain';
import { newId } from '../store/repository';
import { parseRfc4180Csv } from './analyticsService';

export type RetentionActKey = 'HOOK' | 'KONFLIK' | 'REVEAL' | 'PAYOFF';

export interface RetentionPoint {
  sec: number;
  retentionPct: number;
}

export interface RetentionActSegment {
  key: RetentionActKey;
  label: string;
  startSec: number;
  endSec: number;
  startPct: number;
  endPct: number;
  dropPct: number;
  note: string;
}

export interface RetentionMappingResult {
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

export interface StoredRetentionPayload {
  kind: 'YOUTUBE_RETENTION_CURVE';
  projectId: string | null;
  videoTitle: string;
  durationSec: number;
  points: RetentionPoint[];
}

function parseClockOrSeconds(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  const mmss = trimmed.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?$/);
  if (mmss) {
    if (mmss[3] !== undefined) {
      return Number(mmss[1]) * 3600 + Number(mmss[2]) * 60 + Number(mmss[3]);
    }
    return Number(mmss[1]) * 60 + Number(mmss[2]);
  }
  return null;
}

function parseRetentionNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(/%$/, '').replace(/,/g, '.');
  if (!cleaned) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(200, Number(n.toFixed(1))));
}

/**
 * Parses YouTube Studio audience retention CSV or JSON into normalized `{ sec, retentionPct }` points.
 */
export function parseRetentionCurveInput(
  format: 'csv' | 'json',
  content: string
): RetentionPoint[] {
  const rawPoints: RetentionPoint[] = [];

  if (format === 'json') {
    const parsed = JSON.parse(content) as unknown;
    const arr = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { points?: unknown[] }).points)
        ? (parsed as { points: unknown[] }).points
        : [];
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const secVal =
        typeof obj.sec === 'number'
          ? obj.sec
          : typeof obj.timeSec === 'number'
            ? obj.timeSec
            : parseClockOrSeconds(String(obj.time ?? obj.timestamp ?? ''));
      const pctVal =
        typeof obj.retentionPct === 'number'
          ? obj.retentionPct
          : typeof obj.retention === 'number'
            ? obj.retention
            : parseRetentionNumber(String(obj.retentionPct ?? obj.retention ?? obj.value ?? ''));
      if (secVal !== null && pctVal !== null) {
        rawPoints.push({ sec: Math.round(secVal), retentionPct: pctVal });
      }
    }
  } else {
    const rows = parseRfc4180Csv(content);
    if (rows.length < 2) {
      throw new Error('CSV retensi minimal harus memiliki header dan 2 titik waktu.');
    }
    const headers = rows[0].map((h) => h.trim().toLowerCase());
    const timeCol = headers.findIndex(
      (h) => h.includes('time') || h.includes('waktu') || h.includes('sec') || h.includes('detik')
    );
    const retCol = headers.findIndex(
      (h) => h.includes('retention') || h.includes('retensi') || h.includes('pct') || h.includes('%')
    );
    const tIdx = timeCol >= 0 ? timeCol : 0;
    const rIdx = retCol >= 0 ? retCol : 1;

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r || r.length < 2) continue;
      const sec = parseClockOrSeconds(r[tIdx] || '');
      const pct = parseRetentionNumber(r[rIdx] || '');
      if (sec !== null && pct !== null) {
        rawPoints.push({ sec: Math.round(sec), retentionPct: pct });
      }
    }
  }

  // Deduplicate by second and sort ascending
  const bySec = new Map<number, number>();
  for (const pt of rawPoints) {
    bySec.set(pt.sec, pt.retentionPct);
  }
  const sorted = Array.from(bySec.entries())
    .sort(([a], [b]) => a - b)
    .map(([sec, retentionPct]) => ({ sec, retentionPct }));

  if (sorted.length < 2) {
    throw new Error('Tidak ditemukan minimal 2 titik data retensi yang valid (detik & persentase).');
  }
  return sorted;
}

function interpolateRetentionAt(points: RetentionPoint[], targetSec: number): number {
  if (points.length === 0) return 0;
  if (targetSec <= points[0].sec) return points[0].retentionPct;
  const last = points[points.length - 1];
  if (targetSec >= last.sec) return last.retentionPct;

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (targetSec >= a.sec && targetSec <= b.sec) {
      if (b.sec === a.sec) return a.retentionPct;
      const ratio = (targetSec - a.sec) / (b.sec - a.sec);
      return Number((a.retentionPct + ratio * (b.retentionPct - a.retentionPct)).toFixed(1));
    }
  }
  return last.retentionPct;
}

function computeFourActWindows(
  scriptVersion: ScriptVersion | null,
  durationSec: number
): Array<{ key: RetentionActKey; label: string; startSec: number; endSec: number }> {
  const safeDuration = Math.max(12, Math.round(durationSec));
  const beats = scriptVersion?.beats || [];
  if (beats.length === 0) {
    const t1 = Math.round(safeDuration * 0.12);
    const t2 = Math.round(safeDuration * 0.38);
    const t3 = Math.round(safeDuration * 0.78);
    return [
      { key: 'HOOK', label: 'Hook', startSec: 0, endSec: t1 },
      { key: 'KONFLIK', label: 'Konflik', startSec: t1, endSec: t2 },
      { key: 'REVEAL', label: 'Reveal', startSec: t2, endSec: t3 },
      { key: 'PAYOFF', label: 'Payoff', startSec: t3, endSec: safeDuration },
    ];
  }

  const groupWeight: Record<RetentionActKey, number> = {
    HOOK: 0,
    KONFLIK: 0,
    REVEAL: 0,
    PAYOFF: 0,
  };
  for (const beat of beats) {
    const dur = Math.max(1, beat.estimatedDurationSec || 4);
    if (beat.type === 'HOOK') groupWeight.HOOK += dur;
    else if (beat.type === 'CURIOSITY_GAP' || beat.type === 'SETUP' || beat.type === 'ESCALATION') {
      groupWeight.KONFLIK += dur;
    } else if (beat.type === 'EXPLANATION' || beat.type === 'REVELATION') {
      groupWeight.REVEAL += dur;
    } else {
      groupWeight.PAYOFF += dur;
    }
  }

  const totalWeight = Math.max(
    1,
    groupWeight.HOOK + groupWeight.KONFLIK + groupWeight.REVEAL + groupWeight.PAYOFF
  );
  const hookEnd = Math.max(2, Math.round((groupWeight.HOOK / totalWeight) * safeDuration));
  const konflikEnd = Math.max(
    hookEnd + 2,
    Math.round(((groupWeight.HOOK + groupWeight.KONFLIK) / totalWeight) * safeDuration)
  );
  const revealEnd = Math.max(
    konflikEnd + 2,
    Math.min(
      safeDuration - 2,
      Math.round(
        ((groupWeight.HOOK + groupWeight.KONFLIK + groupWeight.REVEAL) / totalWeight) * safeDuration
      )
    )
  );

  return [
    { key: 'HOOK', label: 'Hook', startSec: 0, endSec: hookEnd },
    { key: 'KONFLIK', label: 'Konflik', startSec: hookEnd, endSec: konflikEnd },
    { key: 'REVEAL', label: 'Reveal', startSec: konflikEnd, endSec: revealEnd },
    { key: 'PAYOFF', label: 'Payoff', startSec: revealEnd, endSec: safeDuration },
  ];
}

function buildSegmentNote(key: RetentionActKey, dropPct: number): string {
  if (dropPct >= 15) {
    if (key === 'HOOK') return 'Banyak penonton pergi di awal — langsung buka dengan kontras visual atau pertanyaan tajam.';
    if (key === 'KONFLIK') return 'Penurunan paling terasa di Konflik — percepat transisi menuju inti misteri.';
    if (key === 'REVEAL') return 'Penjelasan terlalu panjang di Reveal — pecah dengan contoh visual baru.';
    return 'Penonton turun menjelang akhir — rapatkan kalimat penutup sebelum CTA.';
  }
  if (dropPct <= 8) {
    return 'Penonton yang sampai sini cenderung bertahan.';
  }
  return 'Penurunan wajar — pertahankan tempo narasi dan variasi visual.';
}

export function mapRetentionToActs(input: {
  project: ContentProject | null;
  scriptVersion: ScriptVersion | null;
  points: RetentionPoint[];
  provenance: 'MANUAL_IMPORT' | 'DEMO_STATIC';
  observedAt: string | null;
  videoTitleOverride?: string;
}): RetentionMappingResult {
  const lastSec = input.points[input.points.length - 1]?.sec || 48;
  const durationSec = Math.max(lastSec, input.project?.targetDurationSec || 48);
  const windows = computeFourActWindows(input.scriptVersion, durationSec);

  const segments: RetentionActSegment[] = windows.map((w) => {
    const startPct = interpolateRetentionAt(input.points, w.startSec);
    const endPct = interpolateRetentionAt(input.points, w.endSec);
    const dropPct = Math.max(0, Math.round(startPct - endPct));
    return {
      key: w.key,
      label: w.label,
      startSec: w.startSec,
      endSec: w.endSec,
      startPct,
      endPct,
      dropPct,
      note: buildSegmentNote(w.key, dropPct),
    };
  });

  const worstSegment = segments.reduce<RetentionActSegment | null>(
    (worst, seg) => (!worst || seg.dropPct > worst.dropPct ? seg : worst),
    null
  );

  return {
    projectId: input.project?.id || null,
    videoTitle: input.videoTitleOverride || input.project?.title || 'Video tanpa judul',
    platform: 'youtube',
    durationSec,
    provenance: input.provenance,
    observedAt: input.observedAt,
    points: input.points,
    segments,
    worstSegment,
  };
}

export function getDemoRetentionSample(
  project: ContentProject | null,
  scriptVersion: ScriptVersion | null
): RetentionMappingResult {
  const demoPoints: RetentionPoint[] = [
    { sec: 0, retentionPct: 98 },
    { sec: 5, retentionPct: 87 },
    { sec: 12, retentionPct: 76 },
    { sec: 18, retentionPct: 68 },
    { sec: 26, retentionPct: 64 },
    { sec: 38, retentionPct: 60 },
    { sec: 48, retentionPct: 55 },
  ];
  return mapRetentionToActs({
    project,
    scriptVersion,
    points: demoPoints,
    provenance: 'DEMO_STATIC',
    observedAt: '2026-11-28T12:00:00.000Z',
    videoTitleOverride: project?.title || 'Kabel internet bawah laut',
  });
}

export function createRetentionBatchRecord(input: {
  workspaceId: string;
  projectId: string | null;
  videoTitle: string;
  importedBy: string;
  points: RetentionPoint[];
}): RawAnalyticsBatch {
  const durationSec = input.points[input.points.length - 1]?.sec || 48;
  const payload: StoredRetentionPayload = {
    kind: 'YOUTUBE_RETENTION_CURVE',
    projectId: input.projectId,
    videoTitle: input.videoTitle,
    durationSec,
    points: input.points,
  };
  const serialized = JSON.stringify(payload);
  return {
    id: newId('ret'),
    workspaceId: input.workspaceId,
    platform: 'youtube',
    provenance: 'MANUAL_IMPORT',
    sourceApi: 'youtube_studio_retention',
    sourceVersion: 'csv-v1',
    checksumSha256: crypto.createHash('sha256').update(serialized).digest('hex'),
    importedBy: input.importedBy,
    importedAt: new Date().toISOString(),
    recordCount: input.points.length,
    rejectedCount: 0,
    payloadSummary: `YouTube retention curve (${input.points.length} pts) for "${input.videoTitle}"`,
    rawPayload: payload,
  };
}

export function extractStoredRetentionBatches(
  batches: RawAnalyticsBatch[],
  workspaceId: string
): Array<{ batch: RawAnalyticsBatch; payload: StoredRetentionPayload }> {
  return batches
    .filter((b) => b.workspaceId === workspaceId && b.sourceApi === 'youtube_studio_retention')
    .sort((a, b) => b.importedAt.localeCompare(a.importedAt))
    .flatMap((batch) => {
      const p = batch.rawPayload as Partial<StoredRetentionPayload> | null;
      if (!p || p.kind !== 'YOUTUBE_RETENTION_CURVE' || !Array.isArray(p.points)) return [];
      return [
        {
          batch,
          payload: {
            kind: 'YOUTUBE_RETENTION_CURVE',
            projectId: p.projectId ?? null,
            videoTitle: p.videoTitle || 'Video',
            durationSec: Number(p.durationSec || 48),
            points: p.points,
          },
        },
      ];
    });
}

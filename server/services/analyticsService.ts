import crypto from 'node:crypto';
import type {
  AnalyticsProvenance,
  AnalyticsSnapshot,
  CommentRecord,
  ContentProject,
  IntelligenceRecommendation,
  MetricKey,
  NormalizedMetricFact,
  PlatformKey,
  PublishJob,
  RawAnalyticsBatch,
  ResearchClaim,
  ScriptVersion,
} from '../../shared/domain';
import { type DatabaseState, newId } from '../store/repository';

export type EngagementFormulaId = 'ALL_INTERACTIONS_PER_VIEW' | 'LIKES_COMMENTS_PER_VIEW';

export interface NormalizedMetricSummary {
  formulaId: EngagementFormulaId;
  formulaLabel: string;
  totalViews: number | null;
  totalLikes: number | null;
  totalComments: number | null;
  totalShares: number | null;
  totalSaves: number | null;
  engagementRatePct: number | null;
  snapshotCount: number;
  deduplicatedPostCount: number;
  provenances: string[];
  latestObservedAt: string | null;
  caveat: string;
}

export interface AnalyticsImportRowError {
  rowNumber: number;
  reason: string;
}

export interface AnalyticsIngestionResult {
  batches: RawAnalyticsBatch[];
  factsAdded: NormalizedMetricFact[];
  snapshotsAdded: AnalyticsSnapshot[];
  deduplicatedCount: number;
  rowErrors: AnalyticsImportRowError[];
}

const VALID_PLATFORMS = new Set<PlatformKey>(['youtube', 'instagram', 'tiktok']);

const METRIC_KEYS: Array<{ key: MetricKey; unit: 'count' | 'seconds' }> = [
  { key: 'views', unit: 'count' },
  { key: 'impressions', unit: 'count' },
  { key: 'reach', unit: 'count' },
  { key: 'likes', unit: 'count' },
  { key: 'comments', unit: 'count' },
  { key: 'shares', unit: 'count' },
  { key: 'saves', unit: 'count' },
  { key: 'followersDelta', unit: 'count' },
  { key: 'avgViewDurationSec', unit: 'seconds' },
];

/**
 * RFC 4180-compliant CSV parser (ANALYTICS-01):
 * Supports UTF-8 BOM, quoted fields, escaped quotes (""), embedded commas,
 * embedded newlines inside quotes, and both CRLF and LF line endings.
 */
export function parseRfc4180Csv(rawContent: string): string[][] {
  const input = rawContent.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      if (field.length === 0) {
        inQuotes = true;
      } else {
        field += ch;
      }
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') {
        i += 1;
      }
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    throw new Error('Malformed CSV: unclosed quoted field.');
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}

function sumNullable(values: Array<number | null>): number | null {
  const present = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (present.length === 0) return null;
  return present.reduce((acc, v) => acc + v, 0);
}

/**
 * Normalizes analytics snapshots while strictly:
 * - distinguishing 0 from null (unavailable)
 * - taking the LATEST observation per post for CUMULATIVE snapshots so re-imports or daily
 *   lifetime snapshots are NEVER double-counted (ANALYTICS-02)
 * - summing DELTA snapshots across distinct periods
 */
export function summarizeAnalyticsSnapshots(
  snapshots: AnalyticsSnapshot[],
  formulaId: EngagementFormulaId = 'ALL_INTERACTIONS_PER_VIEW',
  platformFilter: 'all' | PlatformKey = 'all'
): NormalizedMetricSummary {
  const filtered =
    platformFilter === 'all' ? snapshots : snapshots.filter((s) => s.platform === platformFilter);

  const formulaLabel =
    formulaId === 'ALL_INTERACTIONS_PER_VIEW'
      ? '(likes + comments + shares + saves) / views × 100'
      : '(likes + comments) / views × 100';

  if (filtered.length === 0) {
    return {
      formulaId,
      formulaLabel,
      totalViews: null,
      totalLikes: null,
      totalComments: null,
      totalShares: null,
      totalSaves: null,
      engagementRatePct: null,
      snapshotCount: 0,
      deduplicatedPostCount: 0,
      provenances: [],
      latestObservedAt: null,
      caveat: 'No analytics snapshots exist for this filter. Connect official APIs or import labeled CSV/JSON exports.',
    };
  }

  // Collapse CUMULATIVE snapshots to latest observation per (platform, externalPostId || postTitle)
  const effectiveSnapshots: AnalyticsSnapshot[] = [];
  const latestCumulativeByPost = new Map<string, AnalyticsSnapshot>();

  for (const snap of filtered) {
    const mode = snap.aggregationType || 'CUMULATIVE';
    if (mode === 'DELTA') {
      effectiveSnapshots.push(snap);
      continue;
    }
    const postKey = `${snap.platform}:${(snap.externalPostId || snap.postTitle).trim().toLowerCase()}`;
    const prior = latestCumulativeByPost.get(postKey);
    if (
      !prior ||
      snap.periodEnd > prior.periodEnd ||
      (snap.periodEnd === prior.periodEnd && snap.observedAt > prior.observedAt)
    ) {
      latestCumulativeByPost.set(postKey, snap);
    }
  }

  effectiveSnapshots.push(...latestCumulativeByPost.values());

  const totalViews = sumNullable(effectiveSnapshots.map((s) => s.metrics.views));
  const totalLikes = sumNullable(effectiveSnapshots.map((s) => s.metrics.likes));
  const totalComments = sumNullable(effectiveSnapshots.map((s) => s.metrics.comments));
  const totalShares = sumNullable(effectiveSnapshots.map((s) => s.metrics.shares));
  const totalSaves = sumNullable(effectiveSnapshots.map((s) => s.metrics.saves));

  let engagementRatePct: number | null = null;
  if (totalViews !== null && totalViews > 0) {
    const interactions =
      formulaId === 'ALL_INTERACTIONS_PER_VIEW'
        ? (totalLikes ?? 0) + (totalComments ?? 0) + (totalShares ?? 0) + (totalSaves ?? 0)
        : (totalLikes ?? 0) + (totalComments ?? 0);
    engagementRatePct = Number(((interactions / totalViews) * 100).toFixed(2));
  }

  const provenances = Array.from(new Set(filtered.map((s) => s.provenance)));
  const latestObservedAt = [...filtered]
    .map((s) => s.observedAt)
    .sort((a, b) => (a < b ? 1 : -1))[0];

  const caveat =
    platformFilter === 'all'
      ? 'Cross-platform totals use latest cumulative snapshot per post (preventing double-counting) and combine raw platform counts whose view/impression definitions differ by platform.'
      : `Metrics reflect ${platformFilter} source definitions (${provenances.join(', ')}), using latest cumulative count per post. Missing fields remain null rather than 0.`;

  return {
    formulaId,
    formulaLabel,
    totalViews,
    totalLikes,
    totalComments,
    totalShares,
    totalSaves,
    engagementRatePct,
    snapshotCount: filtered.length,
    deduplicatedPostCount: effectiveSnapshots.length,
    provenances,
    latestObservedAt,
    caveat,
  };
}

function buildSnapshotDedupeKey(snap: {
  platform: PlatformKey;
  externalPostId: string | null;
  postTitle: string;
  periodStart: string;
  periodEnd: string;
  provenance: AnalyticsProvenance;
  aggregationType: 'CUMULATIVE' | 'DELTA';
}): string {
  const entityKey = (snap.externalPostId || snap.postTitle).trim().toLowerCase();
  return [
    snap.platform,
    entityKey,
    snap.periodStart,
    snap.periodEnd,
    snap.provenance,
    snap.aggregationType,
  ].join('|');
}

function toNullableMetricNumber(val: unknown): { value: number | null; invalid: boolean } {
  if (val === undefined || val === null) return { value: null, invalid: false };
  const s = String(val).trim();
  if (s === '' || s.toLowerCase() === 'null' || s.toLowerCase() === 'n/a') {
    return { value: null, invalid: false };
  }
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) {
    return { value: null, invalid: true };
  }
  return { value: Math.round(n), invalid: false };
}

/**
 * Parses CSV (RFC 4180) or JSON manual analytics imports with row-level diagnostics
 * and strict MANUAL_IMPORT provenance (ANALYTICS-01, ANALYTICS-02).
 */
export function parseManualAnalyticsImportDetailed(input: {
  workspaceId: string;
  format: 'csv' | 'json';
  content: string;
  sourceLabel: string;
}): {
  snapshots: AnalyticsSnapshot[];
  rowErrors: AnalyticsImportRowError[];
  parsedRowCount: number;
} {
  const now = new Date().toISOString();
  const rowErrors: AnalyticsImportRowError[] = [];
  let rows: Array<{ rowNumber: number; data: Record<string, unknown> }> = [];

  if (input.format === 'json') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(input.content);
    } catch {
      throw new Error('Malformed JSON analytics import.');
    }
    if (!Array.isArray(parsed)) {
      throw new Error('JSON analytics import must be an array of metric rows.');
    }
    rows = parsed.map((item, idx) => ({
      rowNumber: idx + 1,
      data: item && typeof item === 'object' ? (item as Record<string, unknown>) : {},
    }));
  } else {
    const matrix = parseRfc4180Csv(input.content);
    if (matrix.length < 2) {
      throw new Error('CSV import must include a header row and at least one data row.');
    }
    const headers = matrix[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
    for (let i = 1; i < matrix.length; i++) {
      const cells = matrix[i];
      const obj: Record<string, unknown> = {};
      headers.forEach((h, colIdx) => {
        obj[h] = cells[colIdx] !== undefined ? cells[colIdx].trim() : '';
      });
      rows.push({ rowNumber: i + 1, data: obj });
    }
  }

  const snapshots: AnalyticsSnapshot[] = [];
  for (const entry of rows.slice(0, 500)) {
    const row = entry.data;
    const platformRaw = String(row.platform || '').trim().toLowerCase() as PlatformKey;
    if (!VALID_PLATFORMS.has(platformRaw)) {
      rowErrors.push({
        rowNumber: entry.rowNumber,
        reason: `Unsupported or missing platform "${String(row.platform || '')}" (expected youtube, instagram, or tiktok).`,
      });
      continue;
    }

    const postTitle = String(row.title || row.posttitle || row.post_title || 'Imported Post')
      .trim()
      .slice(0, 140);
    const rawPeriodEnd = String(row.date || row.periodend || row.period_end || now.slice(0, 10))
      .trim()
      .slice(0, 10);
    const rawPeriodStart = String(row.periodstart || row.period_start || rawPeriodEnd)
      .trim()
      .slice(0, 10);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(rawPeriodEnd)) {
      rowErrors.push({
        rowNumber: entry.rowNumber,
        reason: `Invalid date "${rawPeriodEnd}" (expected YYYY-MM-DD).`,
      });
      continue;
    }

    const aggRaw = String(row.aggregationtype || row.aggregation_type || 'CUMULATIVE')
      .trim()
      .toUpperCase();
    const aggregationType: 'CUMULATIVE' | 'DELTA' = aggRaw === 'DELTA' ? 'DELTA' : 'CUMULATIVE';

    const views = toNullableMetricNumber(row.views);
    const impressions = toNullableMetricNumber(row.impressions);
    const reach = toNullableMetricNumber(row.reach);
    const likes = toNullableMetricNumber(row.likes);
    const comments = toNullableMetricNumber(row.comments);
    const shares = toNullableMetricNumber(row.shares);
    const saves = toNullableMetricNumber(row.saves);
    const followersDelta = toNullableMetricNumber(row.followersdelta ?? row.followers_delta);
    const avgViewDurationSec = toNullableMetricNumber(
      row.avgviewdurationsec ?? row.avg_view_duration_sec
    );

    if (
      views.invalid ||
      impressions.invalid ||
      reach.invalid ||
      likes.invalid ||
      comments.invalid ||
      shares.invalid ||
      saves.invalid ||
      followersDelta.invalid ||
      avgViewDurationSec.invalid
    ) {
      rowErrors.push({
        rowNumber: entry.rowNumber,
        reason: 'One or more numeric metric fields are negative or non-numeric.',
      });
      continue;
    }

    const externalPostId =
      typeof row.externalpostid === 'string' && row.externalpostid.trim()
        ? row.externalpostid.trim()
        : typeof row.external_post_id === 'string' && row.external_post_id.trim()
          ? row.external_post_id.trim()
          : null;

    const dedupeKey = buildSnapshotDedupeKey({
      platform: platformRaw,
      externalPostId,
      postTitle,
      periodStart: rawPeriodStart,
      periodEnd: rawPeriodEnd,
      provenance: 'MANUAL_IMPORT',
      aggregationType,
    });

    snapshots.push({
      id: newId('anl'),
      workspaceId: input.workspaceId,
      platform: platformRaw,
      projectId: typeof row.projectid === 'string' && row.projectid ? row.projectid : null,
      publishJobId: null,
      externalPostId,
      postTitle,
      periodStart: rawPeriodStart,
      periodEnd: rawPeriodEnd,
      observedAt: now,
      provenance: 'MANUAL_IMPORT',
      sourceApi: `Manual Import (${input.sourceLabel.trim() || 'Creator Upload'})`,
      sourceDefinition: 'User-imported CSV/JSON snapshot. Not verified by official platform API.',
      freshness: 'MANUAL_IMPORT',
      aggregationType,
      dedupeKey,
      metrics: {
        views: views.value,
        impressions: impressions.value,
        reach: reach.value,
        likes: likes.value,
        comments: comments.value,
        shares: shares.value,
        saves: saves.value,
        followersDelta: followersDelta.value,
        avgViewDurationSec: avgViewDurationSec.value,
      },
    });
  }

  if (snapshots.length === 0) {
    throw new Error(
      rowErrors.length > 0
        ? `No valid rows imported (${rowErrors[0].reason})`
        : 'No valid rows found. Each row must specify platform (youtube, instagram, or tiktok).'
    );
  }

  return { snapshots, rowErrors, parsedRowCount: rows.length };
}

/**
 * Backward-compatible wrapper returning parsed snapshots array.
 */
export function parseManualAnalyticsImport(input: {
  workspaceId: string;
  format: 'csv' | 'json';
  content: string;
  sourceLabel: string;
}): AnalyticsSnapshot[] {
  return parseManualAnalyticsImportDetailed(input).snapshots;
}

/**
 * Persists BOTH immutable `RawAnalyticsBatch` AND deduplicated `NormalizedMetricFact` rows
 * alongside derived `AnalyticsSnapshot` records (ANALYTICS-02).
 */
export function persistAnalyticsBatch(params: {
  state: DatabaseState;
  workspaceId: string;
  platform?: PlatformKey;
  provenance: AnalyticsProvenance;
  sourceApi: string;
  sourceVersion: string;
  importedBy: string;
  rawPayload: unknown;
  snapshots: AnalyticsSnapshot[];
  rowErrors?: AnalyticsImportRowError[];
}): AnalyticsIngestionResult {
  const now = new Date().toISOString();
  const rowErrors = params.rowErrors || [];
  const byPlatform = new Map<PlatformKey, AnalyticsSnapshot[]>();

  for (const snap of params.snapshots) {
    const list = byPlatform.get(snap.platform) || [];
    list.push(snap);
    byPlatform.set(snap.platform, list);
  }

  const batches: RawAnalyticsBatch[] = [];
  const factsAdded: NormalizedMetricFact[] = [];
  const snapshotsAdded: AnalyticsSnapshot[] = [];
  let deduplicatedCount = 0;

  const existingSnapshotKeys = new Set(
    params.state.analyticsSnapshots
      .filter((s) => s.workspaceId === params.workspaceId && s.dedupeKey)
      .map((s) => s.dedupeKey!)
  );
  const existingFactKeys = new Set(
    params.state.normalizedMetrics
      .filter((m) => m.workspaceId === params.workspaceId)
      .map((m) => m.dedupeKey)
  );

  for (const [platform, platformSnapshots] of byPlatform.entries()) {
    const batchId = newId('anbatch');
    const checksumSha256 = crypto
      .createHash('sha256')
      .update(JSON.stringify({ platform, rawPayload: params.rawPayload }))
      .digest('hex');

    const batch: RawAnalyticsBatch = {
      id: batchId,
      workspaceId: params.workspaceId,
      platform,
      provenance: params.provenance,
      sourceApi: params.sourceApi,
      sourceVersion: params.sourceVersion,
      checksumSha256,
      importedBy: params.importedBy,
      importedAt: now,
      recordCount: platformSnapshots.length,
      rejectedCount: rowErrors.length,
      payloadSummary: `${platformSnapshots.length} row(s) ingested via ${params.sourceApi} (${params.provenance})`,
      rawPayload: params.rawPayload,
    };

    params.state.rawAnalyticsBatches.unshift(batch);
    batches.push(batch);

    for (const snap of platformSnapshots) {
      const aggregationType = snap.aggregationType || 'CUMULATIVE';
      const snapDedupeKey =
        snap.dedupeKey ||
        buildSnapshotDedupeKey({
          platform: snap.platform,
          externalPostId: snap.externalPostId,
          postTitle: snap.postTitle,
          periodStart: snap.periodStart,
          periodEnd: snap.periodEnd,
          provenance: snap.provenance,
          aggregationType,
        });

      const enrichedSnap: AnalyticsSnapshot = {
        ...snap,
        batchId,
        aggregationType,
        dedupeKey: snapDedupeKey,
      };

      if (existingSnapshotKeys.has(snapDedupeKey)) {
        deduplicatedCount += 1;
      } else {
        existingSnapshotKeys.add(snapDedupeKey);
        params.state.analyticsSnapshots.unshift(enrichedSnap);
        snapshotsAdded.push(enrichedSnap);
      }

      for (const { key, unit } of METRIC_KEYS) {
        const val = snap.metrics[key];
        const factDedupeKey = `${snapDedupeKey}:${key}`;
        if (existingFactKeys.has(factDedupeKey)) {
          continue;
        }
        existingFactKeys.add(factDedupeKey);
        const fact: NormalizedMetricFact = {
          id: newId('mfact'),
          workspaceId: params.workspaceId,
          batchId,
          platform: snap.platform,
          projectId: snap.projectId,
          publishJobId: snap.publishJobId,
          externalPostId: snap.externalPostId,
          postTitle: snap.postTitle,
          metricKey: key,
          value: val,
          unit,
          periodStart: snap.periodStart,
          periodEnd: snap.periodEnd,
          aggregationType,
          observedAt: snap.observedAt,
          provenance: snap.provenance,
          sourceApi: snap.sourceApi,
          sourceDefinition: snap.sourceDefinition,
          dedupeKey: factDedupeKey,
        };
        params.state.normalizedMetrics.unshift(fact);
        factsAdded.push(fact);
      }
    }
  }

  return {
    batches,
    factsAdded,
    snapshotsAdded,
    deduplicatedCount,
    rowErrors,
  };
}

/**
 * Deterministic, rule-based Creator Intelligence generator grounded strictly in real workspace records.
 * Avoids causal language and explicitly cites evidence, sample size, period, and uncertainty.
 */
export function buildDeterministicIntelligence(params: {
  projects: ContentProject[];
  claims: ResearchClaim[];
  scripts: ScriptVersion[];
  publishJobs: PublishJob[];
  snapshots: AnalyticsSnapshot[];
  comments: CommentRecord[];
}): IntelligenceRecommendation[] {
  const recs: IntelligenceRecommendation[] = [];
  const period = 'Workspace all-time persisted records';

  // 1. Research verification readiness
  const unverifiedClaims = params.claims.filter(
    (c) => c.verificationStatus === 'UNVERIFIED' || c.verificationStatus === 'DISPUTED'
  );
  if (params.claims.length > 0 && unverifiedClaims.length > 0) {
    const topProjectId = unverifiedClaims[0].projectId;
    recs.push({
      id: 'intel_research_verification',
      title: `${unverifiedClaims.length} research claim${unverifiedClaims.length === 1 ? '' : 's'} still unverified or disputed`,
      summary:
        'Knowledge-explained credibility depends on linking primary sources before recording narration. Review unverified claims in Research Vault before locking script approval.',
      category: 'RESEARCH',
      basis: 'DETERMINISTIC_RULES',
      evidence: `${unverifiedClaims.length} of ${params.claims.length} stored claims are marked UNVERIFIED or DISPUTED.`,
      sampleSize: params.claims.length,
      period,
      confidence: 'HIGH',
      uncertaintyNote: 'Rule-based editorial audit of your Research Vault; does not inspect external URLs automatically.',
      sourceProjectId: topProjectId,
      suggestedIdeaTitle: null,
    });
  }

  // 2. Script pacing vs target duration audit
  const latestScriptsByProject = new Map<string, ScriptVersion>();
  for (const s of params.scripts) {
    const existing = latestScriptsByProject.get(s.projectId);
    if (!existing || s.versionNumber > existing.versionNumber) {
      latestScriptsByProject.set(s.projectId, s);
    }
  }
  const pacingMismatches: Array<{ project: ContentProject; deltaSec: number }> = [];
  for (const project of params.projects) {
    const script = latestScriptsByProject.get(project.id);
    if (!script) continue;
    const deltaSec = script.estimatedTotalDurationSec - project.targetDurationSec;
    if (Math.abs(deltaSec) >= 10) {
      pacingMismatches.push({ project, deltaSec });
    }
  }
  if (pacingMismatches.length > 0) {
    const first = pacingMismatches[0];
    recs.push({
      id: 'intel_script_pacing',
      title: `Script runtime deviates by ${Math.abs(first.deltaSec)}s on "${first.project.title}"`,
      summary:
        first.deltaSec > 0
          ? 'Estimated spoken script exceeds target short-form duration. Tightening Setup or Escalation beats can keep retention sharper.'
          : 'Estimated spoken script runs shorter than target duration. Consider expanding the Explanation or Revelation beat with concrete evidence.',
      category: 'PACING',
      basis: 'DETERMINISTIC_RULES',
      evidence: `Compared latest script WPM estimate against target duration across ${latestScriptsByProject.size} scripted project(s).`,
      sampleSize: latestScriptsByProject.size,
      period,
      confidence: 'MEDIUM',
      uncertaintyNote: 'Speaking duration is an estimate based on configured WPM, not measured audio runtime.',
      sourceProjectId: first.project.id,
      suggestedIdeaTitle: null,
    });
  }

  // 3. Cross-platform handoff coverage
  const publishedProjects = params.publishJobs.filter(
    (j) => j.status === 'MANUALLY_PUBLISHED' || j.status === 'PUBLISHED_API'
  );
  if (params.projects.length > 0 && publishedProjects.length > 0) {
    const platformsUsed = new Set(publishedProjects.map((j) => j.platform));
    const missingPlatforms = (['youtube', 'instagram', 'tiktok'] as PlatformKey[]).filter(
      (p) => !platformsUsed.has(p)
    );
    if (missingPlatforms.length > 0) {
      recs.push({
        id: 'intel_channel_distribution',
        title: `Expand confirmed distribution to ${missingPlatforms.join(', ')}`,
        summary:
          'You already have confirmed publication records on part of your channel stack. Preparing destination variants for the remaining platform(s) lets you test cross-platform reach without reshooting.',
        category: 'CONSISTENCY',
        basis: 'DETERMINISTIC_RULES',
        evidence: `${publishedProjects.length} confirmed publication(s) recorded across ${platformsUsed.size}/3 target platforms.`,
        sampleSize: publishedProjects.length,
        period,
        confidence: 'HIGH',
        uncertaintyNote: 'Based purely on recorded publication counts; cross-platform performance lift is not guaranteed.',
        sourceProjectId: publishedProjects[0].projectId,
        suggestedIdeaTitle: null,
      });
    }
  }

  // 4. Performance pattern from real/imported analytics snapshots (strictly non-causal)
  if (params.snapshots.length >= 2) {
    const sortedByViews = [...params.snapshots]
      .filter((s) => typeof s.metrics.views === 'number')
      .sort((a, b) => (b.metrics.views ?? 0) - (a.metrics.views ?? 0));
    if (sortedByViews.length >= 2) {
      const top = sortedByViews[0];
      recs.push({
        id: 'intel_top_observed_post',
        title: `Highest observed reach on ${top.platform}: "${top.postTitle}"`,
        summary:
          'This post recorded the highest view count in your available snapshots. Consider drafting a companion explainer exploring an adjacent question from the same topic family.',
        category: 'ENGAGEMENT',
        basis: 'DETERMINISTIC_RULES',
        evidence: `${(top.metrics.views ?? 0).toLocaleString()} views observed via ${top.sourceApi} (${top.provenance}).`,
        sampleSize: sortedByViews.length,
        period: `${sortedByViews[sortedByViews.length - 1].periodStart} to ${top.periodEnd}`,
        confidence: sortedByViews.length >= 10 ? 'MEDIUM' : 'LOW',
        uncertaintyNote:
          'Observational correlation from limited snapshot count — do not treat a single top post as proof of causation.',
        sourceProjectId: top.projectId,
        suggestedIdeaTitle: `Part 2 follow-up: deeper mechanism behind ${top.postTitle}`,
      });
    }
  }

  // 5. Audience questions detected from accessible comments
  const questionComments = params.comments.filter(
    (c) => c.sentiment === 'QUESTION' || c.content.includes('?')
  );
  if (questionComments.length > 0) {
    const sample = questionComments[0];
    recs.push({
      id: 'intel_audience_question',
      title: `${questionComments.length} audience question${questionComments.length === 1 ? '' : 's'} detected in synced comments`,
      summary: `Viewer question from ${sample.platform}: "${sample.content.slice(0, 140)}". Turning recurring viewer questions into short-form explainers closes curiosity loops.`,
      category: 'AUDIENCE_QUESTION',
      basis: 'DETERMINISTIC_RULES',
      evidence: `${questionComments.length} question-like comment(s) found across ${params.comments.length} synced comment(s) (${sample.provenance}).`,
      sampleSize: params.comments.length,
      period,
      confidence: questionComments.length >= 3 ? 'MEDIUM' : 'LOW',
      uncertaintyNote: 'Detected via simple question heuristics on permitted comments only; unavailable platforms are excluded.',
      sourceProjectId: sample.projectId,
      suggestedIdeaTitle: `Explainer answering: ${sample.content.slice(0, 72)}`,
    });
  }

  return recs;
}

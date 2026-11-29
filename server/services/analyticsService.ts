import type {
  AnalyticsSnapshot,
  CommentRecord,
  ContentProject,
  IntelligenceRecommendation,
  PlatformKey,
  PublishJob,
  ResearchClaim,
  ScriptVersion,
} from '../../shared/domain';
import { newId } from '../store/repository';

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
  provenances: string[];
  latestObservedAt: string | null;
  caveat: string;
}

function sumNullable(values: Array<number | null>): number | null {
  const present = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (present.length === 0) return null;
  return present.reduce((acc, v) => acc + v, 0);
}

/**
 * Normalizes analytics snapshots while strictly distinguishing 0 from null (unavailable)
 * and explicitly documenting the engagement rate formula and cross-platform caveats.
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
      provenances: [],
      latestObservedAt: null,
      caveat: 'No analytics snapshots exist for this filter. Connect official APIs or import labeled CSV/JSON exports.',
    };
  }

  const totalViews = sumNullable(filtered.map((s) => s.metrics.views));
  const totalLikes = sumNullable(filtered.map((s) => s.metrics.likes));
  const totalComments = sumNullable(filtered.map((s) => s.metrics.comments));
  const totalShares = sumNullable(filtered.map((s) => s.metrics.shares));
  const totalSaves = sumNullable(filtered.map((s) => s.metrics.saves));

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
      ? 'Cross-platform totals combine raw platform counts whose view/impression definitions differ by platform. Inspect per-platform series for apples-to-apples comparisons.'
      : `Metrics reflect ${platformFilter} source definitions (${provenances.join(', ')}). Missing fields remain null rather than 0.`;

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
    provenances,
    latestObservedAt,
    caveat,
  };
}

/**
 * Parses a simple CSV or JSON manual analytics import with strict MANUAL_IMPORT provenance.
 * Never masquerades imported rows as LIVE_OFFICIAL_API data.
 */
export function parseManualAnalyticsImport(input: {
  workspaceId: string;
  format: 'csv' | 'json';
  content: string;
  sourceLabel: string;
}): AnalyticsSnapshot[] {
  const now = new Date().toISOString();
  const validPlatforms = new Set<PlatformKey>(['youtube', 'instagram', 'tiktok']);
  const toNullableInt = (val: unknown): number | null => {
    if (val === undefined || val === null || val === '') return null;
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
  };

  let rows: Array<Record<string, unknown>> = [];
  if (input.format === 'json') {
    const parsed = JSON.parse(input.content);
    if (!Array.isArray(parsed)) {
      throw new Error('JSON analytics import must be an array of metric rows.');
    }
    rows = parsed;
  } else {
    const lines = input.content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length < 2) {
      throw new Error('CSV import must include a header row and at least one data row.');
    }
    const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
    for (const line of lines.slice(1)) {
      const cells = line.split(',').map((c) => c.trim());
      const obj: Record<string, unknown> = {};
      headers.forEach((h, i) => {
        obj[h] = cells[i] ?? '';
      });
      rows.push(obj);
    }
  }

  const snapshots: AnalyticsSnapshot[] = [];
  for (const row of rows.slice(0, 500)) {
    const platformRaw = String(row.platform || '').toLowerCase() as PlatformKey;
    if (!validPlatforms.has(platformRaw)) continue;
    const postTitle = String(row.title || row.posttitle || row.post_title || 'Imported Post').slice(0, 140);
    const periodDate = String(row.date || row.periodend || row.period_end || now.slice(0, 10)).slice(0, 10);
    snapshots.push({
      id: newId('anl'),
      workspaceId: input.workspaceId,
      platform: platformRaw,
      projectId: typeof row.projectid === 'string' && row.projectid ? row.projectid : null,
      publishJobId: null,
      externalPostId: typeof row.externalpostid === 'string' ? row.externalpostid : null,
      postTitle,
      periodStart: periodDate,
      periodEnd: periodDate,
      observedAt: now,
      provenance: 'MANUAL_IMPORT',
      sourceApi: `Manual Import (${input.sourceLabel.trim() || 'Creator Upload'})`,
      sourceDefinition: 'User-imported CSV/JSON snapshot. Not verified by official platform API.',
      freshness: 'MANUAL_IMPORT',
      metrics: {
        views: toNullableInt(row.views),
        impressions: toNullableInt(row.impressions),
        reach: toNullableInt(row.reach),
        likes: toNullableInt(row.likes),
        comments: toNullableInt(row.comments),
        shares: toNullableInt(row.shares),
        saves: toNullableInt(row.saves),
        followersDelta: toNullableInt(row.followersdelta ?? row.followers_delta),
        avgViewDurationSec: toNullableInt(row.avgviewdurationsec ?? row.avg_view_duration_sec),
      },
    });
  }

  if (snapshots.length === 0) {
    throw new Error('No valid rows found. Each row must specify platform (youtube, instagram, or tiktok).');
  }
  return snapshots;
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
  const unverifiedClaims = params.claims.filter((c) => c.verificationStatus === 'UNVERIFIED' || c.verificationStatus === 'DISPUTED');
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

import crypto from 'node:crypto';
import type { BackgroundJob } from '../../shared/domain';
import { logStructured } from '../middleware/security';
import {
  appendAuditEvent,
  appendNotification,
  loadState,
  saveState,
} from '../store/repository';
import { persistAnalyticsBatch } from './analyticsService';
import {
  claimNextRunnableJob,
  createBackgroundJobRecord,
  enqueueIdempotentJob,
  recoverInterruptedJobs,
  renewJobLease,
  transitionJobFailure,
  transitionJobSuccess,
} from './jobQueue';
import { getObjectStorageAdapter } from './objectStorage';
import {
  executeOfficialCommentReply,
  executeOfficialPlatformPublish,
  fetchOfficialPlatformAnalytics,
  fetchOfficialPlatformComments,
  type HttpTransport,
  refreshPlatformAccessToken,
  SocialAdapterError,
  validateOfficialPublishPreflight,
} from './socialAdapters';

export interface WorkerExecutionResult {
  executed: boolean;
  jobId: string | null;
  status: BackgroundJob['status'] | null;
  summary: string;
}

const DEFAULT_WORKER_ID = `wrk_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;

/**
 * Executes a single claimed durable background job (JOB-01).
 * Handles:
 * - OFFICIAL_PUBLISH (streaming/chunked upload, preflight re-check, honest terminal states)
 * - ANALYTICS_SYNC (real per-platform fetch -> immutable raw batch + normalized metric facts)
 * - COMMENTS_SYNC (real YouTube/Instagram fetch, TikTok unsupported)
 * - COMMENT_REPLY (real YouTube/Instagram reply -> marks REPLIED ONLY on providerReplyId)
 * - TOKEN_REFRESH (refreshes encrypted tokens at rest)
 * - MEDIA_PURGE (deletes physical media objects after workspace or asset deletion)
 */
export async function executeNextBackgroundJob(options: {
  workerId?: string;
  targetJobId?: string;
  transport?: HttpTransport;
  nowMs?: number;
  leaseSeconds?: number;
} = {}): Promise<WorkerExecutionResult> {
  const workerId = options.workerId || DEFAULT_WORKER_ID;
  const state = loadState();
  const job = claimNextRunnableJob(state.backgroundJobs, workerId, {
    nowMs: options.nowMs,
    leaseSeconds: options.leaseSeconds ?? 120,
    targetJobId: options.targetJobId,
  });

  if (!job) {
    return { executed: false, jobId: null, status: null, summary: 'No due runnable background jobs.' };
  }
  saveState(state);

  const checkCancelled = (): boolean => {
    const current = state.backgroundJobs.find((j) => j.id === job.id);
    return !current || current.status === 'CANCEL_REQUESTED' || current.status === 'CANCELLED';
  };

  try {
    // Abort immediately if workspace was deleted (except for MEDIA_PURGE cleanup!)
    if (job.type !== 'MEDIA_PURGE') {
      const wsExists = state.workspaces.some((w) => w.id === job.workspaceId);
      if (!wsExists) {
        job.status = 'CANCELLED';
        job.completedAt = new Date().toISOString();
        job.leaseOwner = null;
        job.leaseExpiresAt = null;
        job.resultSummary = 'Cancelled automatically because workspace was deleted.';
        saveState(state);
        return { executed: true, jobId: job.id, status: 'CANCELLED', summary: job.resultSummary };
      }
    }

    if (checkCancelled()) {
      job.status = 'CANCELLED';
      job.completedAt = new Date().toISOString();
      job.leaseOwner = null;
      job.leaseExpiresAt = null;
      job.resultSummary = 'Cancelled prior to execution.';
      saveState(state);
      return { executed: true, jobId: job.id, status: 'CANCELLED', summary: job.resultSummary };
    }

    let summary = '';

    if (job.type === 'OFFICIAL_PUBLISH') {
      const pubJob = state.publishJobs.find(
        (j) => j.id === job.entityId && j.workspaceId === job.workspaceId
      );
      if (!pubJob) {
        throw new SocialAdapterError('PUBLISH_JOB_NOT_FOUND', 'Target publish job not found.', 404, false);
      }

      // Re-run full preflight right before hitting external API (PUBLISH-01, PUBLISH-02)
      const preflight = validateOfficialPublishPreflight({
        state,
        workspaceId: job.workspaceId,
        job: pubJob,
      });

      pubJob.status = 'UPLOADING_API';
      pubJob.updatedAt = new Date().toISOString();
      saveState(state);

      let publicMediaUrl =
        typeof job.payload.publicMediaUrl === 'string' && job.payload.publicMediaUrl
          ? job.payload.publicMediaUrl
          : undefined;
      if (!publicMediaUrl && pubJob.platform === 'instagram') {
        const signed = await getObjectStorageAdapter().getSignedDownloadUrl({
          assetId: preflight.asset.id,
          workspaceId: job.workspaceId,
          userId: job.createdBy,
          storageRelPath: preflight.asset.storageRelPath,
          disposition: 'inline',
          ttlSeconds: 900,
        });
        if (signed.url.startsWith('https://') || signed.url.startsWith('http://')) {
          publicMediaUrl = signed.url;
        } else {
          const baseOrigin = (
            process.env.APP_URL ||
            (typeof job.payload.requestOrigin === 'string' ? job.payload.requestOrigin : '')
          ).replace(/\/+$/, '');
          if (baseOrigin) {
            publicMediaUrl = `${baseOrigin}${signed.url}`;
          }
        }
      }

      const outcome = await executeOfficialPlatformPublish(
        {
          connection: preflight.connection,
          job: pubJob,
          variant: preflight.variant,
          asset: preflight.asset,
          videoFilePath: preflight.assetFilePath,
          publicMediaUrl,
          onResumableUriCreated: (uri) => {
            job.resumableUploadUri = uri;
            pubJob.resumableUploadUri = uri;
            saveState(state);
          },
          onHeartbeat: () => {
            renewJobLease(job, workerId, options.leaseSeconds ?? 120);
          },
        },
        options.transport
      );

      pubJob.status = outcome.finalStatus;
      pubJob.providerRequestId = outcome.providerRequestId;
      pubJob.providerMediaId = outcome.providerMediaId;
      pubJob.providerProcessingState = outcome.providerProcessingState;
      pubJob.providerErrorMessage = null;
      pubJob.userProvidedPublicUrl = outcome.publicUrl;
      pubJob.userProvidedPublishedAt = outcome.publishedAt;
      pubJob.confirmedAt = outcome.finalStatus === 'PUBLISHED_API' ? outcome.publishedAt : null;
      pubJob.confirmedBy = job.createdBy;
      pubJob.confirmationProvenance =
        outcome.finalStatus === 'PUBLISHED_API' ? 'OFFICIAL_API_CONFIRMED' : null;
      pubJob.updatedAt = new Date().toISOString();

      summary = `${pubJob.platform} Official API publish reached ${outcome.finalStatus} (providerMediaId=${outcome.providerMediaId}).`;
      appendNotification(state, {
        workspaceId: job.workspaceId,
        level: 'SUCCESS',
        title: `${pubJob.platform.toUpperCase()} publish ${outcome.finalStatus}`,
        message: summary,
        actionUrl: '/publishing',
      });

      // Optional auto-cleanup of uploaded video file once all non-cancelled jobs for this asset finish
      const ws = state.workspaces.find((w) => w.id === job.workspaceId);
      if (ws?.defaults.autoDeleteAssetAfterPublish && outcome.finalStatus === 'PUBLISHED_API' && pubJob.assetId) {
        const linkedAsset = state.assets.find(
          (a) => a.id === pubJob.assetId && a.workspaceId === job.workspaceId && !a.deletedAt
        );
        const hasPendingSiblingJobs = state.publishJobs.some(
          (other) =>
            other.workspaceId === job.workspaceId &&
            other.assetId === pubJob.assetId &&
            other.id !== pubJob.id &&
            other.status !== 'PUBLISHED_API' &&
            other.status !== 'MANUALLY_PUBLISHED' &&
            other.status !== 'CANCELLED'
        );
        if (linkedAsset && !hasPendingSiblingJobs) {
          const deleted = await getObjectStorageAdapter().deleteObject(linkedAsset.storageRelPath);
          if (deleted) {
            linkedAsset.deletedAt = new Date().toISOString();
            appendAuditEvent(state, {
              workspaceId: job.workspaceId,
              actorId: job.createdBy,
              actorEmail: 'system-worker@creator-os.local',
              action: 'ASSET_AUTO_DELETED_AFTER_PUBLISH',
              entityType: 'asset',
              entityId: linkedAsset.id,
              summary: `Auto-deleted video file "${linkedAsset.originalName}" after all platforms finished publishing.`,
              metadata: { assetId: linkedAsset.id, publishJobId: pubJob.id },
            });
          }
        }
      }
    } else if (job.type === 'ANALYTICS_SYNC') {
      const connection = state.socialConnections.find(
        (c) =>
          c.workspaceId === job.workspaceId &&
          c.platform === job.platform &&
          c.status === 'CONNECTED'
      );
      if (!connection) {
        throw new SocialAdapterError(
          'ACCOUNT_NOT_CONNECTED',
          `No active connected ${job.platform || 'social'} account available for analytics sync.`,
          403,
          false
        );
      }

      const fetched = await fetchOfficialPlatformAnalytics(
        {
          connection,
          workspaceId: job.workspaceId,
          periodStart: typeof job.payload.periodStart === 'string' ? job.payload.periodStart : undefined,
          periodEnd: typeof job.payload.periodEnd === 'string' ? job.payload.periodEnd : undefined,
        },
        options.transport
      );

      const ingested = persistAnalyticsBatch({
        state,
        workspaceId: job.workspaceId,
        platform: connection.platform,
        provenance: 'LIVE_OFFICIAL_API',
        sourceApi: fetched.sourceApi,
        sourceVersion: fetched.sourceVersion,
        importedBy: job.createdBy,
        rawPayload: fetched.rawPayload,
        snapshots: fetched.snapshots,
      });

      summary = `Synced ${connection.platform} via ${fetched.sourceApi}: ${ingested.snapshotsAdded.length} new snapshot(s), ${ingested.factsAdded.length} metric fact(s), ${ingested.deduplicatedCount} deduplicated.`;
    } else if (job.type === 'COMMENTS_SYNC') {
      const connection = state.socialConnections.find(
        (c) =>
          c.workspaceId === job.workspaceId &&
          c.platform === job.platform &&
          c.status === 'CONNECTED'
      );
      if (!connection) {
        throw new SocialAdapterError(
          'ACCOUNT_NOT_CONNECTED',
          `No connected ${job.platform || 'social'} account available for comments sync.`,
          403,
          false
        );
      }
      const synced = await fetchOfficialPlatformComments(
        { connection, workspaceId: job.workspaceId },
        options.transport
      );
      let added = 0;
      for (const cmt of synced) {
        const exists = state.comments.some(
          (c) =>
            c.workspaceId === job.workspaceId &&
            c.platform === cmt.platform &&
            c.sourceCommentId === cmt.sourceCommentId
        );
        if (!exists) {
          state.comments.unshift(cmt);
          added += 1;
        }
      }
      summary = `Synced ${synced.length} comment(s) from ${connection.platform} (${added} new).`;
    } else if (job.type === 'COMMENT_REPLY') {
      const comment = state.comments.find(
        (c) => c.id === job.entityId && c.workspaceId === job.workspaceId
      );
      if (!comment) {
        throw new SocialAdapterError('COMMENT_NOT_FOUND', 'Target comment not found.', 404, false);
      }
      const replyText = String(job.payload.replyText || comment.replyDraft || '').trim();
      if (!replyText) {
        throw new SocialAdapterError('EMPTY_REPLY', 'Reply text cannot be empty.', 400, false);
      }
      const connection = state.socialConnections.find(
        (c) => c.workspaceId === job.workspaceId && c.platform === comment.platform
      );
      if (!connection) {
        comment.status = 'FAILED';
        comment.replyErrorMessage = `No connected ${comment.platform} account available.`;
        throw new SocialAdapterError('ACCOUNT_NOT_CONNECTED', comment.replyErrorMessage, 403, false);
      }

      comment.status = 'SENDING';
      comment.replyJobId = job.id;
      comment.replyErrorMessage = null;
      saveState(state);

      try {
        const replyOutcome = await executeOfficialCommentReply(
          { connection, comment, replyText },
          options.transport
        );
        comment.status = 'REPLIED';
        comment.replyDraft = replyText;
        comment.repliedAt = replyOutcome.repliedAt;
        comment.providerReplyId = replyOutcome.providerReplyId;
        comment.replyErrorMessage = null;
        summary = `Confirmed ${comment.platform} reply sent (providerReplyId=${replyOutcome.providerReplyId}).`;
      } catch (err) {
        if (err instanceof SocialAdapterError && err.statusCode === 501) {
          comment.status = 'UNSUPPORTED';
        } else {
          comment.status = 'FAILED';
        }
        comment.replyErrorMessage = err instanceof Error ? err.message : 'Comment reply failed.';
        throw err;
      }
    } else if (job.type === 'TOKEN_REFRESH') {
      const connection = state.socialConnections.find(
        (c) => c.id === job.entityId && c.workspaceId === job.workspaceId
      );
      if (!connection) {
        throw new SocialAdapterError('CONNECTION_NOT_FOUND', 'Social connection not found.', 404, false);
      }
      try {
        const refreshed = await refreshPlatformAccessToken(connection, options.transport);
        connection.encryptedAccessToken = refreshed.encryptedAccessToken;
        connection.encryptedRefreshToken = refreshed.encryptedRefreshToken;
        connection.tokenExpiresAt = refreshed.tokenExpiresAt;
        connection.status = 'CONNECTED';
        connection.lastError = null;
        connection.lastVerifiedAt = new Date().toISOString();
        connection.updatedAt = connection.lastVerifiedAt;
        summary = `Refreshed OAuth access token for ${connection.platform} (${connection.accountHandle}).`;
      } catch (err) {
        connection.status = 'NEEDS_REAUTH';
        connection.lastError = err instanceof Error ? err.message : 'Token refresh failed.';
        connection.updatedAt = new Date().toISOString();
        throw err;
      }
    } else if (job.type === 'MEDIA_PURGE') {
      const adapter = getObjectStorageAdapter();
      const rawPaths = typeof job.payload.storagePathsJson === 'string'
        ? (JSON.parse(job.payload.storagePathsJson) as string[])
        : [];
      let deleted = 0;
      for (const relPath of rawPaths) {
        const ok = await adapter.deleteObject(relPath);
        if (ok) deleted += 1;
      }
      const tombstone = state.workspaceTombstones.find((t) => t.workspaceId === job.workspaceId);
      if (tombstone) {
        tombstone.purgedAssetCount += deleted;
      }
      summary = `Purged ${deleted}/${rawPaths.length} stored media object(s).`;
    } else {
      summary = `Processed ${job.type} job.`;
    }

    const succeeded = transitionJobSuccess(job, summary);
    Object.assign(job, succeeded);
    saveState(state);

    return { executed: true, jobId: job.id, status: job.status, summary };
  } catch (error) {
    const isAdapterErr = error instanceof SocialAdapterError;
    const code = isAdapterErr ? error.code : 'WORKER_EXECUTION_ERROR';
    const message = error instanceof Error ? error.message : 'Background job execution failed.';
    const retryable = isAdapterErr ? error.retryable : false;
    const retryAfterMs = isAdapterErr ? error.retryAfterMs : null;

    // Reflect permanent failure back to PublishJob if applicable
    if (job.type === 'OFFICIAL_PUBLISH' && job.entityId) {
      const pubJob = state.publishJobs.find(
        (j) => j.id === job.entityId && j.workspaceId === job.workspaceId
      );
      if (pubJob) {
        const nextAttempts = job.attempts + 1;
        const willRetry = retryable && nextAttempts < job.maxAttempts;
        pubJob.status = willRetry
          ? 'QUEUED_FOR_API'
          : code === 'ACCOUNT_NOT_CONNECTED' || code === 'TOKEN_REFRESH_FAILED'
            ? 'NEEDS_REAUTHORIZATION'
            : 'FAILED';
        pubJob.providerErrorMessage = message;
        pubJob.updatedAt = new Date().toISOString();
      }
    }

    const failed = transitionJobFailure(job, code, message, retryable, retryAfterMs);
    Object.assign(job, failed);

    if (job.type !== 'MEDIA_PURGE' && state.workspaces.some((w) => w.id === job.workspaceId)) {
      appendAuditEvent(state, {
        workspaceId: job.workspaceId,
        actorId: job.createdBy,
        actorEmail: 'worker@creator-os.internal',
        action: `JOB_${failed.status}`,
        entityType: 'background_job',
        entityId: job.id,
        summary: `${job.type} ${failed.status}: ${message}`,
        metadata: { code, attempts: failed.attempts, retryable },
      });
    }
    saveState(state);

    logStructured('warn', 'background_job_failed', {
      jobId: job.id,
      type: job.type,
      code,
      status: failed.status,
      attempts: failed.attempts,
    });

    return { executed: true, jobId: job.id, status: failed.status, summary: message };
  }
}

/**
 * Drains up to `maxJobs` due background jobs cleanly (used by local worker & tests).
 */
export async function drainDueBackgroundJobs(options: {
  maxJobs?: number;
  transport?: HttpTransport;
  nowMs?: number;
  workerId?: string;
} = {}): Promise<WorkerExecutionResult[]> {
  const maxJobs = options.maxJobs ?? 20;
  const results: WorkerExecutionResult[] = [];
  for (let i = 0; i < maxJobs; i++) {
    const res = await executeNextBackgroundJob({
      transport: options.transport,
      nowMs: options.nowMs,
      workerId: options.workerId,
    });
    if (!res.executed) break;
    results.push(res);
  }
  return results;
}

/**
 * Persistent due-job scheduler tick (JOB-01):
 * - Recovers any expired worker leases
 * - Scans persisted `SCHEDULED` publishJobs whose UTC `plannedDate <= now`
 *   - For `OFFICIAL_API` + `userConfirmedLivePublish`: transitions to `QUEUED_FOR_API` and enqueues idempotent `OFFICIAL_PUBLISH`
 *   - For `MANUAL_UPLOAD`: transitions to `READY_FOR_MANUAL_UPLOAD` and creates reminder notification
 * Never relies on volatile in-memory setTimeout timers.
 */
export async function runSchedulerTick(options: {
  nowMs?: number;
  executeDueJobs?: boolean;
  transport?: HttpTransport;
} = {}): Promise<{
  recoveredLeases: number;
  scheduledDispatched: number;
  executedJobs: WorkerExecutionResult[];
}> {
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const state = loadState();

  const recovered = recoverInterruptedJobs(state.backgroundJobs, nowMs);
  state.backgroundJobs = recovered.jobs;

  let scheduledDispatched = 0;
  for (const pubJob of state.publishJobs) {
    if (pubJob.status !== 'SCHEDULED' || !pubJob.plannedDate) continue;
    const dueAtMs = new Date(pubJob.plannedDate).getTime();
    if (!Number.isFinite(dueAtMs) || dueAtMs > nowMs) continue;

    if (pubJob.deliveryMode === 'OFFICIAL_API' && pubJob.userConfirmedLivePublish) {
      const candidate = createBackgroundJobRecord({
        workspaceId: pubJob.workspaceId,
        type: 'OFFICIAL_PUBLISH',
        platform: pubJob.platform,
        entityId: pubJob.id,
        idempotencyKey: pubJob.idempotencyKey || `scheduled_publish:${pubJob.id}:${pubJob.plannedDate}`,
        createdBy: pubJob.createdBy,
        payload: { publishJobId: pubJob.id, triggeredBy: 'scheduler' },
      });
      const { job: enqueued, deduplicated } = enqueueIdempotentJob(state.backgroundJobs, candidate);
      if (!deduplicated) {
        state.backgroundJobs.unshift(enqueued);
      }
      pubJob.status = 'QUEUED_FOR_API';
      pubJob.updatedAt = nowIso;
      scheduledDispatched += 1;
    } else if (pubJob.deliveryMode === 'MANUAL_UPLOAD') {
      pubJob.status = 'READY_FOR_MANUAL_UPLOAD';
      pubJob.updatedAt = nowIso;
      appendNotification(state, {
        workspaceId: pubJob.workspaceId,
        level: 'INFO',
        title: `Scheduled manual publish due (${pubJob.platform})`,
        message: `Planned publish slot (${pubJob.plannedDate}, ${pubJob.timezone}) is now ready for Manual Upload handoff.`,
        actionUrl: '/publishing',
      });
      scheduledDispatched += 1;
    }
  }

  if (recovered.recoveredCount > 0 || scheduledDispatched > 0) {
    saveState(state);
  }

  const executedJobs = options.executeDueJobs
    ? await drainDueBackgroundJobs({ nowMs, transport: options.transport })
    : [];

  return {
    recoveredLeases: recovered.recoveredCount,
    scheduledDispatched,
    executedJobs,
  };
}

export interface LocalWorkerHealth {
  running: boolean;
  tickInFlight: boolean;
  intervalMs: number;
  lastTickAt: string | null;
  lastError: string | null;
  totalTicks: number;
  totalExecutedJobs: number;
}

let localWorkerTimer: ReturnType<typeof setInterval> | null = null;
let localWorkerTickInFlight = false;
let localWorkerIntervalMs = 15_000;
let localWorkerLastTickAt: string | null = null;
let localWorkerLastError: string | null = null;
let localWorkerTotalTicks = 0;
let localWorkerTotalExecutedJobs = 0;

/**
 * Executes a single guarded local worker tick (v2.4 single-instance).
 * Guarantees two ticks can NEVER run concurrently inside the process.
 */
export async function runGuardedWorkerTick(options: {
  nowMs?: number;
  transport?: HttpTransport;
} = {}): Promise<{
  skippedConcurrent: boolean;
  recoveredLeases: number;
  scheduledDispatched: number;
  executedJobs: WorkerExecutionResult[];
}> {
  if (localWorkerTickInFlight) {
    return {
      skippedConcurrent: true,
      recoveredLeases: 0,
      scheduledDispatched: 0,
      executedJobs: [],
    };
  }
  localWorkerTickInFlight = true;
  try {
    const res = await runSchedulerTick({
      nowMs: options.nowMs,
      executeDueJobs: true,
      transport: options.transport,
    });
    localWorkerLastTickAt = new Date().toISOString();
    localWorkerLastError = null;
    localWorkerTotalTicks += 1;
    localWorkerTotalExecutedJobs += res.executedJobs.length;
    return {
      skippedConcurrent: false,
      ...res,
    };
  } catch (err) {
    localWorkerLastError = err instanceof Error ? err.message : 'Local worker tick failed.';
    logStructured('error', 'local_worker_tick_error', {
      message: localWorkerLastError,
    });
    throw err;
  } finally {
    localWorkerTickInFlight = false;
  }
}

/**
 * Starts the single guarded in-process local worker loop for personal single-instance deployment.
 * Recovers interrupted leases immediately and polls due/retry jobs on a fixed interval.
 */
export function startLocalWorkerLoop(options: {
  intervalMs?: number;
  transport?: HttpTransport;
} = {}): LocalWorkerHealth {
  if (localWorkerTimer) {
    return getLocalWorkerHealth();
  }
  const envInterval = Number(process.env.LOCAL_WORKER_INTERVAL_MS || '15000');
  localWorkerIntervalMs = Math.max(
    1000,
    options.intervalMs ?? (Number.isFinite(envInterval) && envInterval >= 1000 ? envInterval : 15_000)
  );

  // Run an initial recovery + due-job tick without blocking server listen()
  void runGuardedWorkerTick({ transport: options.transport }).catch(() => {
    // already logged inside runGuardedWorkerTick
  });

  localWorkerTimer = setInterval(() => {
    void runGuardedWorkerTick({ transport: options.transport }).catch(() => {
      // already logged inside runGuardedWorkerTick
    });
  }, localWorkerIntervalMs);
  localWorkerTimer.unref();

  return getLocalWorkerHealth();
}

export function stopLocalWorkerLoop(): void {
  if (localWorkerTimer) {
    clearInterval(localWorkerTimer);
    localWorkerTimer = null;
  }
}

export function getLocalWorkerHealth(): LocalWorkerHealth {
  return {
    running: localWorkerTimer !== null,
    tickInFlight: localWorkerTickInFlight,
    intervalMs: localWorkerIntervalMs,
    lastTickAt: localWorkerLastTickAt,
    lastError: localWorkerLastError,
    totalTicks: localWorkerTotalTicks,
    totalExecutedJobs: localWorkerTotalExecutedJobs,
  };
}

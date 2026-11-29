import type { BackgroundJob, BackgroundJobType, PlatformKey } from '../../shared/domain';
import { newId } from '../store/repository';

export interface RetryDecision {
  shouldRetry: boolean;
  nextStatus: 'RETRY_SCHEDULED' | 'DEAD_LETTER' | 'FAILED';
  delayMs: number;
}

/**
 * Computes exponential backoff with optional Retry-After override and bounded jitter.
 * Permanent errors (400/401/403/validation/audit) never retry indefinitely.
 */
export function computeRetryDecision(params: {
  attempts: number;
  maxAttempts: number;
  retryable: boolean;
  baseDelayMs?: number;
  jitterRatio?: number;
  retryAfterMs?: number | null;
}): RetryDecision {
  const base = params.baseDelayMs ?? 15_000;
  if (!params.retryable) {
    return { shouldRetry: false, nextStatus: 'FAILED', delayMs: 0 };
  }
  if (params.attempts >= params.maxAttempts) {
    return { shouldRetry: false, nextStatus: 'DEAD_LETTER', delayMs: 0 };
  }
  const exp = Math.min(30 * 60 * 1000, base * Math.pow(2, Math.max(0, params.attempts - 1)));
  const jitter = Math.round(exp * (params.jitterRatio ?? 0.15));
  const computed = exp + jitter;
  const delayMs =
    typeof params.retryAfterMs === 'number' && Number.isFinite(params.retryAfterMs) && params.retryAfterMs > 0
      ? Math.min(60 * 60 * 1000, Math.max(computed, params.retryAfterMs))
      : computed;
  return {
    shouldRetry: true,
    nextStatus: 'RETRY_SCHEDULED',
    delayMs,
  };
}

export function createBackgroundJobRecord(input: {
  workspaceId: string;
  type: BackgroundJobType;
  platform: PlatformKey | null;
  entityId: string | null;
  idempotencyKey: string;
  maxAttempts?: number;
  runAt?: string;
  payload?: Record<string, string | number | boolean | null>;
  createdBy: string;
}): BackgroundJob {
  const now = new Date().toISOString();
  return {
    id: newId('bgjob'),
    workspaceId: input.workspaceId,
    type: input.type,
    platform: input.platform,
    entityId: input.entityId,
    idempotencyKey: input.idempotencyKey,
    status: 'PENDING',
    attempts: 0,
    maxAttempts: input.maxAttempts ?? 4,
    nextRunAt: input.runAt || now,
    leaseOwner: null,
    leaseExpiresAt: null,
    heartbeatAt: null,
    cancelRequestedAt: null,
    resumableUploadUri: null,
    uploadedBytes: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    payload: input.payload || {},
    resultSummary: null,
    createdBy: input.createdBy,
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    completedAt: null,
  };
}

/**
 * Idempotent enqueue: returns existing active/succeeded job if the same workspace + idempotencyKey exists.
 */
export function enqueueIdempotentJob(
  existingJobs: BackgroundJob[],
  candidate: BackgroundJob
): { job: BackgroundJob; deduplicated: boolean } {
  const match = existingJobs.find(
    (j) =>
      j.workspaceId === candidate.workspaceId &&
      j.idempotencyKey === candidate.idempotencyKey &&
      j.status !== 'CANCELLED' &&
      j.status !== 'FAILED' &&
      j.status !== 'DEAD_LETTER'
  );
  if (match) {
    return { job: match, deduplicated: true };
  }
  return { job: candidate, deduplicated: false };
}

/**
 * Claims the next due runnable job (or one whose worker lease expired) for a specific workerId.
 */
export function claimNextRunnableJob(
  jobs: BackgroundJob[],
  workerId: string,
  options: { nowMs?: number; leaseSeconds?: number; targetJobId?: string } = {}
): BackgroundJob | null {
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const leaseSeconds = options.leaseSeconds ?? 120;
  const leaseExpiresAt = new Date(nowMs + leaseSeconds * 1000).toISOString();

  const due = jobs
    .filter((job) => {
      if (options.targetJobId && job.id !== options.targetJobId) return false;
      if (job.status === 'PENDING' || job.status === 'RETRY_SCHEDULED') {
        return new Date(job.nextRunAt).getTime() <= nowMs;
      }
      if (job.status === 'RUNNING' && job.leaseExpiresAt) {
        return new Date(job.leaseExpiresAt).getTime() <= nowMs;
      }
      return false;
    })
    .sort((a, b) => (a.nextRunAt < b.nextRunAt ? -1 : 1));

  if (due.length === 0) return null;
  const target = due[0];
  target.status = 'RUNNING';
  target.leaseOwner = workerId;
  target.leaseExpiresAt = leaseExpiresAt;
  target.heartbeatAt = nowIso;
  target.startedAt = target.startedAt || nowIso;
  target.updatedAt = nowIso;
  return target;
}

export function renewJobLease(
  job: BackgroundJob,
  workerId: string,
  leaseSeconds = 120
): boolean {
  if (job.status !== 'RUNNING' || job.leaseOwner !== workerId) {
    return false;
  }
  const now = Date.now();
  job.heartbeatAt = new Date(now).toISOString();
  job.leaseExpiresAt = new Date(now + leaseSeconds * 1000).toISOString();
  job.updatedAt = job.heartbeatAt;
  return true;
}

export function requestJobCancellation(job: BackgroundJob): BackgroundJob {
  const now = new Date().toISOString();
  if (job.status === 'PENDING' || job.status === 'RETRY_SCHEDULED') {
    job.status = 'CANCELLED';
    job.cancelRequestedAt = now;
    job.completedAt = now;
    job.leaseOwner = null;
    job.leaseExpiresAt = null;
    job.updatedAt = now;
    return job;
  }
  if (job.status === 'RUNNING') {
    job.status = 'CANCEL_REQUESTED';
    job.cancelRequestedAt = now;
    job.updatedAt = now;
    return job;
  }
  return job;
}

export function replayDeadLetterJob(job: BackgroundJob): BackgroundJob {
  if (job.status !== 'DEAD_LETTER' && job.status !== 'FAILED') {
    throw new Error(`Only DEAD_LETTER or FAILED jobs can be replayed (current status: ${job.status}).`);
  }
  const now = new Date().toISOString();
  job.status = 'PENDING';
  job.attempts = 0;
  job.nextRunAt = now;
  job.leaseOwner = null;
  job.leaseExpiresAt = null;
  job.lastErrorCode = null;
  job.lastErrorMessage = null;
  job.completedAt = null;
  job.updatedAt = now;
  return job;
}

/**
 * Recovers any in-flight RUNNING jobs left behind after an unexpected server restart/crash
 * or whose worker lease has expired.
 */
export function recoverInterruptedJobs(
  jobs: BackgroundJob[],
  nowMs = Date.now()
): {
  jobs: BackgroundJob[];
  recoveredCount: number;
} {
  const nowIso = new Date(nowMs).toISOString();
  let recoveredCount = 0;
  const updated = jobs.map((job) => {
    if (job.status === 'CANCEL_REQUESTED') {
      recoveredCount += 1;
      return {
        ...job,
        status: 'CANCELLED' as const,
        leaseOwner: null,
        leaseExpiresAt: null,
        completedAt: nowIso,
        updatedAt: nowIso,
      };
    }
    const leaseExpired =
      !job.leaseExpiresAt || new Date(job.leaseExpiresAt).getTime() <= nowMs;
    if (job.status === 'RUNNING' && leaseExpired) {
      recoveredCount += 1;
      const decision = computeRetryDecision({
        attempts: job.attempts + 1,
        maxAttempts: job.maxAttempts,
        retryable: true,
        baseDelayMs: 5000,
        jitterRatio: 0,
      });
      return {
        ...job,
        status: decision.nextStatus,
        attempts: job.attempts + 1,
        leaseOwner: null,
        leaseExpiresAt: null,
        nextRunAt: new Date(nowMs + decision.delayMs).toISOString(),
        lastErrorCode: 'WORKER_RESTART_RECOVERY',
        lastErrorMessage: 'Job lease expired or was interrupted during restart and was re-queued automatically.',
        updatedAt: nowIso,
      };
    }
    return job;
  });
  return { jobs: updated, recoveredCount };
}

export function transitionJobFailure(
  job: BackgroundJob,
  errorCode: string,
  errorMessage: string,
  retryable: boolean,
  retryAfterMs?: number | null
): BackgroundJob {
  const now = new Date().toISOString();
  const attempts = job.attempts + 1;
  const decision = computeRetryDecision({
    attempts,
    maxAttempts: job.maxAttempts,
    retryable,
    retryAfterMs,
  });
  return {
    ...job,
    attempts,
    status: decision.nextStatus,
    leaseOwner: null,
    leaseExpiresAt: null,
    nextRunAt: decision.shouldRetry ? new Date(Date.now() + decision.delayMs).toISOString() : job.nextRunAt,
    lastErrorCode: errorCode,
    lastErrorMessage: errorMessage,
    updatedAt: now,
    completedAt: decision.shouldRetry ? null : now,
  };
}

export function transitionJobSuccess(job: BackgroundJob, resultSummary: string): BackgroundJob {
  const now = new Date().toISOString();
  return {
    ...job,
    attempts: Math.max(1, job.attempts + 1),
    status: 'SUCCEEDED',
    leaseOwner: null,
    leaseExpiresAt: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    resultSummary,
    updatedAt: now,
    completedAt: now,
  };
}

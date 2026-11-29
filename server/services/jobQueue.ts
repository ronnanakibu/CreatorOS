import type { BackgroundJob, BackgroundJobType, PlatformKey } from '../../shared/domain';
import { newId } from '../store/repository';

export interface RetryDecision {
  shouldRetry: boolean;
  nextStatus: 'RETRY_SCHEDULED' | 'DEAD_LETTER' | 'FAILED';
  delayMs: number;
}

/**
 * Computes exponential backoff with deterministic/bounded jitter.
 * Permanent errors (400/401/403/validation/audit) never retry indefinitely.
 */
export function computeRetryDecision(params: {
  attempts: number;
  maxAttempts: number;
  retryable: boolean;
  baseDelayMs?: number;
  jitterRatio?: number;
}): RetryDecision {
  const base = params.baseDelayMs ?? 15000;
  if (!params.retryable) {
    return { shouldRetry: false, nextStatus: 'FAILED', delayMs: 0 };
  }
  if (params.attempts >= params.maxAttempts) {
    return { shouldRetry: false, nextStatus: 'DEAD_LETTER', delayMs: 0 };
  }
  const exp = Math.min(30 * 60 * 1000, base * Math.pow(2, Math.max(0, params.attempts - 1)));
  const jitter = Math.round(exp * (params.jitterRatio ?? 0.15));
  return {
    shouldRetry: true,
    nextStatus: 'RETRY_SCHEDULED',
    delayMs: exp + jitter,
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
 * Recovers any in-flight RUNNING jobs left behind after an unexpected server restart/crash.
 */
export function recoverInterruptedJobs(jobs: BackgroundJob[]): {
  jobs: BackgroundJob[];
  recoveredCount: number;
} {
  const now = new Date().toISOString();
  let recoveredCount = 0;
  const updated = jobs.map((job) => {
    if (job.status === 'RUNNING') {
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
        nextRunAt: new Date(Date.now() + decision.delayMs).toISOString(),
        lastErrorCode: 'WORKER_RESTART_RECOVERY',
        lastErrorMessage: 'Job was in-flight during server restart and was re-queued automatically.',
        updatedAt: now,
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
  retryable: boolean
): BackgroundJob {
  const now = new Date().toISOString();
  const attempts = job.attempts + 1;
  const decision = computeRetryDecision({
    attempts,
    maxAttempts: job.maxAttempts,
    retryable,
  });
  return {
    ...job,
    attempts,
    status: decision.nextStatus,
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
    lastErrorCode: null,
    lastErrorMessage: null,
    resultSummary,
    updatedAt: now,
    completedAt: now,
  };
}

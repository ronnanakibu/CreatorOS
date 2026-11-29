import crypto from 'node:crypto';
import type { BackgroundJob } from '../../shared/domain';
import { logStructured } from '../middleware/security';
import { getPublicAppBaseUrl } from './socialCapabilities';

export interface TaskDispatchResult {
  dispatched: boolean;
  mode: 'cloud_tasks' | 'local';
  taskName: string | null;
  detail: string;
}

export interface TaskDispatcherHealth {
  mode: 'cloud_tasks' | 'local';
  ready: boolean;
  status: 'READY' | 'NOT_PROVISIONED';
  detail: string;
}

/**
 * Verifies authentication on internal Cloud Tasks / Cloud Scheduler dispatch endpoints.
 */
export function verifyWorkerDispatchAuth(headers: Record<string, string | string[] | undefined>): boolean {
  const secret = process.env.WORKER_DISPATCH_SECRET?.trim();
  const presented = String(headers['x-worker-dispatch-secret'] || '').trim();
  if (secret && presented) {
    const a = Buffer.from(presented);
    const b = Buffer.from(secret);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return true;
    }
  }
  // In non-production tests/dev when no secret is set, allow explicit local internal dispatch header
  if (!secret && process.env.NODE_ENV !== 'production' && presented === 'local-dev-worker') {
    return true;
  }
  return false;
}

export function getTaskDispatcherHealth(env: NodeJS.ProcessEnv = process.env): TaskDispatcherHealth {
  const rawMode = (env.WORKER_DISPATCH_MODE || 'local').trim().toLowerCase();
  const mode = rawMode === 'cloud_tasks' ? 'cloud_tasks' : 'local';

  if (mode === 'local') {
    return {
      mode: 'local',
      ready: true,
      status: 'READY',
      detail: 'Durable in-process local worker loop active (personal single-instance mode).',
    };
  }

  if (env.NODE_ENV === 'production' && env.ALLOW_DEFERRED_CLOUD_DRIVERS !== 'true') {
    return {
      mode: 'cloud_tasks',
      ready: false,
      status: 'NOT_PROVISIONED',
      detail:
        'WORKER_DISPATCH_MODE=cloud_tasks is deferred and disabled in personal single-instance production mode. Use WORKER_DISPATCH_MODE=local.',
    };
  }

  const queuePath = env.CLOUD_TASKS_QUEUE_PATH?.trim();
  const oidcSa = env.CLOUD_TASKS_OIDC_SERVICE_ACCOUNT?.trim();
  if (!queuePath || !oidcSa) {
    return {
      mode: 'cloud_tasks',
      ready: false,
      status: 'NOT_PROVISIONED',
      detail: 'WORKER_DISPATCH_MODE=cloud_tasks requires CLOUD_TASKS_QUEUE_PATH and CLOUD_TASKS_OIDC_SERVICE_ACCOUNT.',
    };
  }

  return {
    mode: 'cloud_tasks',
    ready: true,
    status: 'READY',
    detail: `Google Cloud Tasks HTTP dispatch configured for ${queuePath}.`,
  };
}

/**
 * Dispatches a durable background job either via Google Cloud Tasks (production)
 * or via an explicit local worker callback (dev/test) (JOB-01).
 */
export async function dispatchBackgroundJob(
  job: BackgroundJob,
  options: {
    onLocalExecute?: (jobId: string) => Promise<void>;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<TaskDispatchResult> {
  const mode = (process.env.WORKER_DISPATCH_MODE || 'local').trim().toLowerCase() === 'cloud_tasks'
    ? 'cloud_tasks'
    : 'local';

  if (mode === 'cloud_tasks') {
    if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEFERRED_CLOUD_DRIVERS !== 'true') {
      throw new Error(
        'UNSUPPORTED_WORKER_MODE: WORKER_DISPATCH_MODE=cloud_tasks is deferred and disabled in personal single-instance production mode. Use WORKER_DISPATCH_MODE=local.'
      );
    }
    const queuePath = process.env.CLOUD_TASKS_QUEUE_PATH?.trim();
    const oidcServiceAccount = process.env.CLOUD_TASKS_OIDC_SERVICE_ACCOUNT?.trim();
    if (!queuePath || !oidcServiceAccount) {
      logStructured('warn', 'cloud_tasks_not_provisioned', { jobId: job.id });
      return {
        dispatched: false,
        mode: 'cloud_tasks',
        taskName: null,
        detail: 'Cloud Tasks queue not provisioned; job remains persisted in queue until worker polls.',
      };
    }

    const fetchFn = options.fetchImpl || fetch;
    const targetUrl = `${getPublicAppBaseUrl()}/api/v1/internal/worker/dispatch`;
    const bodyBase64 = Buffer.from(JSON.stringify({ jobId: job.id }), 'utf8').toString('base64');
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (process.env.WORKER_DISPATCH_SECRET) {
      headers['X-Worker-Dispatch-Secret'] = process.env.WORKER_DISPATCH_SECRET;
    }

    // Acquire GCP metadata access token when running on Cloud Run
    const tokenResp = await fetchFn(
      'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      { headers: { 'Metadata-Flavor': 'Google' } }
    );
    if (!tokenResp.ok) {
      throw new Error(`Unable to obtain Cloud Tasks access token (HTTP ${tokenResp.status}).`);
    }
    const tokenJson = (await tokenResp.json()) as { access_token?: string };

    const scheduleSeconds = Math.floor(new Date(job.nextRunAt).getTime() / 1000);
    const taskResp = await fetchFn(
      `https://cloudtasks.googleapis.com/v2/${queuePath}/tasks`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenJson.access_token || ''}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          task: {
            scheduleTime: { seconds: scheduleSeconds },
            httpRequest: {
              httpMethod: 'POST',
              url: targetUrl,
              headers,
              body: bodyBase64,
              oidcToken: {
                serviceAccountEmail: oidcServiceAccount,
                audience: targetUrl,
              },
            },
          },
        }),
      }
    );
    if (!taskResp.ok) {
      const errText = await taskResp.text().catch(() => '');
      throw new Error(`Cloud Tasks enqueue failed (HTTP ${taskResp.status}): ${errText.slice(0, 200)}`);
    }
    const created = (await taskResp.json()) as { name?: string };
    return {
      dispatched: true,
      mode: 'cloud_tasks',
      taskName: created.name || null,
      detail: 'Dispatched to Google Cloud Tasks.',
    };
  }

  // Local durable async dispatch (non-blocking relative to HTTP response)
  if (options.onLocalExecute && process.env.DISABLE_AUTO_LOCAL_WORKER !== 'true') {
    const delayMs = Math.max(0, new Date(job.nextRunAt).getTime() - Date.now());
    if (delayMs === 0) {
      setImmediate(() => {
        options.onLocalExecute?.(job.id).catch((err) => {
          logStructured('error', 'local_worker_dispatch_error', {
            jobId: job.id,
            message: err instanceof Error ? err.message : 'unknown',
          });
        });
      });
    }
  }

  return {
    dispatched: true,
    mode: 'local',
    taskName: `local:${job.id}`,
    detail: 'Queued for durable local worker execution.',
  };
}

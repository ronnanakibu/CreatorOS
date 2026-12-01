import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { resolveTrustProxySetting, validateProductionConfig } from './server/auth/security';
import {
  corsAllowlistMiddleware,
  createRateLimiter,
  logStructured,
  redactUrlForLog,
  securityHeadersMiddleware,
} from './server/middleware/security';
import { createApiRouter, getReadinessReport } from './server/routes/api';
import { createOAuthCallbackRouter } from './server/routes/v22Routes';
import { getAIProviderStatus } from './server/services/aiBoundary';
import type { HttpTransport } from './server/services/socialAdapters';
import { startLocalWorkerLoop, stopLocalWorkerLoop } from './server/services/workerEngine';
import {
  acquireDataDirProcessLock,
  closePersistenceConnections,
  loadState,
  releaseDataDirProcessLock,
} from './server/store/repository';

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';
export const APP_VERSION = '2.4.0-personal';

/**
 * Express 4 compatible SPA fallback matcher excluding /api/* and /auth/callback* (EXPRESS-01).
 */
const SPA_FALLBACK_REGEX = /^\/(?!api(?:\/|$)|auth\/callback(?:\/|$)).*/;

export async function createServerApp(
  options: { httpTransport?: HttpTransport; skipProductionConfigCheck?: boolean; skipVite?: boolean } = {}
): Promise<express.Express> {
  if (!options.skipProductionConfigCheck) {
    const configValidation = validateProductionConfig(process.env);
    for (const warning of configValidation.warnings) {
      logStructured('warn', 'config_warning', { message: warning });
    }
    if (!configValidation.valid) {
      logStructured('error', 'invalid_production_config', {
        errors: configValidation.errors,
      });
      throw new Error(`Invalid production configuration: ${configValidation.errors.join(' ')}`);
    }
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', resolveTrustProxySetting(process.env));

  // Trigger startup schema migration & in-flight background job recovery cleanly (fail-closed on corrupt/missing store)
  const initialState = loadState();
  logStructured('info', 'server_state_loaded', {
    version: APP_VERSION,
    schemaVersion: initialState.schemaVersion,
    workspaces: initialState.workspaces.length,
    backgroundJobs: initialState.backgroundJobs.length,
    persistenceDriver: (process.env.PERSISTENCE_DRIVER || 'json').toLowerCase(),
    objectStorageDriver: (process.env.OBJECT_STORAGE_DRIVER || 'local').toLowerCase(),
    workerDispatchMode: (process.env.WORKER_DISPATCH_MODE || 'local').toLowerCase(),
  });

  app.use(securityHeadersMiddleware);
  app.use(corsAllowlistMiddleware);
  app.use(express.json({ limit: '4mb' }));

  // Redacted structured request access logging (SEC-07 — never logs OAuth codes, states, or signed tokens)
  app.use((req, res, next) => {
    const started = Date.now();
    res.on('finish', () => {
      if (process.env.NODE_ENV === 'test') return;
      logStructured('info', 'http_request', {
        method: req.method,
        path: redactUrlForLog(req.originalUrl || req.url),
        status: res.statusCode,
        durationMs: Date.now() - started,
      });
    });
    next();
  });

  const handleHealth = (_req: express.Request, res: express.Response) => {
    res.json({
      status: 'ok',
      version: APP_VERSION,
      mode: 'MANUAL_FIRST',
      deploymentMode: 'PERSONAL_SINGLE_INSTANCE',
      aiProvider: getAIProviderStatus().status,
      timestamp: new Date().toISOString(),
    });
  };

  const handleReady = async (_req: express.Request, res: express.Response) => {
    const report = await getReadinessReport();
    return res.status(report.ready ? 200 : 503).json(report);
  };

  // Root /health, /healthz, /ready, /readyz probes
  app.get(['/health', '/healthz'], handleHealth);
  app.get(['/ready', '/readyz'], handleReady);

  // Route-specific abuse-protection rate limiters (SEC-06 / v2.4 hardened auth endpoints)
  app.use(
    '/api/v1/auth/login',
    createRateLimiter({ windowMs: 60 * 1000, maxRequests: 15, keyPrefix: 'auth_login' })
  );
  app.use(
    '/api/v1/auth/register',
    createRateLimiter({ windowMs: 60 * 1000, maxRequests: 10, keyPrefix: 'auth_register' })
  );
  app.use(
    '/api/v1/auth/demo',
    createRateLimiter({ windowMs: 60 * 1000, maxRequests: 15, keyPrefix: 'auth_demo' })
  );
  app.use(
    '/api/v1/auth',
    createRateLimiter({ windowMs: 60 * 1000, maxRequests: 60, keyPrefix: 'auth' })
  );
  app.use(
    '/auth/callback',
    createRateLimiter({ windowMs: 60 * 1000, maxRequests: 30, keyPrefix: 'oauth_callback' })
  );
  app.use(
    '/api/v1/workspaces/:workspaceId/assets/upload',
    createRateLimiter({ windowMs: 60 * 1000, maxRequests: 25, keyPrefix: 'asset_upload' })
  );
  app.use(
    '/api/v1/workspaces/:workspaceId/analytics/import',
    createRateLimiter({ windowMs: 60 * 1000, maxRequests: 25, keyPrefix: 'analytics_import' })
  );
  app.use(
    '/api/v1/workspaces/:workspaceId/projects/:projectId/variants/:platform/ai-suggest',
    createRateLimiter({ windowMs: 60 * 1000, maxRequests: 20, keyPrefix: 'ai_suggest' })
  );
  app.use(
    '/api/v1/workspaces/:workspaceId/publishing/:jobId/execute-official',
    createRateLimiter({ windowMs: 60 * 1000, maxRequests: 20, keyPrefix: 'official_publish' })
  );
  app.use(
    '/api/v1/workspaces/:workspaceId/comments/:commentId/reply',
    createRateLimiter({ windowMs: 60 * 1000, maxRequests: 25, keyPrefix: 'comment_reply' })
  );

  // Public OAuth callback routes for popup flow (exact path + trailing slash)
  app.use(createOAuthCallbackRouter({ httpTransport: options.httpTransport }));

  // Mount versioned Creator OS API
  app.use('/api/v1', createApiRouter({ httpTransport: options.httpTransport }));

  // 404 for unknown API paths
  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: {
        code: 'API_NOT_FOUND',
        message: 'Requested API endpoint does not exist.',
      },
    });
  });

  if (isProduction) {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get(SPA_FALLBACK_REGEX, (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else if (process.env.NODE_ENV !== 'test' && !options.skipVite) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.locals.viteDevServer = true;
    app.use(vite.middlewares);

    // Express 4 SPA fallback for client routes
    app.get(SPA_FALLBACK_REGEX, async (req, res, next) => {
      try {
        const indexPath = path.resolve(process.cwd(), 'index.html');
        let html = fs.readFileSync(indexPath, 'utf8');
        html = await vite.transformIndexHtml(req.originalUrl, html);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
      } catch (err) {
        next(err);
      }
    });
  }

  return app;
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isDirectRun) {
  let lockAcquired = false;
  try {
    acquireDataDirProcessLock();
    lockAcquired = true;
  } catch (err) {
    logStructured('error', 'data_dir_lock_failed', { error: (err as Error).message });
    process.exit(1);
  }

  createServerApp()
    .then((app) => {
      const server = app.listen(PORT, '0.0.0.0', () => {
        if (process.env.DISABLE_AUTO_LOCAL_WORKER !== 'true') {
          startLocalWorkerLoop();
        }
        logStructured('info', 'server_listening', {
          port: PORT,
          env: isProduction ? 'production' : 'development',
          version: APP_VERSION,
          deploymentMode: 'PERSONAL_SINGLE_INSTANCE',
        });
      });

      let shuttingDown = false;
      const gracefulShutdown = (signal: string) => {
        if (shuttingDown) return;
        shuttingDown = true;
        logStructured('info', 'server_shutting_down', { signal });
        stopLocalWorkerLoop();
        server.close(() => {
          closePersistenceConnections();
          if (lockAcquired) {
            releaseDataDirProcessLock();
          }
          logStructured('info', 'server_shutdown_complete', { signal });
          process.exit(0);
        });
        // Force exit fallback if open keep-alive sockets stall shutdown beyond 10s
        setTimeout(() => {
          closePersistenceConnections();
          if (lockAcquired) {
            releaseDataDirProcessLock();
          }
          process.exit(0);
        }, 10_000).unref();
      };

      process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
      process.on('SIGINT', () => gracefulShutdown('SIGINT'));
      process.on('exit', () => {
        stopLocalWorkerLoop();
        closePersistenceConnections();
        if (lockAcquired) {
          releaseDataDirProcessLock();
        }
      });
    })
    .catch((err) => {
      stopLocalWorkerLoop();
      closePersistenceConnections();
      if (lockAcquired) {
        releaseDataDirProcessLock();
      }
      logStructured('error', 'server_startup_failed', { error: (err as Error).message });
      process.exit(1);
    });
}

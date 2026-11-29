import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {
  corsAllowlistMiddleware,
  createRateLimiter,
  logStructured,
  securityHeadersMiddleware,
} from './server/middleware/security';
import { createApiRouter } from './server/routes/api';
import { createOAuthCallbackRouter } from './server/routes/v22Routes';
import type { HttpTransport } from './server/services/socialAdapters';
import { loadState } from './server/store/repository';

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

export async function createServerApp(
  options: { httpTransport?: HttpTransport } = {}
): Promise<express.Express> {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Trigger startup schema migration & in-flight background job recovery cleanly
  const initialState = loadState();
  logStructured('info', 'server_state_loaded', {
    schemaVersion: initialState.schemaVersion,
    workspaces: initialState.workspaces.length,
    backgroundJobs: initialState.backgroundJobs.length,
  });

  app.use(securityHeadersMiddleware);
  app.use(corsAllowlistMiddleware);
  app.use(express.json({ limit: '4mb' }));

  // Rate-limit authentication endpoints to prevent brute-force credential stuffing
  app.use(
    '/api/v1/auth',
    createRateLimiter({
      windowMs: 60 * 1000,
      maxRequests: 40,
      keyPrefix: 'auth',
    })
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
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else if (process.env.NODE_ENV !== 'test') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);

    // SPA fallback for client routes
    app.get('/{*splat}', async (req, res, next) => {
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
  createServerApp()
    .then((app) => {
      app.listen(PORT, '0.0.0.0', () => {
        logStructured('info', 'server_listening', {
          port: PORT,
          env: isProduction ? 'production' : 'development',
          version: '2.2.0-rc',
        });
      });
    })
    .catch((err) => {
      logStructured('error', 'server_startup_failed', { error: (err as Error).message });
      process.exit(1);
    });
}

import { createServer, type Server } from 'http';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { checkDatabaseHealth } from '../config/database';
import { checkRedisHealth } from '../config/redis';

export type WorkerHealthState = {
  initialized: boolean;
  workersStarted: boolean;
  queues: string[];
  startedAt: string;
  lastError?: string;
};

/**
 * Minimal HTTP listener for Azure App Service health checks.
 * Does not mount the Express API or Socket.IO.
 */
export function startWorkerHealthServer(state: WorkerHealthState): Server {
  const server = createServer(async (req, res) => {
    const url = req.url?.split('?')[0] ?? '/';

    if (req.method !== 'GET') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: { code: 'METHOD_NOT_ALLOWED' } }));
      return;
    }

    const meta = {
      role: 'worker',
      version: env().DEPLOYMENT_VERSION || process.env.GITHUB_SHA || undefined,
      env: env().NODE_ENV,
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
    };

    if (url === '/live' || url === '/health/live') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, data: { live: true, ...meta } }));
      return;
    }

    if (url === '/health' || url === '/ready' || url === '/health/ready') {
      const initOk = state.initialized && state.workersStarted && !state.lastError;
      const [db, redis] = initOk
        ? await Promise.all([checkDatabaseHealth(), checkRedisHealth()])
        : [false, false];
      const ready = initOk && db && redis;
      const statusCode = ready ? 200 : 503;
      res.writeHead(statusCode, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          success: ready,
          data: {
            status: ready ? 'ok' : 'unhealthy',
            ready,
            initialized: state.initialized,
            workersStarted: state.workersStarted,
            queues: state.queues,
            checks: { database: db, redis },
            // Never expose connection strings or secrets
            error: state.lastError ? 'initialization_failed' : undefined,
            ...meta,
          },
        }),
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: { code: 'NOT_FOUND' } }));
  });

  const port = env().PORT;
  server.listen(port, '0.0.0.0', () => {
    logger.info({ port, host: '0.0.0.0' }, 'Worker health HTTP server listening');
  });

  return server;
}

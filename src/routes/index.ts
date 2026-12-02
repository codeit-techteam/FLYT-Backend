import { Router } from 'express';
import { authRouter } from '../modules/auth/auth.routes';
import { customersRouter } from '../modules/customers/customers.routes';
import { pilotsRouter, pilotOffersRouter } from '../modules/pilots/pilots.routes';
import { pilotCompatRouter } from '../modules/pilots/pilot-compat.routes';
import { bookingsRouter } from '../modules/bookings/bookings.routes';
import { tripsRouter } from '../modules/trips/trips.routes';
import { paymentsRouter } from '../modules/payments/payments.routes';
import { adminRouter } from '../modules/admin/admin.routes';
import { safetyRouter } from '../modules/safety/safety.routes';
import {
  adminSafetyAssistanceRouter,
  adminSafetyOperatorsRouter,
  safetyAssistanceRouter,
} from '../modules/safety-assistance/safety-assistance.routes';
import {
  adminSosRouter,
  pilotSosResponderRouter,
  sosRouter,
} from '../modules/sos/sos.routes';
import { sosPublicRouter } from '../modules/sos/sos-public.routes';
import { serviceCategoriesRouter } from '../modules/service-categories/service-categories.routes';
import { serviceCategoriesAdminRouter } from '../modules/service-categories/service-categories.admin.routes';
import {
  heatmapAdminRouter,
  heatmapPilotCompatRouter,
  heatmapRouter,
} from '../modules/heatmap/heatmap.routes';
import { pricingAdminRouter, pricingRouter } from '../modules/pricing/pricing.routes';
import { mapsRouter } from '../modules/maps/maps.routes';
import { devicesRouter } from '../modules/devices/devices.routes';
import { serviceAreasAdminRouter } from '../modules/service-areas/service-areas.routes';
import { devStorageRouter, storageRouter } from '../modules/storage/storage.routes';
import { getStorageProvider, type StorageHealthResult } from '../infrastructure/storage';
import { env } from '../config/env';
import { checkDatabaseHealth } from '../config/database';
import { checkRedisHealth } from '../config/redis';
import { checkQueueHealth } from '../infrastructure/queues/health';

export const apiRouter = Router();

apiRouter.use('/auth', authRouter);
apiRouter.use('/maps', mapsRouter);
apiRouter.use('/devices', devicesRouter);

/** Public booking-window policy for Customer/Pilot clients (no secrets). */
apiRouter.get('/schedule-policy', async (_req, res, next) => {
  try {
    const { getScheduleSettings } = await import('../modules/scheduling/schedule-settings.service');
    const s = await getScheduleSettings();
    res.json({
      success: true,
      data: {
        enabled: s.enabled,
        minLeadMinutes: s.minLeadMinutes,
        maxHoursAhead: s.maxHoursAhead,
        freeCancelMinutes: s.freeCancelMinutes,
        lateCancelFee: s.lateCancelFee,
        maxReschedules: s.maxReschedules,
        rescheduleCutoffMinutes: s.rescheduleCutoffMinutes,
        arrivalBufferMinutes: s.arrivalBufferMinutes,
        reminderMinutes: s.reminderMinutes,
        slotMinutes: 15,
      },
    });
  } catch (error) {
    next(error);
  }
});
apiRouter.use('/storage', storageRouter);
apiRouter.use('/dev', devStorageRouter);
apiRouter.use('/customers', customersRouter);
apiRouter.use('/pilots', pilotsRouter);
apiRouter.use('/pilot', pilotOffersRouter);
apiRouter.use('/pilot', pilotCompatRouter);
apiRouter.use('/pilot', heatmapPilotCompatRouter);
apiRouter.use('/pilot/sos-responder', pilotSosResponderRouter);
apiRouter.use('/rides', bookingsRouter);
apiRouter.use('/rides', tripsRouter);
apiRouter.use('/payments', paymentsRouter);
apiRouter.use('/pricing', pricingRouter);
apiRouter.use('/admin', adminRouter);
apiRouter.use('/admin/service-areas', serviceAreasAdminRouter);
apiRouter.use('/admin/safety-assistance', adminSafetyAssistanceRouter);
apiRouter.use('/admin/safety-operators', adminSafetyOperatorsRouter);
apiRouter.use('/admin/sos', adminSosRouter);
apiRouter.use('/admin/heatmap', heatmapAdminRouter);
apiRouter.use('/admin/pricing', pricingAdminRouter);
apiRouter.use('/heatmap', heatmapRouter);
apiRouter.use('/safety', safetyRouter);
apiRouter.use('/safety-assistance', safetyAssistanceRouter);
apiRouter.use('/sos', sosRouter);
apiRouter.use('/public/sos', sosPublicRouter);
apiRouter.use('/service-categories', serviceCategoriesRouter);
apiRouter.use('/admin/service-categories', serviceCategoriesAdminRouter);

export const healthRouter = Router();

function deploymentMeta() {
  return {
    role: env().APP_ROLE || 'api',
    version: env().DEPLOYMENT_VERSION || process.env.GITHUB_SHA || undefined,
    env: env().NODE_ENV,
  };
}

async function checkStorageHealth(): Promise<StorageHealthResult> {
  try {
    // Bound the check so a misconfigured/unreachable Azure endpoint can't hang /health.
    return await Promise.race([
      getStorageProvider().checkHealth(),
      new Promise<StorageHealthResult>((resolve) =>
        setTimeout(() => resolve({ ok: false, error: 'HealthCheckTimeout:3000ms' }), 3000),
      ),
    ]);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.name : 'UnknownError' };
  }
}

async function readinessPayload() {
  const [db, redis, queues, storage] = await Promise.all([
    checkDatabaseHealth(),
    checkRedisHealth(),
    checkQueueHealth(),
    checkStorageHealth(),
  ]);
  const ready = Boolean(db && redis);
  return { ready, db, redis, queues, storage };
}

healthRouter.get('/health', async (_req, res) => {
  const { ready, db, redis, queues, storage } = await readinessPayload();
  const queuesOk = queues.rideQueue && queues.notificationQueue;
  const status = ready ? (queuesOk && storage.ok ? 'ok' : 'degraded') : 'unhealthy';
  res.status(ready ? 200 : 503).json({
    success: true,
    data: {
      status,
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
      ...deploymentMeta(),
      checks: {
        database: db,
        redis,
        storage: storage.ok,
        // Machine-readable failure detail (error class + Azure code only, no
        // secrets) so storage outages are diagnosable from /health directly.
        ...(storage.ok ? {} : { storageError: storage.error ?? 'UnknownError' }),
        queues: {
          ride: queues.rideQueue,
          notification: queues.notificationQueue,
          scheduledDispatchRecovery: queues.scheduledDispatchRecoveryJob,
          counts: queues.counts,
        },
      },
    },
  });
});

async function readyHandler(_req: import('express').Request, res: import('express').Response) {
  const { ready, db, redis, queues, storage } = await readinessPayload();
  if (!ready) {
    res.status(503).json({
      success: false,
      error: { code: 'NOT_READY', message: 'Dependencies not ready' },
      data: { database: db, redis, storage: storage.ok, queues: queues.rideQueue, ...deploymentMeta() },
    });
    return;
  }
  res.json({
    success: true,
    data: {
      ready: true,
      storage: storage.ok,
      ...deploymentMeta(),
      queues: {
        ride: queues.rideQueue,
        notification: queues.notificationQueue,
        scheduledDispatchRecovery: queues.scheduledDispatchRecoveryJob,
      },
    },
  });
}

function liveHandler(_req: import('express').Request, res: import('express').Response) {
  res.json({
    success: true,
    data: { live: true, ...deploymentMeta() },
  });
}

/**
 * Service root — safe public metadata only (no secrets, hosts, or stack info).
 * Keeps `GET /` from falling through to the 404 handler on Azure / uptime checks.
 */
healthRouter.get('/', (_req, res) => {
  res.json({
    success: true,
    data: {
      service: 'FLYT API',
      environment: env().NODE_ENV,
      status: 'ok',
      health: '/health',
      apiBase: '/api/v1',
      timestamp: new Date().toISOString(),
    },
  });
});

healthRouter.get('/ready', readyHandler);
healthRouter.get('/live', liveHandler);
/** Azure App Service Health Check path aliases */
healthRouter.get('/health/ready', readyHandler);
healthRouter.get('/health/live', liveHandler);

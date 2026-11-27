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
import {
  heatmapAdminRouter,
  heatmapPilotCompatRouter,
  heatmapRouter,
} from '../modules/heatmap/heatmap.routes';
import { pricingAdminRouter, pricingRouter } from '../modules/pricing/pricing.routes';
import { mapsRouter } from '../modules/maps/maps.routes';
import { devicesRouter } from '../modules/devices/devices.routes';
import { serviceAreasAdminRouter } from '../modules/service-areas/service-areas.routes';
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

export const healthRouter = Router();

healthRouter.get('/health', async (_req, res) => {
  const [db, redis, queues] = await Promise.all([
    checkDatabaseHealth(),
    checkRedisHealth(),
    checkQueueHealth(),
  ]);
  const queuesOk = queues.rideQueue && queues.notificationQueue;
  const status = db && redis ? (queuesOk ? 'ok' : 'degraded') : 'unhealthy';
  res.status(db && redis ? 200 : 503).json({
    success: true,
    data: {
      status,
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
      checks: {
        database: db,
        redis,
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

healthRouter.get('/ready', async (_req, res) => {
  const [db, redis, queues] = await Promise.all([
    checkDatabaseHealth(),
    checkRedisHealth(),
    checkQueueHealth(),
  ]);
  if (!db || !redis) {
    res.status(503).json({
      success: false,
      error: { code: 'NOT_READY', message: 'Dependencies not ready' },
      data: { database: db, redis, queues: queues.rideQueue },
    });
    return;
  }
  res.json({
    success: true,
    data: {
      ready: true,
      queues: {
        ride: queues.rideQueue,
        notification: queues.notificationQueue,
        scheduledDispatchRecovery: queues.scheduledDispatchRecoveryJob,
      },
    },
  });
});

healthRouter.get('/live', (_req, res) => {
  res.json({ success: true, data: { live: true } });
});

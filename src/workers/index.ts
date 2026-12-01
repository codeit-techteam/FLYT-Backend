import { Worker } from 'bullmq';
import type { Server } from 'http';
import { loadEnv, env } from '../config/env';
import { connectDatabase, disconnectDatabase } from '../config/database';
import { connectRedis, disconnectRedis } from '../config/redis';
import { logger } from '../config/logger';
import { getBullConnection, withBullPrefix } from '../infrastructure/queues/connection';
import {
  RIDE_QUEUE,
  ensureRideSearchTimeoutJob,
  ensureScheduledDispatchRecoveryJob,
  ensureImmediateDispatchRecoveryJob,
  ensureLocationCleanupJob,
} from '../infrastructure/queues/ride.queue';
import {
  recoverDueScheduledDispatches,
  startScheduledDispatch,
} from '../modules/scheduling/scheduled-dispatch.service';
import { PAYMENT_QUEUE } from '../infrastructure/queues/payment.queue';
import { NOTIFICATION_QUEUE } from '../infrastructure/queues/notification.queue';
import { SOS_QUEUE } from '../infrastructure/queues/sos.queue';
import {
  HEATMAP_QUEUE,
  ensureHeatmapRepeatableJobs,
} from '../infrastructure/queues/heatmap.queue';
import {
  SURGE_QUEUE,
  ensureSurgeRepeatableJobs,
} from '../infrastructure/queues/surge.queue';
import { dispatchService } from '../modules/dispatch/dispatch.service';
import { paymentsService } from '../modules/payments/payments.service';
import { sosNotificationService } from '../modules/sos/sos-notification.service';
import { sosDispatchService } from '../modules/sos/sos-dispatch.service';
import { sosCompensationService } from '../modules/sos/sos-compensation.service';
import { heatmapAggregationService } from '../modules/heatmap/services/heatmap-aggregation.service';
import { heatmapBroadcastService } from '../modules/heatmap/services/heatmap-broadcast.service';
import { ensureHeatmapCityRecords, listHeatmapCityIds } from '../modules/heatmap/heatmap-cities';
import { HEATMAP_DEFAULT_CITY_ID } from '../modules/heatmap/heatmap.constants';
import { surgeWorkerService } from '../modules/pricing/services/surge-worker.service';
import { prisma } from '../config/database';
import { getPushProvider } from '../infrastructure/notifications';
import { emitAdminRealtime, emitRoomRealtime } from '../config/realtime';
import { recordSosEvent } from '../modules/sos/sos.audit';
import { getSosConfig } from '../modules/sos/sos.config';
import { startWorkerHealthServer, type WorkerHealthState } from './health-server';

const REGISTERED_QUEUES = [
  RIDE_QUEUE,
  PAYMENT_QUEUE,
  NOTIFICATION_QUEUE,
  SOS_QUEUE,
  HEATMAP_QUEUE,
  SURGE_QUEUE,
] as const;

async function main(): Promise<void> {
  const config = loadEnv();

  if (config.APP_ROLE && config.APP_ROLE !== 'worker') {
    throw new Error(
      `APP_ROLE=${config.APP_ROLE} is not valid for the worker entrypoint (expected worker or unset)`,
    );
  }

  const healthState: WorkerHealthState = {
    initialized: false,
    workersStarted: false,
    queues: [...REGISTERED_QUEUES],
    startedAt: new Date().toISOString(),
  };

  // Bind Azure PORT immediately so platform probes do not kill a slow boot.
  let healthServer: Server | null = startWorkerHealthServer(healthState);

  try {
    await connectDatabase();
    await connectRedis();

    const connection = getBullConnection();
    const concurrency = env().WORKER_CONCURRENCY;

    const rideWorker = new Worker(
      RIDE_QUEUE,
      async (job) => {
        if (job.name === 'offer-expiry') {
          await dispatchService.expireOffer(job.data.offerId as string);
        } else if (job.name === 'dispatch-retry') {
          await dispatchService.startDispatch(job.data.rideId as string);
        } else if (job.name === 'scheduled-dispatch') {
          await startScheduledDispatch(job.data.rideId as string);
        } else if (job.name === 'schedule-reminder') {
          const { sendScheduledReminder } = await import(
            '../modules/scheduling/scheduled-reminders.service'
          );
          await sendScheduledReminder({
            rideId: job.data.rideId as string,
            customerId: job.data.customerId as string,
            minutesBefore: Number(job.data.minutesBefore),
            scheduledPickupAt: job.data.scheduledPickupAt as string,
          });
        } else if (job.name === 'scheduled-dispatch-recovery') {
          const n = await recoverDueScheduledDispatches();
          if (n > 0) logger.info({ count: n }, 'Recovered due scheduled dispatches');
        } else if (job.name === 'immediate-dispatch-recovery') {
          const n = await dispatchService.recoverStuckDispatches();
          if (n > 0) logger.info({ count: n }, 'Recovered stuck immediate dispatches');
        } else if (job.name === 'search-timeout') {
          const n = await dispatchService.expireStaleSearches();
          if (n > 0) logger.info({ count: n }, 'Expired stale ride searches');
        } else if (job.name === 'cleanup-locations') {
          const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
          await prisma.pilotLocationHistory.deleteMany({
            where: { recordedAt: { lt: cutoff } },
          });
        }
      },
      withBullPrefix({ connection, concurrency }),
    );

    const paymentWorker = new Worker(
      PAYMENT_QUEUE,
      async (job) => {
        if (job.name === 'webhook-process') {
          await paymentsService.processWebhookEvent(job.data.eventId as string);
        }
      },
      withBullPrefix({ connection, concurrency }),
    );

    const notificationWorker = new Worker(
      NOTIFICATION_QUEUE,
      async (job) => {
        if (job.name === 'push') {
          const userId = job.data.userId as string;
          const tokens = await prisma.deviceToken.findMany({
            where: { userId, isActive: true },
          });
          if (!tokens.length) {
            logger.info(
              { event: 'PUSH_NO_TOKENS', userId, jobId: job.id },
              'Push skipped — no active device tokens',
            );
            return;
          }
          logger.info(
            {
              event: 'PUSH_PROVIDER_SEND',
              userId,
              jobId: job.id,
              tokenCount: tokens.length,
              title: job.data.title,
            },
            'Sending push to provider',
          );
          const result = await getPushProvider().sendToTokens(
            tokens.map((t) => t.token),
            {
              title: job.data.title as string,
              body: job.data.body as string,
              data: job.data.data as Record<string, string> | undefined,
            },
          );
          const invalid = (result as { invalidTokens?: string[] }).invalidTokens ?? [];
          if (invalid.length) {
            await prisma.deviceToken.updateMany({
              where: { token: { in: invalid } },
              data: { isActive: false },
            });
            logger.info(
              { event: 'PUSH_TOKENS_DEACTIVATED', count: invalid.length, userId },
              'Deactivated invalid FCM tokens',
            );
          }
          logger.info(
            {
              event: 'PUSH_PROVIDER_ACCEPTED',
              userId,
              jobId: job.id,
              successCount: result.successCount,
              failedCount: tokens.length - result.successCount,
            },
            'Push provider result',
          );
        }
      },
      withBullPrefix({ connection, concurrency }),
    );

    const sosWorker = new Worker(
      SOS_QUEUE,
      async (job) => {
        const incidentId = job.data.incidentId as string;
        switch (job.name) {
          case 'notify-contacts':
            await sosNotificationService.notifyEmergencyContacts(incidentId);
            break;
          case 'notify-admin':
            await sosNotificationService.notifyAdmin(incidentId, {
              responderConflict: Boolean(job.data.responderConflict),
            });
            break;
          case 'search-responders':
          case 'expand-radius':
            await sosDispatchService.searchAndOffer(
              incidentId,
              Number(job.data.stage ?? 0),
            );
            break;
          case 'expire-offers':
            await sosDispatchService.expireOffers(
              incidentId,
              Number(job.data.stage ?? 0),
              (job.data.offerIds as string[]) ?? [],
            );
            break;
          case 'stale-location-check': {
            const incident = await prisma.sOSIncident.findUnique({ where: { id: incidentId } });
            if (!incident || incident.resolvedAt || incident.closedAt) break;
            const cfg = await getSosConfig();
            const lastAt = incident.lastLocationAt?.getTime() ?? 0;
            if (Date.now() - lastAt > cfg.staleLocationSeconds * 1000) {
              await prisma.sOSIncident.update({
                where: { id: incidentId },
                data: { locationStale: true },
              });
              await recordSosEvent({
                incidentId,
                eventType: 'LOCATION_STALE',
                actorRole: 'SYSTEM',
              });
              emitAdminRealtime('admin:sos:location', {
                incidentId,
                stale: true,
                lastLocationAt: incident.lastLocationAt?.toISOString() ?? null,
              });
              emitRoomRealtime(`sos:incident:${incidentId}`, 'sos:location', {
                incidentId,
                stale: true,
              });
            }
            break;
          }
          case 'cooldown-expiry':
            await sosCompensationService.expireCooldowns();
            break;
          case 'notify-retry':
            if (job.data.kind === 'contacts') {
              await sosNotificationService.notifyEmergencyContacts(incidentId);
            } else if (job.data.kind === 'admin') {
              await sosNotificationService.notifyAdmin(incidentId);
            }
            break;
          default:
            logger.warn({ name: job.name }, 'Unknown SOS job');
        }
      },
      withBullPrefix({ connection, concurrency }),
    );

    const heatmapWorker = new Worker(
      HEATMAP_QUEUE,
      async (job) => {
        const cityIds: string[] = job.data?.cityId
          ? [String(job.data.cityId)]
          : await listHeatmapCityIds();
        switch (job.name) {
          case 'aggregate-dirty':
            await heatmapAggregationService.processDirtyCities(cityIds);
            break;
          case 'persist-snapshots':
            for (const cityId of cityIds) {
              await heatmapAggregationService.persistSnapshots(cityId);
            }
            break;
          case 'flush-broadcast':
            await heatmapBroadcastService.flush();
            break;
          case 'recover':
            await import('../modules/heatmap/services/heatmap.service').then(({ heatmapService }) =>
              heatmapService.recover(cityIds[0] ?? HEATMAP_DEFAULT_CITY_ID),
            );
            break;
          default:
            logger.warn({ name: job.name }, 'Unknown heatmap job');
        }
      },
      withBullPrefix({ connection, concurrency }),
    );

    const surgeWorker = new Worker(
      SURGE_QUEUE,
      async (job) => {
        const cityId = (job.data?.cityId as string | undefined) ?? 'hyderabad';
        switch (job.name) {
          case 'recalculate-dirty':
            await surgeWorkerService.processDirtyCity(cityId);
            break;
          case 'persist-snapshots':
            await surgeWorkerService.persistRecentSnapshots(cityId);
            break;
          case 'expire-quotes':
            await surgeWorkerService.expireQuotes();
            break;
          case 'activate-policies':
            await surgeWorkerService.activateScheduledPolicies();
            break;
          default:
            logger.warn({ name: job.name }, 'Unknown surge pricing job');
        }
      },
      withBullPrefix({ connection, concurrency }),
    );

    await ensureHeatmapCityRecords();
    await ensureHeatmapRepeatableJobs();
    await ensureSurgeRepeatableJobs();
    await ensureRideSearchTimeoutJob();
    await ensureScheduledDispatchRecoveryJob();
    await ensureImmediateDispatchRecoveryJob();
    await ensureLocationCleanupJob();

    // Eager recovery on boot — do not wait for the first 30s tick after a Redis flush.
    try {
      const n = await recoverDueScheduledDispatches();
      if (n > 0) {
        logger.info({ count: n }, 'Startup scheduled-dispatch recovery completed');
      }
    } catch (err) {
      logger.error({ err }, 'Startup scheduled-dispatch recovery failed');
    }

    try {
      const n = await dispatchService.recoverStuckDispatches();
      if (n > 0) {
        logger.info({ count: n }, 'Startup immediate-dispatch recovery completed');
      }
    } catch (err) {
      logger.error({ err }, 'Startup immediate-dispatch recovery failed');
    }

    const workers = [
      rideWorker,
      paymentWorker,
      notificationWorker,
      sosWorker,
      heatmapWorker,
      surgeWorker,
    ];

    for (const worker of workers) {
      worker.on('failed', (job, err) => {
        logger.error(
          { jobId: job?.id, name: job?.name, queue: worker.name, err: err.message },
          'Worker job failed',
        );
      });
      worker.on('completed', (job) => {
        logger.debug({ jobId: job.id, name: job.name, queue: worker.name }, 'Worker job completed');
      });
      worker.on('error', (err) => {
        logger.error({ err: err.message, queue: worker.name }, 'Worker connection error');
      });
    }

    healthState.initialized = true;
    healthState.workersStarted = true;

    logger.info(
      {
        role: env().APP_ROLE ?? 'worker',
        version: env().DEPLOYMENT_VERSION || undefined,
        concurrency,
        queues: REGISTERED_QUEUES,
        env: env().NODE_ENV,
      },
      'FLYT background workers started',
    );

    let shuttingDown = false;
    const shutdown = async (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      logger.info({ signal }, 'Shutting down workers...');
      const forceExit = setTimeout(() => {
        logger.error('Forced worker shutdown after timeout');
        process.exit(1);
      }, 20_000);
      forceExit.unref();

      // Close workers first so in-flight jobs can finish / be returned to the queue.
      await Promise.all(workers.map((w) => w.close()));

      await new Promise<void>((resolve) => {
        if (!healthServer) {
          resolve();
          return;
        }
        healthServer.close(() => resolve());
        healthServer = null;
      });

      await disconnectRedis();
      await disconnectDatabase();
      logger.info('Worker shutdown complete');
      process.exit(0);
    };

    process.on('SIGINT', () => void shutdown('SIGINT'));
    process.on('SIGTERM', () => void shutdown('SIGTERM'));
  } catch (err) {
    healthState.lastError = err instanceof Error ? err.message : 'startup_failed';
    healthState.initialized = false;
    healthState.workersStarted = false;
    logger.error({ err }, 'Worker failed to start');
    // Keep health server up briefly so Azure sees unhealthy readiness, then exit.
    setTimeout(() => process.exit(1), 5_000).unref();
  }
}

main().catch((err) => {
  logger.error({ err }, 'Worker failed to start');
  process.exit(1);
});

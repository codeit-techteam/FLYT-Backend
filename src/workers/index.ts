import { Worker } from 'bullmq';
import { loadEnv } from '../config/env';
import { connectDatabase, disconnectDatabase } from '../config/database';
import { connectRedis, disconnectRedis } from '../config/redis';
import { logger } from '../config/logger';
import { getBullConnection } from '../infrastructure/queues/connection';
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
import { getSocketGateway } from '../config/socket';
import { recordSosEvent } from '../modules/sos/sos.audit';
import { getSosConfig } from '../modules/sos/sos.config';

async function main(): Promise<void> {
  loadEnv();
  await connectDatabase();
  await connectRedis();

  const connection = getBullConnection();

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
    { connection },
  );

  const paymentWorker = new Worker(
    PAYMENT_QUEUE,
    async (job) => {
      if (job.name === 'webhook-process') {
        await paymentsService.processWebhookEvent(job.data.eventId as string);
      }
    },
    { connection },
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
    { connection },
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
            getSocketGateway()?.emitToAdmin('admin:sos:location', {
              incidentId,
              stale: true,
              lastLocationAt: incident.lastLocationAt?.toISOString() ?? null,
            });
            getSocketGateway()?.emitToRoom(`sos:incident:${incidentId}`, 'sos:location', {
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
    { connection },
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
    { connection },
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
    { connection },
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

  for (const worker of [
    rideWorker,
    paymentWorker,
    notificationWorker,
    sosWorker,
    heatmapWorker,
    surgeWorker,
  ]) {
    worker.on('failed', (job, err) => {
      logger.error({ jobId: job?.id, name: job?.name, err }, 'Worker job failed');
    });
    worker.on('completed', (job) => {
      logger.debug({ jobId: job.id, name: job.name }, 'Worker job completed');
    });
  }

  logger.info('FLYT background workers started');

  const shutdown = async () => {
    logger.info('Shutting down workers...');
    await Promise.all([
      rideWorker.close(),
      paymentWorker.close(),
      notificationWorker.close(),
      sosWorker.close(),
      heatmapWorker.close(),
      surgeWorker.close(),
    ]);
    await disconnectRedis();
    await disconnectDatabase();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  logger.error({ err }, 'Worker failed to start');
  process.exit(1);
});

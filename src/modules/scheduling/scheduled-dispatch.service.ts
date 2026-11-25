import { RideStatus, RideType } from '@prisma/client';
import { prisma } from '../../config/database';
import { logger } from '../../config/logger';
import { RideEventType } from '../../common/constants/ride-events';
import { canTransition } from '../../common/constants/ride';
import { getSocketGateway } from '../../config/socket';
import {
  cancelScheduledDispatch,
  enqueueScheduledDispatch,
  getRideQueue,
  scheduledDispatchJobId,
} from '../../infrastructure/queues/ride.queue';
import { enqueuePush } from '../../infrastructure/queues/notification.queue';
import { dispatchService } from '../dispatch/dispatch.service';

/**
 * Starts matching for a scheduled ride when the lead-time window opens.
 * Idempotent: safe if the delayed job and recovery sweeper both fire.
 */
export async function startScheduledDispatch(rideId: string): Promise<void> {
  const ride = await prisma.ride.findUnique({ where: { id: rideId } });
  if (!ride) {
    logger.warn({ rideId }, 'scheduled-dispatch: ride not found');
    return;
  }
  if (ride.rideType !== RideType.SCHEDULED) {
    logger.info({ rideId, rideType: ride.rideType }, 'scheduled-dispatch: not a scheduled ride');
    return;
  }
  if (ride.status === RideStatus.CANCELLED || ride.status === RideStatus.EXPIRED) {
    return;
  }
  if (ride.status !== RideStatus.SCHEDULED) {
    // Already past SCHEDULED — dispatch may already be running.
    if (
      ride.status === RideStatus.SEARCHING ||
      ride.status === RideStatus.REQUESTED ||
      ride.status === RideStatus.OFFERED
    ) {
      await dispatchService.startDispatch(rideId).catch((err) => {
        logger.error({ err, rideId }, 'scheduled-dispatch: resume failed');
      });
    }
    return;
  }

  if (!canTransition(RideStatus.SCHEDULED, RideStatus.SEARCHING)) {
    return;
  }

  const updated = await prisma.$transaction(async (tx) => {
    const current = await tx.ride.findUnique({ where: { id: rideId } });
    if (!current || current.status !== RideStatus.SCHEDULED) return null;

    const next = await tx.ride.update({
      where: { id: rideId },
      data: {
        status: RideStatus.SEARCHING,
        dispatchStartedAt: new Date(),
        statusVersion: { increment: 1 },
      },
    });

    await tx.rideEvent.create({
      data: {
        rideId,
        type: RideEventType.SCHEDULED_DISPATCH_STARTED,
        actorType: 'system',
        fromStatus: RideStatus.SCHEDULED,
        toStatus: RideStatus.SEARCHING,
        payload: {
          scheduledPickupAt: current.scheduledPickupAt?.toISOString() ?? null,
          scheduledDispatchAt: current.scheduledDispatchAt?.toISOString() ?? null,
        },
      },
    });

    return next;
  });

  if (!updated) return;

  getSocketGateway()?.emitToCustomer(updated.customerId, 'customer:scheduled:dispatch_started', {
    rideId,
    status: RideStatus.SEARCHING,
    scheduledPickupAt: updated.scheduledPickupAt?.toISOString() ?? null,
  });
  getSocketGateway()?.emitToCustomer(updated.customerId, 'customer:ride:status', {
    rideId,
    status: RideStatus.SEARCHING,
    statusVersion: updated.statusVersion,
  });

  void enqueuePush({
    userId: updated.customerId,
    title: 'SCHEDULED RIDE',
    body: 'We are finding a Pilot for your scheduled ride.',
    data: { type: 'scheduled_dispatch_started', rideId },
    idempotencyKey: `scheduled:dispatch_started:${rideId}`,
  }).catch(() => undefined);

  logger.info(
    {
      event: 'SCHEDULED_DISPATCH_STARTED',
      rideId,
      scheduledPickupAt: updated.scheduledPickupAt?.toISOString(),
    },
    'Scheduled dispatch started',
  );

  await dispatchService.startDispatch(rideId);
}

/**
 * Recover due jobs, rehydrate missing future jobs, remove stale cancelled jobs.
 * Safe to run on a timer and at worker startup — never blindly dispatches everything.
 */
export async function recoverDueScheduledDispatches(): Promise<number> {
  const now = new Date();
  let recovered = 0;

  // 1) Due: lead time passed, still SCHEDULED — enqueue immediate dispatch.
  const due = await prisma.ride.findMany({
    where: {
      rideType: RideType.SCHEDULED,
      status: RideStatus.SCHEDULED,
      scheduledDispatchAt: { lte: now },
      dispatchStartedAt: null,
    },
    select: {
      id: true,
      scheduledDispatchAt: true,
      scheduledPickupAt: true,
      customerId: true,
    },
    take: 50,
  });

  for (const ride of due) {
    // Late past pickup: flag for ops rather than silent mass-dispatch storms.
    if (ride.scheduledPickupAt && ride.scheduledPickupAt.getTime() < now.getTime() - 15 * 60_000) {
      logger.warn(
        {
          event: 'SCHEDULED_DISPATCH_OVERDUE',
          rideId: ride.id,
          scheduledPickupAt: ride.scheduledPickupAt.toISOString(),
        },
        'Scheduled ride past pickup without dispatch — recovering carefully',
      );
    }
    await enqueueScheduledDispatch(ride.id, new Date());
    recovered += 1;
  }

  // 2) Future SCHEDULED rides: ensure delayed job exists with correct fire time.
  const upcoming = await prisma.ride.findMany({
    where: {
      rideType: RideType.SCHEDULED,
      status: RideStatus.SCHEDULED,
      scheduledDispatchAt: { gt: now },
      dispatchStartedAt: null,
    },
    select: { id: true, scheduledDispatchAt: true },
    take: 100,
  });

  const queue = getRideQueue();
  for (const ride of upcoming) {
    if (!ride.scheduledDispatchAt) continue;
    const jobId = scheduledDispatchJobId(ride.id);
    const existing = await queue.getJob(jobId);
    if (!existing) {
      await enqueueScheduledDispatch(ride.id, ride.scheduledDispatchAt);
      recovered += 1;
      logger.info(
        { event: 'SCHEDULED_DISPATCH_REHYDRATED', rideId: ride.id },
        'Rehydrated missing scheduled dispatch job',
      );
      continue;
    }
    // Correct fire time if reschedule left a stale delay (best-effort).
    const state = await existing.getState();
    if (state === 'delayed' || state === 'waiting') {
      const desiredDelay = Math.max(0, ride.scheduledDispatchAt.getTime() - Date.now());
      const currentDelay = typeof existing.opts.delay === 'number' ? existing.opts.delay : 0;
      if (Math.abs(currentDelay - desiredDelay) > 60_000) {
        await enqueueScheduledDispatch(ride.id, ride.scheduledDispatchAt);
        recovered += 1;
      }
    }
  }

  // 3) Remove dispatch jobs for cancelled/expired scheduled rides (stale cleanup).
  const staleIds = await prisma.ride.findMany({
    where: {
      rideType: RideType.SCHEDULED,
      status: { in: [RideStatus.CANCELLED, RideStatus.EXPIRED, RideStatus.COMPLETED] },
      updatedAt: { gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) },
    },
    select: { id: true },
    take: 50,
  });
  for (const ride of staleIds) {
    await cancelScheduledDispatch(ride.id);
  }

  if (recovered > 0) {
    logger.info({ count: recovered }, 'Recovered scheduled dispatches');
  }
  return recovered;
}

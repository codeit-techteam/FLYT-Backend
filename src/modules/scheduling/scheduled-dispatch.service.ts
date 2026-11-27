import { RideOfferStatus, RideStatus, RideType } from '@prisma/client';
import { prisma } from '../../config/database';
import { logger } from '../../config/logger';
import { RideEventType } from '../../common/constants/ride-events';
import { canTransition } from '../../common/constants/ride';
import { emitRealtime } from '../../config/realtime';
import {
  cancelScheduledDispatch,
  enqueueScheduledDispatch,
  getRideQueue,
  scheduledDispatchJobId,
} from '../../infrastructure/queues/ride.queue';
import { enqueueCustomerPush } from '../../infrastructure/queues/notification.queue';
import { dispatchService } from '../dispatch/dispatch.service';
import { isWithinScheduledSearchWindow } from './scheduled-search-window';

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
    // Already past SCHEDULED — resume / reopen as needed.
    if (
      !ride.pilotId &&
      isWithinScheduledSearchWindow(ride) &&
      (ride.status === RideStatus.NO_PILOT_FOUND || ride.status === RideStatus.OFFERED)
    ) {
      await dispatchService.reopenScheduledSearch(rideId, 'scheduled_job_resume');
    }
    const current = await prisma.ride.findUnique({
      where: { id: rideId },
      select: { status: true },
    });
    if (
      current &&
      (current.status === RideStatus.SEARCHING || current.status === RideStatus.REQUESTED)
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

  // CAS on status=SCHEDULED so a concurrent customer cancel cannot be overwritten
  // CANCELLED → SEARCHING (updateMany count must be 1).
  const updated = await prisma.$transaction(async (tx) => {
    const current = await tx.ride.findUnique({ where: { id: rideId } });
    if (!current || current.status !== RideStatus.SCHEDULED) return null;

    const switched = await tx.ride.updateMany({
      where: { id: rideId, status: RideStatus.SCHEDULED },
      data: {
        status: RideStatus.SEARCHING,
        dispatchStartedAt: new Date(),
        statusVersion: { increment: 1 },
      },
    });
    if (switched.count !== 1) return null;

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

    return tx.ride.findUniqueOrThrow({ where: { id: rideId } });
  });

  if (!updated) return;

  emitRealtime(
    { customerId: updated.customerId, rideId },
    'customer:scheduled:dispatch_started',
    {
      rideId,
      status: RideStatus.SEARCHING,
      scheduledPickupAt: updated.scheduledPickupAt?.toISOString() ?? null,
    },
  );
  emitRealtime(
    { customerId: updated.customerId, rideId },
    'customer:ride:status',
    {
      rideId,
      status: RideStatus.SEARCHING,
      statusVersion: updated.statusVersion,
    },
  );

  void enqueueCustomerPush({
    customerId: updated.customerId,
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
 * Recover due jobs, rehydrate missing future jobs, remove stale cancelled jobs,
 * and reopen scheduled rides that were prematurely marked NO_PILOT_FOUND.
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

  // 3) Premature NO_PILOT_FOUND / stuck SEARCHING|OFFERED before pickup — reopen & retry.
  const stuck = await prisma.ride.findMany({
    where: {
      rideType: RideType.SCHEDULED,
      pilotId: null,
      status: {
        in: [RideStatus.NO_PILOT_FOUND, RideStatus.SEARCHING, RideStatus.OFFERED],
      },
      scheduledPickupAt: { gte: new Date(now.getTime() - 30 * 60_000) },
    },
    select: {
      id: true,
      status: true,
      rideType: true,
      scheduledPickupAt: true,
      dispatchStartedAt: true,
      updatedAt: true,
    },
    take: 40,
  });

  for (const ride of stuck) {
    if (!isWithinScheduledSearchWindow(ride)) continue;

    if (ride.status === RideStatus.NO_PILOT_FOUND) {
      const reopened = await dispatchService.reopenScheduledSearch(
        ride.id,
        'recovery_no_pilot_found',
      );
      if (reopened) {
        await enqueueScheduledDispatch(ride.id, new Date());
        recovered += 1;
        logger.info(
          { event: 'SCHEDULED_DISPATCH_JOB_MISSING', rideId: ride.id, action: 'reopened' },
          'Recovered scheduled ride from NO_PILOT_FOUND',
        );
      }
      continue;
    }

    const pending = await prisma.rideOffer.count({
      where: {
        rideId: ride.id,
        status: RideOfferStatus.PENDING,
        expiresAt: { gt: now },
      },
    });
    if (pending > 0) continue;

    // Stuck in SEARCHING/OFFERED with no live offer for >20s.
    if (now.getTime() - ride.updatedAt.getTime() < 20_000) continue;
    if (ride.status === RideStatus.OFFERED) {
      await dispatchService.reopenScheduledSearch(ride.id, 'recovery_stuck_offered');
    }
    await enqueueScheduledDispatch(ride.id, new Date());
    recovered += 1;
    logger.info(
      {
        event: 'SCHEDULED_DISPATCH_RECOVERY',
        rideId: ride.id,
        previousStatus: ride.status,
      },
      'Re-enqueued stuck scheduled dispatch',
    );
  }

  // 4) Remove dispatch jobs for cancelled/expired scheduled rides (stale cleanup).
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

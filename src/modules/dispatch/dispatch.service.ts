import { AvailabilityStatus, RideOfferStatus, RideStatus, RideType } from '@prisma/client';
import { prisma } from '../../config/database';
import { getRedis } from '../../config/redis';
import { env } from '../../config/env';
import { AppError } from '../../common/errors/AppError';
import { canTransition } from '../../common/constants/ride';
import { matchingService } from '../matching/matching.service';
import {
  evaluateShePilotEligibility,
  rideRequiresSheEligiblePilot,
} from '../matching/sheEligibility';
import {
  dispatchMaxRetriesForMode,
  rideIsSilverMode,
  searchTimeoutSecondsForMode,
} from '../matching/silverDispatch';
import { locationsService } from '../locations/locations.service';
import { getSocketGateway } from '../../config/socket';
import { emitRealtime } from '../../config/realtime';
import { enqueueOfferExpiry } from '../../infrastructure/queues/ride.queue';
import { logger } from '../../config/logger';
import { schedulePolicy } from '../scheduling/scheduling.policy';
import { findPilotsWithScheduleConflict } from '../scheduling/pilot-schedule-conflict';
import { isWithinScheduledSearchWindow } from '../scheduling/scheduled-search-window';

export class DispatchService {
  async startDispatch(rideId: string): Promise<void> {
    let ride = await prisma.ride.findUnique({
      where: { id: rideId },
      include: {
        customer: { include: { modeSetting: true } },
        serviceCategory: { include: { vehicleCategory: true } },
      },
    });

    if (!ride) throw AppError.notFound('Ride not found');

    // Scheduled rides that exhausted retries too early must keep searching until pickup.
    if (
      ride.rideType === RideType.SCHEDULED &&
      ride.status === RideStatus.NO_PILOT_FOUND &&
      !ride.pilotId &&
      isWithinScheduledSearchWindow(ride)
    ) {
      const reopened = await this.reopenScheduledSearch(rideId, 'start_dispatch_reopen');
      if (!reopened) return;
      ride = await prisma.ride.findUnique({
        where: { id: rideId },
        include: {
          customer: { include: { modeSetting: true } },
          serviceCategory: { include: { vehicleCategory: true } },
        },
      });
      if (!ride) return;
    }

    if (ride.status !== RideStatus.REQUESTED && ride.status !== RideStatus.SEARCHING) {
      // Worker retries must not throw after terminal/assigned states — soft no-op.
      logger.info(
        {
          event: 'DISPATCH_SKIPPED',
          rideId,
          status: ride.status,
          rideType: ride.rideType,
          reason: 'status_not_dispatchable',
        },
        'Dispatch skipped — ride not in REQUESTED/SEARCHING',
      );
      return;
    }

    logger.info(
      {
        event: 'DISPATCH_TRIGGERED',
        rideId,
        rideMode: ride.mode,
        rideType: ride.rideType,
        customerId: ride.customerId,
        status: ride.status,
        scheduledPickupAt: ride.scheduledPickupAt?.toISOString() ?? null,
        serviceCategory: ride.serviceCategory.code,
        vehicleCategory: ride.serviceCategory.vehicleCategory.code,
      },
      'Dispatch triggered',
    );

    if (ride.status === RideStatus.REQUESTED) {
      await this.transition(rideId, RideStatus.SEARCHING, 'system');
    }

    const redis = getRedis();
    const attemptKey = `dispatch:attempts:${rideId}`;
    // Prefer DB counter (survives Redis flush); Redis is a fast cache mirror.
    const dbAttempts = ride.dispatchAttemptCount ?? 0;
    const redisAttempts = Number((await redis.get(attemptKey)) ?? 0);
    let attempts = Math.max(dbAttempts, redisAttempts);
    const maxRetries = dispatchMaxRetriesForMode(ride.mode);
    const keepSearchingScheduled =
      ride.rideType === RideType.SCHEDULED && isWithinScheduledSearchWindow(ride);

    if (attempts >= maxRetries) {
      if (keepSearchingScheduled) {
        // Reset the attempt window and keep trying until pickup (+ grace).
        attempts = 0;
        await prisma.ride.update({
          where: { id: rideId },
          data: { dispatchAttemptCount: 0 },
        });
        await redis.set(attemptKey, '0', 'EX', 3600);
        logger.info(
          {
            event: 'SCHEDULED_DISPATCH_RETRY_WINDOW_RESET',
            rideId,
            maxRetries,
            scheduledPickupAt: ride.scheduledPickupAt?.toISOString() ?? null,
          },
          'Scheduled ride retry budget reset — still within pickup search window',
        );
      } else {
        logger.info(
          {
            event: 'NO_PILOT_FOUND',
            rideId,
            rideMode: ride.mode,
            rideType: ride.rideType,
            attempts,
            maxRetries,
            reason: 'max_retries',
          },
          'Dispatch exhausted retries',
        );
        await this.transition(rideId, RideStatus.NO_PILOT_FOUND, 'system');
        emitRealtime(
          { customerId: ride.customerId, rideId },
          'customer:ride:status',
          {
            rideId,
            status: RideStatus.NO_PILOT_FOUND,
            message: this.noPilotMessage(ride.mode),
          },
        );
        this.notifyNoPilotAvailable(ride.customerId, rideId, ride.rideType);
        return;
      }
    }

    const dispatchAttempt = attempts + 1;
    await prisma.ride.update({
      where: { id: rideId },
      data: {
        dispatchAttemptCount: dispatchAttempt,
        dispatchStartedAt: ride.dispatchStartedAt ?? new Date(),
      },
    });
    await redis.set(attemptKey, String(dispatchAttempt), 'EX', 3600);

    logger.info(
      { event: 'DISPATCH_WORKER_STARTED', rideId, rideMode: ride.mode, dispatchAttempt },
      'Dispatch attempt started',
    );

    const sheRulesApply = rideRequiresSheEligiblePilot(ride.mode);
    const sheFallbackPolicy =
      ride.customer.modeSetting?.sheFallbackPolicy ?? 'FAIL_WITH_MESSAGE';
    // Stepwise radius expansion within MATCH_MAX_RADIUS_METERS.
    const expansion = Math.max(0, dispatchAttempt - 1) * env().MATCH_RADIUS_EXPANSION_STEP_METERS;
    const { matchingRadiusMetersForMode } = await import('../matching/silverDispatch');
    const radiusMeters = Math.min(
      matchingRadiusMetersForMode(ride.mode) + expansion,
      env().MATCH_MAX_RADIUS_METERS,
    );
    const candidates = await matchingService.findCandidates({
      pickup: { lat: Number(ride.pickupLat), lng: Number(ride.pickupLng) },
      mode: ride.mode,
      sheRulesApply,
      sheFallbackPolicy,
      vehicleCategoryId: ride.serviceCategory.vehicleCategoryId,
      radiusMeters,
    });

    // Latest offer per pilot — expired rows may be re-offered after cooldown
    // (unique(rideId,pilotId) means we reuse the row rather than insert again).
    const priorOffers = await prisma.rideOffer.findMany({
      where: { rideId },
      select: {
        pilotId: true,
        status: true,
        respondedAt: true,
        expiresAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
    const latestOfferByPilot = new Map<string, (typeof priorOffers)[number]>();
    for (const offer of priorOffers) {
      if (!latestOfferByPilot.has(offer.pilotId)) {
        latestOfferByPilot.set(offer.pilotId, offer);
      }
    }
    const reofferCooldownMs = keepSearchingScheduled ? 45_000 : 90_000;
    const nowMs = Date.now();
    const excludedPilotIds = new Set<string>();
    for (const [pilotId, last] of latestOfferByPilot) {
      if (
        last.status === RideOfferStatus.PENDING ||
        last.status === RideOfferStatus.ACCEPTED
      ) {
        excludedPilotIds.add(pilotId);
        continue;
      }
      if (last.status === RideOfferStatus.REJECTED) {
        // Respect explicit declines for this ride.
        excludedPilotIds.add(pilotId);
        continue;
      }
      if (last.status === RideOfferStatus.EXPIRED) {
        const endedAt = (last.respondedAt ?? last.expiresAt ?? last.createdAt).getTime();
        if (nowMs - endedAt < reofferCooldownMs) {
          excludedPilotIds.add(pilotId);
        }
      }
    }

    const conflictPickupAt = ride.scheduledPickupAt ?? new Date();
    const conflicting = await findPilotsWithScheduleConflict({
      pilotIds: candidates.map((c) => c.pilotId),
      pickupAt: conflictPickupAt,
      durationMinutes: Number(ride.durationMinutes ?? 30),
      excludeRideId: rideId,
    });

    const next = candidates.find(
      (c) => !excludedPilotIds.has(c.pilotId) && !conflicting.has(c.pilotId),
    );

    if (!next) {
      // FAIL_WITH_MESSAGE: honest NO_PILOT_FOUND on first empty She search (no silent male fallback).
      // WAIT_LONGER: keep retrying until DISPATCH_MAX_RETRIES / search timeout.
      const failImmediately =
        sheRulesApply &&
        sheFallbackPolicy === 'FAIL_WITH_MESSAGE' &&
        candidates.length === 0 &&
        priorOffers.length === 0;

      logger.info(
        {
          event: 'PILOT_FILTERING_COMPLETED',
          rideId,
          rideMode: ride.mode,
          dispatchAttempt,
          candidateCount: candidates.length,
          eligibleCandidateCount: 0,
          excludedCount: excludedPilotIds.size,
          priorOfferCount: priorOffers.length,
          eligibleRemaining: 0,
          sheRulesApply,
        },
        'No unused eligible pilots for this attempt',
      );

      const exhaustedRetries = attempts + 1 >= maxRetries;
      // She FAIL_WITH_MESSAGE still fails immediately for immediate rides only.
      // Scheduled She rides keep retrying until the pickup search window closes.
      const giveUpNow =
        (failImmediately && !keepSearchingScheduled) ||
        (exhaustedRetries && !keepSearchingScheduled);

      if (giveUpNow) {
        logger.info(
          {
            event: 'NO_PILOT_FOUND',
            rideId,
            rideMode: ride.mode,
            rideType: ride.rideType,
            attempts: attempts + 1,
            maxRetries,
            reason: sheRulesApply
              ? 'NO_SHE_ELIGIBLE_PILOTS'
              : rideIsSilverMode(ride.mode)
                ? 'NO_SILVER_CANDIDATES'
                : 'no_candidates',
          },
          'Dispatch ended with no pilot',
        );
        await this.transition(rideId, RideStatus.NO_PILOT_FOUND, 'system');
        emitRealtime(
          { customerId: ride.customerId, rideId },
          'customer:ride:status',
          {
            rideId,
            status: RideStatus.NO_PILOT_FOUND,
            message: this.noPilotMessage(ride.mode),
          },
        );
        this.notifyNoPilotAvailable(ride.customerId, rideId, ride.rideType);
      } else {
        if (exhaustedRetries && keepSearchingScheduled) {
          await prisma.ride.update({
            where: { id: rideId },
            data: { dispatchAttemptCount: 0 },
          });
          await redis.set(attemptKey, '0', 'EX', 3600);
        }
        const delaySeconds = keepSearchingScheduled
          ? Math.max(env().DISPATCH_RETRY_DELAY_SECONDS, 15)
          : env().DISPATCH_RETRY_DELAY_SECONDS;
        const { enqueueDispatchRetry } = await import('../../infrastructure/queues/ride.queue');
        await enqueueDispatchRetry(rideId, delaySeconds);
        logger.info(
          {
            event: 'DISPATCH_JOB_CREATED',
            rideId,
            rideMode: ride.mode,
            rideType: ride.rideType,
            job: 'dispatch-retry',
            delaySeconds,
            keepSearchingScheduled,
            reason: candidates.length === 0 ? 'NO_ELIGIBLE_PILOTS' : 'all_candidates_excluded',
          },
          'Dispatch retry enqueued',
        );
      }
      return;
    }

    const offerTimeoutSeconds =
      ride.rideType === RideType.SCHEDULED
        ? schedulePolicy().offerTimeoutSeconds
        : env().DISPATCH_OFFER_TIMEOUT_SECONDS;
    const expiresAt = new Date(Date.now() + offerTimeoutSeconds * 1000);

    let offer: Awaited<ReturnType<typeof prisma.rideOffer.create>>;
    try {
      const created = await prisma.$transaction(async (tx) => {
        // Claim ride for offering — only one concurrent dispatcher wins.
        const claimed = await tx.ride.updateMany({
          where: {
            id: rideId,
            pilotId: null,
            status: { in: [RideStatus.SEARCHING, RideStatus.REQUESTED] },
          },
          data: {
            status: RideStatus.OFFERED,
            statusVersion: { increment: 1 },
          },
        });
        if (claimed.count !== 1) {
          return null;
        }

        const pendingExisting = await tx.rideOffer.count({
          where: { rideId, status: RideOfferStatus.PENDING },
        });
        if (pendingExisting > 0) {
          return null;
        }

        await tx.rideEvent.create({
          data: {
            rideId,
            type: 'OFFER_CREATED',
            actorType: 'system',
            payload: {
              pilotId: next.pilotId,
              score: next.score,
              rideType: ride.rideType,
              scheduledPickupAt: ride.scheduledPickupAt?.toISOString() ?? null,
              radiusMeters,
              dispatchAttempt,
            },
          },
        });

        const existingOffer = await tx.rideOffer.findUnique({
          where: {
            rideId_pilotId: { rideId, pilotId: next.pilotId },
          },
        });
        if (existingOffer?.status === RideOfferStatus.PENDING) {
          return null;
        }
        if (existingOffer?.status === RideOfferStatus.ACCEPTED) {
          return null;
        }
        if (existingOffer) {
          // Reuse unique (rideId, pilotId) row after EXPIRED/REJECTED cooldown.
          return tx.rideOffer.update({
            where: { id: existingOffer.id },
            data: {
              status: RideOfferStatus.PENDING,
              score: next.score,
              distanceM: next.distanceM,
              etaSeconds: next.etaSeconds,
              expiresAt,
              respondedAt: null,
            },
          });
        }

        return tx.rideOffer.create({
          data: {
            rideId,
            pilotId: next.pilotId,
            status: RideOfferStatus.PENDING,
            score: next.score,
            distanceM: next.distanceM,
            etaSeconds: next.etaSeconds,
            expiresAt,
          },
        });
      });

      if (!created) {
        logger.info(
          {
            event: 'DISPATCH_OFFER_CLAIM_LOST',
            rideId,
            pilotId: next.pilotId,
            dispatchAttempt,
          },
          'Another worker already claimed this ride for offering',
        );
        return;
      }
      offer = created;
    } catch (error) {
      // Unique pending-offer index or unique (rideId,pilotId) — treat as lost race.
      logger.warn(
        { err: error, rideId, pilotId: next.pilotId, event: 'DISPATCH_OFFER_CREATE_RACE' },
        'Offer create raced; leaving ride for recovery/retry',
      );
      return;
    }

    await enqueueOfferExpiry(offer.id, offerTimeoutSeconds);

    const pickup = {
      latitude: Number(ride.pickupLat),
      longitude: Number(ride.pickupLng),
      lat: Number(ride.pickupLat),
      lng: Number(ride.pickupLng),
      address: ride.pickupAddress,
      label: ride.pickupAddress ?? 'Pickup',
    };
    const drop = {
      latitude: Number(ride.dropLat),
      longitude: Number(ride.dropLng),
      lat: Number(ride.dropLat),
      lng: Number(ride.dropLng),
      address: ride.dropAddress,
      label: ride.dropAddress ?? 'Drop',
    };
    const offerPayload = {
      offerId: offer.id,
      rideId,
      expiresAt: expiresAt.toISOString(),
      status: 'offered',
      pickup,
      drop,
      dropoff: drop,
      estimatedFare: Number(ride.estimatedFare),
      estimatedFareINR: Number(ride.estimatedFare),
      mode: ride.mode,
      dispatchMode: String(ride.mode).toLowerCase(),
      rideType: ride.rideType,
      scheduledPickupAt: ride.scheduledPickupAt?.toISOString() ?? null,
      timingPreference: ride.timingPreference ?? null,
      tripDurationMinutes: ride.durationMinutes != null ? Number(ride.durationMinutes) : null,
      tripDistanceKm: ride.distanceKm != null ? Number(ride.distanceKm) : null,
      etaSeconds: next.etaSeconds,
      distanceM: next.distanceM,
      pickupEtaMin:
        next.etaSeconds != null ? Math.max(1, Math.round(next.etaSeconds / 60)) : undefined,
      pickupDistanceKm: next.distanceM != null ? Number(next.distanceM) / 1000 : undefined,
    };

    logger.info(
      {
        event: 'OFFER_CREATED',
        rideId,
        rideMode: ride.mode,
        dispatchAttempt,
        offerId: offer.id,
        pilotId: next.pilotId,
        candidateCount: candidates.length,
        eligibleCandidateCount: candidates.length - excludedPilotIds.size,
        distanceM: next.distanceM,
        etaSeconds: next.etaSeconds,
        expiresAt: expiresAt.toISOString(),
      },
      'Ride offer created',
    );

    emitRealtime({ pilotId: next.pilotId }, 'pilot:ride:offer', offerPayload);
    logger.info(
      {
        event: 'SOCKET_DELIVERY_ATTEMPTED',
        rideId,
        offerId: offer.id,
        pilotId: next.pilotId,
        eventName: 'pilot:ride:offer',
      },
      'Offer socket delivery attempted',
    );

    if (ride.rideType === RideType.SCHEDULED) {
      const pilotUser = await prisma.pilot.findUnique({
        where: { id: next.pilotId },
        select: { userId: true },
      });
      if (pilotUser?.userId) {
        const when = ride.scheduledPickupAt
          ? ride.scheduledPickupAt.toLocaleString('en-IN', {
              timeZone: 'Asia/Kolkata',
              dateStyle: 'medium',
              timeStyle: 'short',
            })
          : 'soon';
        void import('../../infrastructure/queues/notification.queue')
          .then(({ enqueuePush }) =>
            enqueuePush({
              userId: pilotUser.userId,
              title: 'SCHEDULED RIDE',
              body: `New scheduled offer for ${when}. Tap to accept.`,
              data: {
                type: 'scheduled_offer',
                rideId,
                offerId: offer.id,
                expiresAt: expiresAt.toISOString(),
              },
              idempotencyKey: `scheduled:offer:${offer.id}`,
            }),
          )
          .catch(() => undefined);
      }
    }
    emitRealtime(
      { customerId: ride.customerId, rideId },
      'customer:ride:status',
      { rideId, status: RideStatus.OFFERED },
    );
    emitRealtime(
      { admin: true },
      'admin:dispatch:update',
      { rideId, offerId: offer.id, pilotId: next.pilotId, status: 'OFFERED' },
    );

    logger.info(
      { event: 'OFFER_DELIVERY_STARTED', rideId, offerId: offer.id, pilotId: next.pilotId },
      'Ride offer dispatched',
    );
  }

  async acceptOffer(offerId: string, pilotId: string): Promise<{ rideId: string }> {
    return prisma.$transaction(async (tx) => {
      const offer = await tx.rideOffer.findUnique({
        where: { id: offerId },
        include: { ride: true },
      });

      if (!offer || offer.pilotId !== pilotId) {
        throw AppError.notFound('Offer not found');
      }

      // Idempotent duplicate accept — same pilot already owns the assignment.
      if (
        offer.status === RideOfferStatus.ACCEPTED &&
        offer.ride.pilotId === pilotId &&
        offer.ride.status === RideStatus.ACCEPTED
      ) {
        return { rideId: offer.rideId };
      }

      if (offer.status !== RideOfferStatus.PENDING) {
        throw AppError.conflict(`Offer is ${offer.status}`);
      }
      if (offer.expiresAt < new Date()) {
        await tx.rideOffer.update({
          where: { id: offerId },
          data: { status: RideOfferStatus.EXPIRED, respondedAt: new Date() },
        });
        throw AppError.conflict('Offer has expired');
      }

      // Re-validate Pilot eligibility against authoritative backend data (never trust the offer alone).
      const pilotRow = await tx.pilot.findUnique({
        where: { id: pilotId },
        include: { verification: true, availability: true },
      });
      if (!pilotRow) {
        throw AppError.notFound('Pilot not found');
      }

      const activeConflict = await tx.ride.count({
        where: {
          pilotId,
          status: { in: [RideStatus.ACCEPTED, RideStatus.ARRIVED, RideStatus.IN_PROGRESS] },
          id: { not: offer.rideId },
        },
      });

      if (rideRequiresSheEligiblePilot(offer.ride.mode)) {
        const eligibility = evaluateShePilotEligibility({
          gender: pilotRow.gender,
          sheEligible: pilotRow.sheEligible,
          status: pilotRow.status,
          verificationStatus: pilotRow.verification?.status ?? null,
          availabilityStatus: pilotRow.availability?.status ?? null,
          hasActiveRide: activeConflict > 0,
        });
        if (!eligibility.eligible) {
          logger.warn(
            {
              event: 'SHE_ACCEPT_DENIED',
              rideId: offer.rideId,
              rideMode: offer.ride.mode,
              offerId,
              pilotId,
              rejectionReason: eligibility.reason,
            },
            'Ineligible pilot attempted to accept She Mode ride',
          );
          throw AppError.forbidden(
            `Pilot is not eligible for She Mode rides (${eligibility.reason ?? 'MODE_INELIGIBLE'})`,
          );
        }
      } else if (pilotRow.status !== 'ACTIVE') {
        throw AppError.forbidden('Pilot account is not active');
      } else if (activeConflict > 0) {
        throw AppError.conflict('Pilot already has an active ride');
      } else if (
        // Immediate accepts require the pilot still ONLINE (or already BUSY from this flow).
        offer.ride.rideType !== RideType.SCHEDULED &&
        pilotRow.availability?.status !== AvailabilityStatus.ONLINE &&
        pilotRow.availability?.status !== AvailabilityStatus.BUSY
      ) {
        throw AppError.conflict('Pilot is not available to accept this ride');
      }

      if (offer.ride.status === RideStatus.CANCELLED) {
        throw new AppError(
          'This ride has been cancelled by the customer.',
          409,
          'RIDE_ALREADY_CANCELLED',
          { rideId: offer.rideId, status: offer.ride.status },
        );
      }
      if (
        offer.ride.status !== RideStatus.OFFERED &&
        offer.ride.status !== RideStatus.SEARCHING
      ) {
        throw AppError.conflict(`Ride is no longer searchable (${offer.ride.status})`);
      }

      // Re-check schedule conflicts inside the transaction so two concurrent accepts
      // cannot both land overlapping scheduled commitments.
      if (offer.ride.rideType === RideType.SCHEDULED && offer.ride.scheduledPickupAt) {
        const conflicting = await findPilotsWithScheduleConflict({
          pilotIds: [pilotId],
          pickupAt: offer.ride.scheduledPickupAt,
          durationMinutes: Number(offer.ride.durationMinutes ?? 30),
          excludeRideId: offer.rideId,
        });
        if (conflicting.has(pilotId)) {
          throw AppError.conflict(
            'This scheduled ride overlaps another commitment on your schedule',
          );
        }
      }

      const fromStatus = offer.ride.status;

      // Atomic assignment — prevent duplicate pilots
      const updated = await tx.ride.updateMany({
        where: {
          id: offer.rideId,
          pilotId: null,
          status: { in: [RideStatus.OFFERED, RideStatus.SEARCHING] },
        },
        data: {
          pilotId,
          status: RideStatus.ACCEPTED,
          acceptedAt: new Date(),
          statusVersion: { increment: 1 },
        },
      });

      if (updated.count !== 1) {
        throw new AppError(
          'Ride already assigned to another pilot',
          409,
          'DUPLICATE_ASSIGNMENT',
        );
      }

      await tx.rideOffer.update({
        where: { id: offerId },
        data: { status: RideOfferStatus.ACCEPTED, respondedAt: new Date() },
      });

      // Cancel other pending offers
      await tx.rideOffer.updateMany({
        where: {
          rideId: offer.rideId,
          id: { not: offerId },
          status: RideOfferStatus.PENDING,
        },
        data: { status: RideOfferStatus.CANCELLED, respondedAt: new Date() },
      });

      // Far-future scheduled accepts must not mark the Pilot BUSY for other work.
      // Mark BUSY only when pickup is within prep window (or immediate rides).
      const shouldMarkBusy =
        offer.ride.rideType !== RideType.SCHEDULED ||
        !offer.ride.scheduledPickupAt ||
        offer.ride.scheduledPickupAt.getTime() <=
          Date.now() + schedulePolicy().pilotPrepMinutes * 60_000;

      if (shouldMarkBusy) {
        await tx.pilotAvailability.update({
          where: { pilotId },
          data: { status: AvailabilityStatus.BUSY },
        });
      }

      const vehicle = await tx.vehicle.findFirst({
        where: { pilotId, status: 'ACTIVE', isPrimary: true },
      });
      if (vehicle) {
        await tx.ride.update({
          where: { id: offer.rideId },
          data: { vehicleId: vehicle.id },
        });
      }

      await tx.rideEvent.create({
        data: {
          rideId: offer.rideId,
          type: 'OFFER_ACCEPTED',
          actorType: 'pilot',
          actorId: pilotId,
          fromStatus,
          toStatus: RideStatus.ACCEPTED,
        },
      });

      const vehicleForEmit = vehicle
        ? {
            make: vehicle.make,
            model: vehicle.model,
            plateNumber: vehicle.plateNumber,
            color: vehicle.color,
          }
        : null;

      // Emit outside transaction via setImmediate to avoid holding locks
      setImmediate(() => {
        const gateway = getSocketGateway();
        gateway?.emitToCustomer(offer.ride.customerId, 'customer:pilot:assigned', {
          rideId: offer.rideId,
          pilot: {
            id: pilotRow.id,
            firstName: pilotRow.firstName,
            lastName: pilotRow.lastName,
            ratingAvg: Number(pilotRow.ratingAvg),
            vehicle: vehicleForEmit,
          },
        });
        const statusPayload = {
          rideId: offer.rideId,
          status: RideStatus.ACCEPTED,
          at: new Date().toISOString(),
          pilotId,
        };
        gateway?.emitToCustomer(offer.ride.customerId, 'customer:ride:status', statusPayload);
        gateway?.emitToRide(offer.rideId, 'ride:status_updated', statusPayload);
        gateway?.emitToRide(offer.rideId, 'ride:assigned', statusPayload);
        gateway?.emitToPilot(pilotId, 'pilot:ride:accepted', { rideId: offer.rideId, offerId });
        gateway?.emitToAdmin('admin:ride:update', {
          rideId: offer.rideId,
          status: RideStatus.ACCEPTED,
          pilotId,
        });

        void import('../heatmap/services/heatmap-demand.service')
          .then(({ heatmapDemandService }) =>
            heatmapDemandService.onRideStatusChange({
              rideId: offer.rideId,
              status: RideStatus.ACCEPTED,
              pickupLat: Number(offer.ride.pickupLat),
              pickupLng: Number(offer.ride.pickupLng),
              categoryId: offer.ride.serviceCategoryId,
              zoneId: offer.ride.zoneId,
            }),
          )
          .catch(() => undefined);
        if (shouldMarkBusy) {
          void import('../heatmap/services/heatmap-supply.service')
            .then(({ heatmapSupplyService }) =>
              heatmapSupplyService.onPilotAvailabilityChange({
                pilotId,
                status: AvailabilityStatus.BUSY,
              }),
            )
            .catch(() => undefined);
        }

        void import('../../infrastructure/queues/notification.queue')
          .then(({ enqueueCustomerPush }) =>
            enqueueCustomerPush({
              customerId: offer.ride.customerId,
              title: 'SCHEDULED RIDE',
              body: 'A Pilot has accepted your scheduled ride.',
              data: {
                type: 'scheduled_pilot_accepted',
                rideId: offer.rideId,
              },
              idempotencyKey: `scheduled:accepted:${offer.rideId}:${pilotId}`,
            }),
          )
          .catch(() => undefined);
      });

      return { rideId: offer.rideId };
    });
  }

  async rejectOffer(offerId: string, pilotId: string): Promise<void> {
    const offer = await prisma.rideOffer.findUnique({ where: { id: offerId } });
    if (!offer || offer.pilotId !== pilotId) {
      throw AppError.notFound('Offer not found');
    }
    if (offer.status !== RideOfferStatus.PENDING) {
      throw AppError.conflict(`Offer is ${offer.status}`);
    }

    await prisma.rideOffer.update({
      where: { id: offerId },
      data: { status: RideOfferStatus.REJECTED, respondedAt: new Date() },
    });

    await prisma.rideEvent.create({
      data: {
        rideId: offer.rideId,
        type: 'OFFER_REJECTED',
        actorType: 'pilot',
        actorId: pilotId,
      },
    });

    emitRealtime({ pilotId }, 'pilot:ride:rejected', {
      offerId,
      rideId: offer.rideId,
    });

    // Continue dispatch
    await this.transition(offer.rideId, RideStatus.SEARCHING, 'system');
    await this.startDispatch(offer.rideId);
  }

  async expireOffer(offerId: string): Promise<void> {
    const offer = await prisma.rideOffer.findUnique({ where: { id: offerId } });
    if (!offer || offer.status !== RideOfferStatus.PENDING) return;

    await prisma.rideOffer.update({
      where: { id: offerId },
      data: { status: RideOfferStatus.EXPIRED, respondedAt: new Date() },
    });

    await prisma.rideEvent.create({
      data: {
        rideId: offer.rideId,
        type: 'OFFER_EXPIRED',
        actorType: 'system',
        payload: { offerId },
      },
    });

    emitRealtime(
      { pilotId: offer.pilotId },
      'pilot:ride:offer_expired',
      { offerId, rideId: offer.rideId },
    );

    const ride = await prisma.ride.findUnique({ where: { id: offer.rideId } });
    if (ride && !ride.pilotId && ride.status === RideStatus.OFFERED) {
      await this.transition(offer.rideId, RideStatus.SEARCHING, 'system');
      await this.startDispatch(offer.rideId);
    }
  }

  /**
   * Re-dispatch immediate rides stuck in REQUESTED/SEARCHING/OFFERED with no live pending offer
   * (e.g. after API crash between booking and startDispatch, or lost offer-expiry job).
   */
  async recoverStuckDispatches(): Promise<number> {
    const staleBefore = new Date(Date.now() - env().DISPATCH_RECOVERY_STALE_SECONDS * 1000);
    const candidates = await prisma.ride.findMany({
      where: {
        rideType: RideType.IMMEDIATE,
        pilotId: null,
        status: {
          in: [RideStatus.REQUESTED, RideStatus.SEARCHING, RideStatus.OFFERED],
        },
        updatedAt: { lt: staleBefore },
      },
      take: 40,
      select: {
        id: true,
        status: true,
        customerId: true,
        dispatchAttemptCount: true,
        mode: true,
      },
    });

    let recovered = 0;
    for (const ride of candidates) {
      const pending = await prisma.rideOffer.count({
        where: {
          rideId: ride.id,
          status: RideOfferStatus.PENDING,
          expiresAt: { gt: new Date() },
        },
      });
      if (pending > 0) continue;

      const maxRetries = dispatchMaxRetriesForMode(ride.mode);
      if (ride.dispatchAttemptCount >= maxRetries) continue;

      try {
        if (ride.status === RideStatus.OFFERED) {
          await this.transition(ride.id, RideStatus.SEARCHING, 'system');
        }
        logger.info(
          {
            event: 'DISPATCH_RECOVERY',
            rideId: ride.id,
            previousStatus: ride.status,
            dispatchAttemptCount: ride.dispatchAttemptCount,
          },
          'Recovering stuck immediate dispatch',
        );
        await this.startDispatch(ride.id);
        recovered += 1;
      } catch (error) {
        logger.warn({ err: error, rideId: ride.id }, 'Dispatch recovery skipped');
      }
    }
    return recovered;
  }

  /**
   * Expire rides stuck in search after per-mode search timeout (Silver gets a modest bonus).
   *
   * CRITICAL: Scheduled rides must NOT use booking-time `requestedAt` — that is often
   * 30–60+ minutes before dispatch starts, which previously forced NO_PILOT_FOUND within
   * seconds of the scheduled-dispatch job firing. Scheduled searches run until pickup + prep.
   */
  async expireStaleSearches(): Promise<number> {
    const baseCutoff = new Date(Date.now() - env().DISPATCH_SEARCH_TIMEOUT_SECONDS * 1000);
    // Fetch a wider window so Silver rides with bonus timeout are still evaluated individually.
    const widestBonus = env().SILVER_SEARCH_TIMEOUT_BONUS_SECONDS;
    const fetchCutoff = new Date(baseCutoff.getTime() - widestBonus * 1000);
    const candidates = await prisma.ride.findMany({
      where: {
        status: {
          in: [RideStatus.REQUESTED, RideStatus.SEARCHING, RideStatus.OFFERED],
        },
        pilotId: null,
        OR: [
          // Immediate (and legacy): booking clock.
          {
            rideType: RideType.IMMEDIATE,
            requestedAt: { lt: fetchCutoff },
          },
          // Scheduled: only consider once dispatch has started, and only after pickup window.
          {
            rideType: RideType.SCHEDULED,
            dispatchStartedAt: { not: null },
            scheduledPickupAt: {
              lt: new Date(
                Date.now() - schedulePolicy().pilotPrepMinutes * 60_000,
              ),
            },
          },
        ],
      },
      take: 50,
      select: {
        id: true,
        customerId: true,
        status: true,
        mode: true,
        rideType: true,
        requestedAt: true,
        dispatchStartedAt: true,
        scheduledPickupAt: true,
        scheduledDispatchAt: true,
      },
    });

    const now = Date.now();
    let count = 0;
    for (const ride of candidates) {
      if (ride.rideType === RideType.SCHEDULED) {
        if (isWithinScheduledSearchWindow(ride)) {
          continue;
        }
      } else {
        const timeoutMs = searchTimeoutSecondsForMode(ride.mode) * 1000;
        if (now - ride.requestedAt.getTime() < timeoutMs) continue;
      }
      try {
        await prisma.rideOffer.updateMany({
          where: { rideId: ride.id, status: RideOfferStatus.PENDING },
          data: { status: RideOfferStatus.EXPIRED, respondedAt: new Date() },
        });
        await this.transition(ride.id, RideStatus.NO_PILOT_FOUND, 'system');
        emitRealtime(
          { customerId: ride.customerId, rideId: ride.id },
          'customer:ride:status',
          {
            rideId: ride.id,
            status: RideStatus.NO_PILOT_FOUND,
            message: this.noPilotMessage(ride.mode),
          },
        );
        this.notifyNoPilotAvailable(ride.customerId, ride.id, ride.rideType);
        logger.info(
          {
            event: 'SCHEDULED_SEARCH_EXPIRED',
            rideId: ride.id,
            rideType: ride.rideType,
            scheduledPickupAt: ride.scheduledPickupAt?.toISOString() ?? null,
          },
          'Search timed out — marked NO_PILOT_FOUND',
        );
        count += 1;
      } catch (error) {
        logger.warn({ err: error, rideId: ride.id }, 'Failed to expire stale search');
      }
    }
    return count;
  }

  /** Reopen a scheduled ride for matching after premature NO_PILOT_FOUND / stuck offer. */
  async reopenScheduledSearch(
    rideId: string,
    reason: string,
  ): Promise<boolean> {
    const ride = await prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride || ride.rideType !== RideType.SCHEDULED || ride.pilotId) return false;
    if (!isWithinScheduledSearchWindow(ride)) return false;
    if (
      ride.status !== RideStatus.NO_PILOT_FOUND &&
      ride.status !== RideStatus.OFFERED &&
      ride.status !== RideStatus.SEARCHING
    ) {
      return false;
    }

    if (ride.status === RideStatus.OFFERED) {
      await prisma.rideOffer.updateMany({
        where: { rideId, status: RideOfferStatus.PENDING },
        data: { status: RideOfferStatus.EXPIRED, respondedAt: new Date() },
      });
    }

    if (ride.status !== RideStatus.SEARCHING) {
      if (!canTransition(ride.status, RideStatus.SEARCHING)) return false;
      await this.transition(rideId, RideStatus.SEARCHING, 'system');
    }

    await prisma.ride.update({
      where: { id: rideId },
      data: {
        dispatchAttemptCount: 0,
        dispatchStartedAt: ride.dispatchStartedAt ?? new Date(),
      },
    });
    const redis = getRedis();
    await redis.set(`dispatch:attempts:${rideId}`, '0', 'EX', 3600);

    logger.info(
      {
        event: 'SCHEDULED_DISPATCH_REOPENED',
        rideId,
        reason,
        previousStatus: ride.status,
        scheduledPickupAt: ride.scheduledPickupAt?.toISOString() ?? null,
      },
      'Reopened scheduled ride for continued dispatch',
    );
    emitRealtime(
      { customerId: ride.customerId, rideId },
      'customer:ride:status',
      { rideId, status: RideStatus.SEARCHING },
    );
    return true;
  }

  private notifyNoPilotAvailable(
    customerId: string,
    rideId: string,
    rideType: RideType,
  ): void {
    const isScheduled = rideType === RideType.SCHEDULED;
    void import('../../infrastructure/queues/notification.queue')
      .then(({ enqueueCustomerPush }) =>
        enqueueCustomerPush({
          customerId,
          title: isScheduled ? 'SCHEDULED RIDE' : 'Ride update',
          body: isScheduled
            ? 'No Pilot was available for your scheduled ride. Please reschedule or book again.'
            : 'No Pilot was available nearby. Please try again.',
          data: {
            type: isScheduled ? 'scheduled_no_pilot' : 'no_pilot',
            rideId,
            rideType,
          },
          idempotencyKey: `no_pilot:${rideId}`,
        }),
      )
      .catch(() => undefined);

    if (isScheduled) {
      void import('../scheduling/scheduled-reminders.service')
        .then(({ clearRideReminders }) => clearRideReminders(rideId))
        .catch(() => undefined);
    }
  }

  private noPilotMessage(mode: string): string {
    if (rideRequiresSheEligiblePilot(mode)) {
      return 'No eligible She Mode pilots are available nearby. Please try again shortly.';
    }
    if (rideIsSilverMode(mode)) {
      return 'No nearby Pilot is available right now. You have not been charged — please try again.';
    }
    return 'No nearby Pilot is available right now. Please try again.';
  }

  /**
   * Admin/dev diagnostic snapshot for a ride's dispatch state and nearby pilots.
   * Does not mutate ride state. Never includes tokens or OTPs.
   */
  async getDispatchDiagnostics(rideId: string) {
    const ride = await prisma.ride.findUnique({
      where: { id: rideId },
      include: {
        serviceCategory: { include: { vehicleCategory: true } },
        offers: {
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            pilotId: true,
            status: true,
            distanceM: true,
            etaSeconds: true,
            expiresAt: true,
            createdAt: true,
            respondedAt: true,
          },
        },
        events: {
          orderBy: { createdAt: 'asc' },
          take: 50,
          select: { type: true, fromStatus: true, toStatus: true, createdAt: true },
        },
      },
    });
    if (!ride) throw AppError.notFound('Ride not found');

    const sheRulesApply = rideRequiresSheEligiblePilot(ride.mode);
    const compatibleIds = await matchingService.resolveCompatibleCategoryIds(
      ride.serviceCategory.vehicleCategoryId,
    );

    const nearby = await locationsService.findNearbyPilots({
      latitude: Number(ride.pickupLat),
      longitude: Number(ride.pickupLng),
      requireSheEligible: sheRulesApply,
      vehicleCategoryIds: compatibleIds,
      limit: 20,
    });

    // Broader nearby (no She / category filter) for exclusion reasons in diagnostics.
    const nearbyAny = await locationsService.findNearbyPilots({
      latitude: Number(ride.pickupLat),
      longitude: Number(ride.pickupLng),
      limit: 20,
    });

    const pilotIds = nearbyAny.map((r) => r.pilot_id);
    const pilotRows = pilotIds.length
      ? await prisma.pilot.findMany({
          where: { id: { in: pilotIds } },
          include: { verification: true, availability: true },
        })
      : [];
    const pilotById = new Map(pilotRows.map((p) => [p.id, p]));

    const categoryById = await prisma.vehicleCategory.findMany({
      select: { id: true, code: true },
    });
    const codeById = new Map(categoryById.map((c) => [c.id, c.code]));
    const compatibleSet = new Set(compatibleIds ?? []);
    const requestedCode = ride.serviceCategory.vehicleCategory.code;

    const pilots = nearbyAny.map((row) => {
      const catId = row.category_id;
      const catCode = catId ? codeById.get(catId) ?? null : null;
      const ageSec = Math.max(
        0,
        Math.round((Date.now() - new Date(row.recorded_at).getTime()) / 1000),
      );
      const eligible = nearby.some((n) => n.pilot_id === row.pilot_id);
      const pilot = pilotById.get(row.pilot_id);
      let reason: string | null = null;
      if (!eligible) {
        if (ageSec > env().LOCATION_STALE_SECONDS) reason = 'STALE_LOCATION';
        else if (catId && compatibleSet.size && !compatibleSet.has(catId)) {
          reason = 'WRONG_CATEGORY';
        } else if (sheRulesApply && pilot) {
          const she = evaluateShePilotEligibility({
            gender: pilot.gender,
            sheEligible: pilot.sheEligible,
            status: pilot.status,
            verificationStatus: pilot.verification?.status ?? null,
            availabilityStatus: pilot.availability?.status ?? null,
          });
          reason = she.reason ?? 'MODE_INELIGIBLE';
        } else reason = 'FILTERED';
      }
      return {
        pilotId: row.pilot_id,
        distanceM: Number(row.distance_m),
        vehicleCategory: catCode,
        locationAgeSeconds: ageSec,
        gender: pilot?.gender ?? null,
        sheEligible: pilot?.sheEligible ?? row.she_eligible,
        verificationStatus: pilot?.verification?.status ?? null,
        eligible,
        reason,
      };
    });

    const redis = getRedis();
    const redisAttempts = Number((await redis.get(`dispatch:attempts:${rideId}`)) ?? 0);
    const attempts = Math.max(ride.dispatchAttemptCount ?? 0, redisAttempts);

    return {
      rideId,
      status: ride.status,
      rideMode: ride.mode,
      sheRulesApply,
      serviceCategory: ride.serviceCategory.code,
      requestedVehicleCategory: requestedCode,
      compatibleVehicleCategoryIds: compatibleIds ?? [],
      dispatchAttempts: attempts,
      maxRetries: dispatchMaxRetriesForMode(ride.mode),
      matchingRadiusMeters: env().MATCHING_RADIUS_METERS,
      locationFreshSeconds: env().LOCATION_FRESH_SECONDS,
      locationDegradedSeconds: env().LOCATION_DEGRADED_SECONDS,
      locationStaleSeconds: env().LOCATION_STALE_SECONDS,
      searchTimeoutSeconds: searchTimeoutSecondsForMode(ride.mode),
      nearbyPilots: nearbyAny.length,
      eligiblePilots: nearby.length,
      excludedCount: Math.max(0, nearbyAny.length - nearby.length),
      pilots,
      offers: ride.offers,
      recentEvents: ride.events,
    };
  }

  private async transition(
    rideId: string,
    to: RideStatus,
    actorType: string,
  ): Promise<void> {
    const ride = await prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride) return;
    if (!canTransition(ride.status, to)) {
      logger.warn({ from: ride.status, to, rideId }, 'Invalid ride transition skipped');
      return;
    }

    try {
      const { rideStateService } = await import('../rides/ride-state.service');
      await rideStateService.transition({
        rideId,
        to,
        actor: { type: actorType === 'system' ? 'system' : 'system' },
        eventType: `STATUS_${to}`,
        idempotent: true,
      });
    } catch (error) {
      logger.warn({ err: error, rideId, to }, 'Dispatch transition failed');
      return;
    }

    setImmediate(() => {
      void import('../heatmap/services/heatmap-demand.service')
        .then(({ heatmapDemandService }) =>
          heatmapDemandService.onRideStatusChange({
            rideId,
            status: to,
            pickupLat: Number(ride.pickupLat),
            pickupLng: Number(ride.pickupLng),
            categoryId: ride.serviceCategoryId,
            zoneId: ride.zoneId,
          }),
        )
        .catch(() => undefined);
    });
  }
}

export const dispatchService = new DispatchService();

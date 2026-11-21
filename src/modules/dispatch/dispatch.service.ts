import { AvailabilityStatus, RideOfferStatus, RideStatus } from '@prisma/client';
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

export class DispatchService {
  async startDispatch(rideId: string): Promise<void> {
    const ride = await prisma.ride.findUnique({
      where: { id: rideId },
      include: {
        customer: { include: { modeSetting: true } },
        serviceCategory: { include: { vehicleCategory: true } },
      },
    });

    if (!ride) throw AppError.notFound('Ride not found');
    if (ride.status !== RideStatus.REQUESTED && ride.status !== RideStatus.SEARCHING) {
      throw AppError.conflict(`Cannot dispatch ride in status ${ride.status}`);
    }

    logger.info(
      {
        event: 'DISPATCH_TRIGGERED',
        rideId,
        rideMode: ride.mode,
        customerId: ride.customerId,
        status: ride.status,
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
    const attempts = Number((await redis.get(attemptKey)) ?? 0);
    const maxRetries = dispatchMaxRetriesForMode(ride.mode);

    if (attempts >= maxRetries) {
      logger.info(
        {
          event: 'NO_PILOT_FOUND',
          rideId,
          rideMode: ride.mode,
          attempts,
          maxRetries,
          reason: 'max_retries',
        },
        'Dispatch exhausted retries',
      );
      await this.transition(rideId, RideStatus.NO_PILOT_FOUND, 'system');
      getSocketGateway()?.emitToCustomer(ride.customerId, 'customer:ride:status', {
        rideId,
        status: RideStatus.NO_PILOT_FOUND,
        message: this.noPilotMessage(ride.mode),
      });
      return;
    }

    await redis.incr(attemptKey);
    await redis.expire(attemptKey, 3600);

    const dispatchAttempt = attempts + 1;
    logger.info(
      { event: 'DISPATCH_WORKER_STARTED', rideId, rideMode: ride.mode, dispatchAttempt },
      'Dispatch attempt started',
    );

    const sheRulesApply = rideRequiresSheEligiblePilot(ride.mode);
    const sheFallbackPolicy =
      ride.customer.modeSetting?.sheFallbackPolicy ?? 'FAIL_WITH_MESSAGE';
    const candidates = await matchingService.findCandidates({
      pickup: { lat: Number(ride.pickupLat), lng: Number(ride.pickupLng) },
      mode: ride.mode,
      sheRulesApply,
      sheFallbackPolicy,
      vehicleCategoryId: ride.serviceCategory.vehicleCategoryId,
    });

    // Exclude pilots already offered this ride
    const priorOffers = await prisma.rideOffer.findMany({
      where: { rideId },
      select: { pilotId: true },
    });
    const offeredIds = new Set(priorOffers.map((o) => o.pilotId));
    const next = candidates.find((c) => !offeredIds.has(c.pilotId));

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
          excludedCount: priorOffers.length,
          priorOfferCount: priorOffers.length,
          eligibleRemaining: 0,
          sheRulesApply,
        },
        'No unused eligible pilots for this attempt',
      );

      if (failImmediately || attempts + 1 >= maxRetries) {
        logger.info(
          {
            event: 'NO_PILOT_FOUND',
            rideId,
            rideMode: ride.mode,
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
        getSocketGateway()?.emitToCustomer(ride.customerId, 'customer:ride:status', {
          rideId,
          status: RideStatus.NO_PILOT_FOUND,
          message: this.noPilotMessage(ride.mode),
        });
      } else {
        const delaySeconds = env().DISPATCH_RETRY_DELAY_SECONDS;
        const { enqueueDispatchRetry } = await import('../../infrastructure/queues/ride.queue');
        await enqueueDispatchRetry(rideId, delaySeconds);
        logger.info(
          {
            event: 'DISPATCH_JOB_CREATED',
            rideId,
            rideMode: ride.mode,
            job: 'dispatch-retry',
            delaySeconds,
          },
          'Dispatch retry enqueued',
        );
      }
      return;
    }

    const expiresAt = new Date(Date.now() + env().DISPATCH_OFFER_TIMEOUT_SECONDS * 1000);

    const offer = await prisma.$transaction(async (tx) => {
      await tx.ride.update({
        where: { id: rideId },
        data: { status: RideStatus.OFFERED },
      });

      await tx.rideEvent.create({
        data: {
          rideId,
          type: 'OFFER_CREATED',
          actorType: 'system',
          payload: { pilotId: next.pilotId, score: next.score },
        },
      });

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

    await enqueueOfferExpiry(offer.id, env().DISPATCH_OFFER_TIMEOUT_SECONDS);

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
        eligibleCandidateCount: candidates.length - offeredIds.size,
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
      }

      if (
        offer.ride.status !== RideStatus.OFFERED &&
        offer.ride.status !== RideStatus.SEARCHING
      ) {
        throw AppError.conflict(`Ride is no longer searchable (${offer.ride.status})`);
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

      await tx.pilotAvailability.update({
        where: { pilotId },
        data: { status: AvailabilityStatus.BUSY },
      });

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
        void import('../heatmap/services/heatmap-supply.service')
          .then(({ heatmapSupplyService }) =>
            heatmapSupplyService.onPilotAvailabilityChange({
              pilotId,
              status: AvailabilityStatus.BUSY,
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

    getSocketGateway()?.emitToPilot(pilotId, 'pilot:ride:rejected', {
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

  /** Expire rides stuck in search after per-mode search timeout (Silver gets a modest bonus). */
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
        requestedAt: { lt: fetchCutoff },
        pilotId: null,
      },
      take: 50,
      select: { id: true, customerId: true, status: true, mode: true, requestedAt: true },
    });

    const now = Date.now();
    let count = 0;
    for (const ride of candidates) {
      const timeoutMs = searchTimeoutSecondsForMode(ride.mode) * 1000;
      if (now - ride.requestedAt.getTime() < timeoutMs) continue;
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
        count += 1;
      } catch (error) {
        logger.warn({ err: error, rideId: ride.id }, 'Failed to expire stale search');
      }
    }
    return count;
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
    const attempts = Number((await redis.get(`dispatch:attempts:${rideId}`)) ?? 0);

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

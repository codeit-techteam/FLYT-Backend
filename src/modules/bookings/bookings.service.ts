import {
  CancelledBy,
  PaymentMethod,
  Prisma,
  RideStatus,
  RideType,
  SafetyAssistanceClosedReason,
  TimingPreference,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';
import {
  ACTIVE_RIDE_STATUSES,
  canTransition,
  CUSTOMER_CANCELLABLE,
  PILOT_CANCELLABLE,
} from '../../common/constants/ride';
import { RideEventType } from '../../common/constants/ride-events';
import { generateRideNumber } from '../../common/utils/crypto';
import { pricingService } from '../pricing/pricing.service';
import { dispatchService } from '../dispatch/dispatch.service';
import { getSocketGateway } from '../../config/socket';
import { logger } from '../../config/logger';
import type { ExperienceMode } from '@prisma/client';
import { asStoredPassenger, type StoredRidePassenger } from '../modes/rideSubject';
import { safetyAssistanceService } from '../safety-assistance/safety-assistance.service';
import { rideStateService } from '../rides/ride-state.service';
import { locationsService } from '../locations/locations.service';
import { env } from '../../config/env';
import {
  assertSchedulingEnabled,
  assertValidPickupTime,
  canCancelScheduledFree,
  computeScheduledDispatchAt,
  schedulePolicy,
} from '../scheduling/scheduling.policy';
import {
  assertCategoryAllowed,
  getScheduleSettings,
} from '../scheduling/schedule-settings.service';
import {
  clearRideReminders,
  scheduleRideReminders,
} from '../scheduling/scheduled-reminders.service';
import {
  enqueueCustomerPush,
  enqueuePush,
} from '../../infrastructure/queues/notification.queue';
import {
  cancelScheduledDispatch,
  enqueueScheduledDispatch,
} from '../../infrastructure/queues/ride.queue';

const rideDetailInclude = {
  pilot: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      gender: true,
      ratingAvg: true,
      avatarUrl: true,
      user: { select: { phone: true } },
    },
  },
  vehicle: true,
  serviceCategory: true,
  fareQuote: { include: { breakdown: true } },
  cancellation: true,
  payment: true,
  commission: true,
  rating: true,
  tips: { where: { status: 'PAID' as const }, orderBy: { createdAt: 'desc' as const }, take: 5 },
  offers: { orderBy: { createdAt: 'desc' as const }, take: 10 },
  events: { orderBy: { createdAt: 'asc' as const } },
} satisfies Prisma.RideInclude;

export class BookingsService {
  async createQuote(
    customerId: string,
    input: {
      serviceCategoryId: string;
      pickup: { lat: number; lng: number; address?: string };
      drop: { lat: number; lng: number; address?: string };
      mode?: ExperienceMode;
      passenger?: StoredRidePassenger | null;
      idempotencyKey?: string;
      scheduledPickupAt?: string;
      timingPreference?: TimingPreference;
      desiredArrivalAt?: string;
    },
  ) {
    return pricingService.quote({
      customerId,
      serviceCategoryId: input.serviceCategoryId,
      pickup: input.pickup,
      drop: input.drop,
      mode: input.mode,
      passenger: input.passenger,
      idempotencyKey: input.idempotencyKey,
      scheduledPickupAt: input.scheduledPickupAt,
      timingPreference: input.timingPreference,
      desiredArrivalAt: input.desiredArrivalAt,
    });
  }

  async createRateCard(
    customerId: string,
    input: {
      pickup: { lat: number; lng: number; address?: string };
      drop: { lat: number; lng: number; address?: string };
      mode?: ExperienceMode;
      passenger?: StoredRidePassenger | null;
      serviceCategoryCodes?: string[];
      scheduledPickupAt?: string;
      timingPreference?: TimingPreference;
      desiredArrivalAt?: string;
    },
  ) {
    return pricingService.quoteRateCard({
      customerId,
      pickup: input.pickup,
      drop: input.drop,
      mode: input.mode,
      passenger: input.passenger,
      serviceCategoryCodes: input.serviceCategoryCodes,
      scheduledPickupAt: input.scheduledPickupAt,
      timingPreference: input.timingPreference,
      desiredArrivalAt: input.desiredArrivalAt,
    });
  }

  async createRide(
    customerId: string,
    input: {
      quoteId: string;
      paymentMethod: 'RAZORPAY' | 'CASH';
      idempotencyKey?: string;
      pickupAddress?: string;
      dropAddress?: string;
      rideType?: RideType;
    },
  ) {
    if (input.idempotencyKey) {
      const existing = await prisma.ride.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      if (existing) return this.getRide(existing.id, customerId, 'customer');
    }

    const quote = await prisma.fareQuote.findUnique({
      where: { id: input.quoteId },
      include: { breakdown: true, ride: true },
    });

    if (!quote || quote.customerId !== customerId) {
      throw AppError.notFound('Fare quote not found');
    }
    if (quote.status === 'CANCELLED' || quote.status === 'SUPERSEDED') {
      throw AppError.badRequest('Fare quote is no longer valid');
    }
    if (quote.status === 'ACCEPTED' || quote.ride) {
      const prior = quote.ride;
      const terminalStatuses: RideStatus[] = [
        RideStatus.CANCELLED,
        RideStatus.EXPIRED,
        RideStatus.NO_PILOT_FOUND,
        RideStatus.REJECTED,
        RideStatus.COMPLETED,
        RideStatus.PAYMENT_PENDING,
        RideStatus.PAID,
        RideStatus.SETTLED,
      ];
      // Quote is 1:1 with a ride — cancelled/finished rides cannot reuse it.
      if (prior && terminalStatuses.includes(prior.status)) {
        throw AppError.conflict(
          'This fare was already used for a previous ride. Go back and get a new fare.',
          'CONFLICT',
        );
      }
      throw AppError.conflict('Ride already created for this quote');
    }
    if (quote.status === 'EXPIRED' || quote.expiresAt < new Date()) {
      if (quote.status !== 'EXPIRED') {
        await prisma.fareQuote.update({
          where: { id: quote.id },
          data: { status: 'EXPIRED' },
        });
      }
      throw AppError.badRequest('Fare quote has expired — request a new fare');
    }

    // Re-validate against the passenger frozen on the quote — not a new client claim.
    const quotedPassenger = asStoredPassenger(quote.passenger);
    if (quote.mode === 'SILVER' || quote.mode === 'SHE') {
      const { modesService } = await import('../modes/modes.service');
      const resolution = await modesService.resolveRideMode(customerId, quote.mode, quotedPassenger);
      if (resolution.effectiveMode !== quote.mode) {
        throw new AppError(
          'You are no longer eligible for this ride mode. Request a new fare.',
          403,
          'ELIGIBILITY_DENIED',
        );
      }
    }

    const isScheduled =
      input.rideType === RideType.SCHEDULED || quote.scheduledPickupAt != null;

    const scheduleSettings = isScheduled ? await getScheduleSettings() : null;
    if (isScheduled && scheduleSettings) {
      assertSchedulingEnabled(scheduleSettings);
      assertCategoryAllowed(scheduleSettings, quote.serviceCategoryId);
      if (!quote.scheduledPickupAt) {
        throw AppError.badRequest(
          'Scheduled rides require a quote with scheduledPickupAt — request a new fare',
          { code: 'SCHEDULE_QUOTE_REQUIRED' },
        );
      }
      assertValidPickupTime(quote.scheduledPickupAt);
    } else {
      const active = await prisma.ride.findFirst({
        where: {
          customerId,
          status: { in: ACTIVE_RIDE_STATUSES },
        },
      });
      if (active) {
        throw AppError.conflict('Customer already has an active ride');
      }
    }

    const scheduledPickupAt = isScheduled ? quote.scheduledPickupAt! : null;
    const scheduledDispatchAt = scheduledPickupAt
      ? computeScheduledDispatchAt(
          scheduledPickupAt,
          scheduleSettings?.dispatchLeadMinutes,
        )
      : null;
    const desiredArrivalAt =
      isScheduled && quote.timingPreference === TimingPreference.ARRIVE && scheduledPickupAt
        ? new Date(
            scheduledPickupAt.getTime() +
              Number(quote.durationMinutes) * 60_000 +
              (quote.arrivalBufferMinutes ?? schedulePolicy().arrivalBufferMinutes) * 60_000,
          )
        : null;

    let ride;
    try {
      ride = await prisma.$transaction(async (tx) => {
        const consumed = await tx.fareQuote.updateMany({
          where: {
            id: quote.id,
            status: 'ACTIVE',
            expiresAt: { gt: new Date() },
          },
          data: {
            status: 'ACCEPTED',
            acceptedAt: new Date(),
          },
        });
        if (consumed.count !== 1) {
          throw AppError.conflict('Fare quote was already consumed or expired');
        }

        const initialStatus = isScheduled ? RideStatus.SCHEDULED : RideStatus.REQUESTED;
        const { findCityForLatLngAsync } = await import('../geo/cities');
        const { findZoneContainingPoint } = await import('../service-areas/geometry');
        const pickupLat = Number(quote.pickupLat);
        const pickupLng = Number(quote.pickupLng);
        const pickupCity = await findCityForLatLngAsync(pickupLat, pickupLng);
        let zoneId: string | undefined;
        if (pickupCity) {
          const byPolygon = await findZoneContainingPoint({
            lat: pickupLat,
            lng: pickupLng,
            cityId: pickupCity.id,
          });
          if (byPolygon) {
            zoneId = byPolygon.id;
          } else {
            const zone = await tx.serviceZone.findFirst({
              where: {
                isActive: true,
                OR: [
                  { cityId: pickupCity.id },
                  { city: { equals: pickupCity.name, mode: 'insensitive' } },
                ],
              },
              orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
            });
            zoneId = zone?.id;
          }
        }

        const created = await tx.ride.create({
          data: {
            rideNumber: generateRideNumber(),
            customerId,
            serviceCategoryId: quote.serviceCategoryId,
            ...(zoneId ? { zoneId } : {}),
            fareQuoteId: quote.id,
            status: initialStatus,
            rideType: isScheduled ? RideType.SCHEDULED : RideType.IMMEDIATE,
            mode: quote.mode,
            paymentMethod: input.paymentMethod as PaymentMethod,
            pickupAddress: input.pickupAddress?.trim() || null,
            dropAddress: input.dropAddress?.trim() || null,
            pickupLat: quote.pickupLat,
            pickupLng: quote.pickupLng,
            dropLat: quote.dropLat,
            dropLng: quote.dropLng,
            distanceKm: quote.distanceKm,
            durationMinutes: quote.durationMinutes,
            estimatedFare: quote.estimatedFare,
            idempotencyKey: input.idempotencyKey,
            statusVersion: 0,
            scheduledPickupAt,
            desiredArrivalAt,
            timingPreference: quote.timingPreference,
            scheduledDispatchAt,
            schedulingMetadata: isScheduled
              ? ({
                  arrivalBufferMinutes:
                    quote.arrivalBufferMinutes ?? schedulePolicy().arrivalBufferMinutes,
                  freeCancelMinutes: schedulePolicy().freeCancelMinutes,
                  dispatchLeadMinutes: schedulePolicy().dispatchLeadMinutes,
                } as Prisma.InputJsonValue)
              : undefined,
            ...(quotedPassenger
              ? { passenger: JSON.parse(JSON.stringify(quotedPassenger)) as Prisma.InputJsonValue }
              : {}),
          },
        });

        await tx.rideEvent.create({
          data: {
            rideId: created.id,
            type: isScheduled ? RideEventType.SCHEDULED_CREATED : RideEventType.RIDE_CREATED,
            actorType: 'customer',
            actorId: customerId,
            fromStatus: null,
            toStatus: initialStatus,
            payload: {
              paymentMethod: input.paymentMethod,
              lockedFare: Number(quote.estimatedFare),
              surgeMultiplier: quote.breakdown
                ? Number(quote.breakdown.surgeMultiplier)
                : 1,
              surgePolicyVersion: quote.surgePolicyVersion,
              rideType: created.rideType,
              scheduledPickupAt: scheduledPickupAt?.toISOString() ?? null,
              scheduledDispatchAt: scheduledDispatchAt?.toISOString() ?? null,
            },
          },
        });

        return created;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002' &&
        input.idempotencyKey
      ) {
        const existing = await prisma.ride.findUnique({
          where: { idempotencyKey: input.idempotencyKey },
        });
        if (existing) return this.getRide(existing.id, customerId, 'customer');
      }
      throw error;
    }

    getSocketGateway()?.emitToCustomer(customerId, 'customer:ride:created', {
      rideId: ride.id,
      rideNumber: ride.rideNumber,
      status: ride.status,
      statusVersion: ride.statusVersion,
      rideType: ride.rideType,
      scheduledPickupAt: ride.scheduledPickupAt?.toISOString() ?? null,
    });

    if (isScheduled && scheduledDispatchAt && scheduledPickupAt) {
      await enqueueScheduledDispatch(ride.id, scheduledDispatchAt);
      await scheduleRideReminders({
        rideId: ride.id,
        customerId,
        scheduledPickupAt,
      }).catch((err) => {
        logger.error({ err, rideId: ride.id }, 'Failed to enqueue schedule reminders');
      });
      await enqueueCustomerPush({
        customerId,
        title: 'SCHEDULED RIDE',
        body: `Your ride is booked for ${scheduledPickupAt.toLocaleString('en-IN', {
          timeZone: 'Asia/Kolkata',
          dateStyle: 'medium',
          timeStyle: 'short',
        })}.`,
        data: {
          type: 'scheduled_created',
          rideId: ride.id,
        },
        idempotencyKey: `scheduled:created:${ride.id}`,
      }).catch(() => undefined);
      logger.info(
        {
          event: 'SCHEDULED_RIDE_CREATED',
          rideId: ride.id,
          customerId,
          scheduledPickupAt: scheduledPickupAt.toISOString(),
          scheduledDispatchAt: scheduledDispatchAt.toISOString(),
        },
        'Scheduled ride created — dispatch deferred',
      );
      getSocketGateway()?.emitToCustomer(customerId, 'customer:scheduled:created', {
        rideId: ride.id,
        scheduledPickupAt: scheduledPickupAt.toISOString(),
      });
      return this.getRide(ride.id, customerId, 'customer');
    }

    setImmediate(() => {
      void import('../heatmap/services/heatmap-demand.service')
        .then(({ heatmapDemandService }) =>
          heatmapDemandService.onRideStatusChange({
            rideId: ride.id,
            status: RideStatus.REQUESTED,
            pickupLat: Number(ride.pickupLat),
            pickupLng: Number(ride.pickupLng),
            categoryId: ride.serviceCategoryId,
            zoneId: ride.zoneId,
          }),
        )
        .catch(() => undefined);
    });

    logger.info(
      {
        event: 'RIDE_CREATED',
        rideId: ride.id,
        customerId,
        serviceCategoryId: ride.serviceCategoryId,
        status: ride.status,
      },
      'Ride created — triggering dispatch',
    );

    setImmediate(() => {
      void dispatchService.startDispatch(ride.id).catch((error) => {
        logger.error(
          { err: error, event: 'DISPATCH_TRIGGER_FAILED', rideId: ride.id, customerId },
          'Failed to start dispatch after ride creation',
        );
      });
    });

    return this.getRide(ride.id, customerId, 'customer');
  }

  async getActiveRide(customerId: string) {
    const ride = await prisma.ride.findFirst({
      where: {
        customerId,
        status: { in: ACTIVE_RIDE_STATUSES },
      },
      include: rideDetailInclude,
      orderBy: { createdAt: 'desc' },
    });
    if (!ride) return null;
    return rideStateService.sanitizeRide(ride as unknown as Record<string, unknown>);
  }

  async listCustomerRides(
    customerId: string,
    opts: {
      cursor?: string;
      limit?: number;
      status?: RideStatus;
      rideType?: RideType;
      statusGroup?: 'all' | 'completed' | 'cancelled' | 'scheduled';
    } = {},
  ) {
    const limit = Math.min(Math.max(opts.limit ?? 20, 1), 50);

    const COMPLETED_GROUP: RideStatus[] = [
      RideStatus.COMPLETED,
      RideStatus.PAYMENT_PENDING,
      RideStatus.PAID,
      RideStatus.SETTLED,
    ];
    const CANCELLED_GROUP: RideStatus[] = [
      RideStatus.CANCELLED,
      RideStatus.EXPIRED,
      RideStatus.NO_PILOT_FOUND,
      RideStatus.REJECTED,
    ];

    let statusFilter: Prisma.RideWhereInput = {};
    if (opts.status) {
      statusFilter = { status: opts.status };
    } else if (opts.statusGroup === 'completed') {
      statusFilter = { status: { in: COMPLETED_GROUP } };
    } else if (opts.statusGroup === 'cancelled') {
      statusFilter = { status: { in: CANCELLED_GROUP } };
    } else if (opts.statusGroup === 'scheduled') {
      statusFilter = {
        rideType: RideType.SCHEDULED,
        status: {
          in: [
            RideStatus.SCHEDULED,
            RideStatus.SEARCHING,
            RideStatus.OFFERED,
            RideStatus.ACCEPTED,
            RideStatus.ARRIVED,
          ],
        },
      };
    }

    const rides = await prisma.ride.findMany({
      where: {
        customerId,
        ...(opts.rideType && opts.statusGroup !== 'scheduled' ? { rideType: opts.rideType } : {}),
        ...statusFilter,
      },
      include: {
        pilot: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            ratingAvg: true,
            avatarUrl: true,
          },
        },
        vehicle: true,
        serviceCategory: true,
        fareQuote: { include: { breakdown: true } },
        cancellation: true,
        payment: true,
        rating: true,
        tips: { where: { status: 'PAID' }, orderBy: { createdAt: 'desc' }, take: 1 },
      },
      orderBy: { createdAt: 'desc' },
      take: limit + 1,
      ...(opts.cursor
        ? { cursor: { id: opts.cursor }, skip: 1 }
        : {}),
    });

    const hasMore = rides.length > limit;
    const items = hasMore ? rides.slice(0, limit) : rides;
    return {
      items: items.map((r) =>
        rideStateService.sanitizeRide(r as unknown as Record<string, unknown>),
      ),
      nextCursor: hasMore ? items[items.length - 1]?.id : null,
    };
  }

  async getRideStatus(rideId: string, requesterId?: string, role?: 'customer' | 'pilot' | 'admin') {
    const ride = await prisma.ride.findUnique({
      where: { id: rideId },
      select: {
        id: true,
        status: true,
        statusVersion: true,
        updatedAt: true,
        customerId: true,
        pilotId: true,
        completedAt: true,
        cancelledAt: true,
        finalFare: true,
      },
    });
    if (!ride) throw AppError.notFound('Ride not found');
    this.assertRideAccess(ride, requesterId, role);
    return {
      rideId: ride.id,
      status: ride.status,
      statusVersion: ride.statusVersion,
      updatedAt: ride.updatedAt,
      completedAt: ride.completedAt,
      cancelledAt: ride.cancelledAt,
      finalFare: ride.finalFare != null ? Number(ride.finalFare) : null,
    };
  }

  async getRideEvents(
    rideId: string,
    requesterId?: string,
    role?: 'customer' | 'pilot' | 'admin',
  ) {
    const ride = await prisma.ride.findUnique({
      where: { id: rideId },
      select: { id: true, customerId: true, pilotId: true },
    });
    if (!ride) throw AppError.notFound('Ride not found');
    this.assertRideAccess(ride, requesterId, role);

    const events = await prisma.rideEvent.findMany({
      where: { rideId },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        type: true,
        actorType: true,
        fromStatus: true,
        toStatus: true,
        payload: true,
        createdAt: true,
      },
    });
    return { rideId, events };
  }

  /**
   * Latest assigned Pilot GPS for a ride the caller owns.
   * Redis is the live fix; PostgreSQL is the fallback. No location is invented.
   */
  async getAssignedPilotLocation(
    rideId: string,
    requesterId?: string,
    role?: 'customer' | 'pilot' | 'admin',
  ) {
    const ride = await prisma.ride.findUnique({
      where: { id: rideId },
      select: { id: true, customerId: true, pilotId: true, status: true },
    });
    if (!ride) throw AppError.notFound('Ride not found');
    if (role !== 'admin') this.assertRideAccess(ride, requesterId, role);
    if (role === 'customer' && ride.customerId !== requesterId) {
      throw AppError.forbidden();
    }

    if (!ride.pilotId) {
      return {
        rideId: ride.id,
        pilotId: null,
        state: 'NOT_ASSIGNED' as const,
        location: null,
      };
    }

    const fix = await locationsService.readLatestPilotFix(ride.pilotId);
    if (!fix) {
      return {
        rideId: ride.id,
        pilotId: ride.pilotId,
        state: 'GPS_UNAVAILABLE' as const,
        location: null,
      };
    }

    const ageMs = Date.now() - Date.parse(fix.recordedAt);
    const stale = !Number.isFinite(ageMs) || ageMs > env().LOCATION_STALE_SECONDS * 1000;
    return {
      rideId: ride.id,
      pilotId: ride.pilotId,
      state: stale ? ('STALE' as const) : ('LIVE' as const),
      location: {
        latitude: fix.lat,
        longitude: fix.lng,
        heading: fix.heading ?? null,
        speedMps: fix.speedMps ?? null,
        accuracyM: fix.accuracyM ?? null,
        recordedAt: fix.recordedAt,
        status: fix.status ?? (stale ? 'STATIONARY' : 'MOVING'),
      },
    };
  }

  async getRide(rideId: string, requesterId?: string, role?: 'customer' | 'pilot' | 'admin') {
    const ride = await prisma.ride.findUnique({
      where: { id: rideId },
      include: rideDetailInclude,
    });

    if (!ride) throw AppError.notFound('Ride not found');
    this.assertRideAccess(ride, requesterId, role);
    const enriched = await this.enrichRideAddresses(ride);
    return rideStateService.sanitizeRide(enriched as unknown as Record<string, unknown>);
  }

  /**
   * Lazily reverse-geocode missing pickup/drop labels and persist them for history UI.
   * Failures are ignored so ride detail still returns.
   */
  private async enrichRideAddresses<T extends {
    id: string;
    pickupAddress: string | null;
    dropAddress: string | null;
    pickupLat: Prisma.Decimal | number;
    pickupLng: Prisma.Decimal | number;
    dropLat: Prisma.Decimal | number;
    dropLng: Prisma.Decimal | number;
  }>(ride: T): Promise<T> {
    if (ride.pickupAddress && ride.dropAddress) return ride;

    try {
      const { mapsService } = await import('../maps/services/maps.service');
      const data: { pickupAddress?: string; dropAddress?: string } = {};

      if (!ride.pickupAddress) {
        const reverse = await mapsService.reverseGeocode(
          Number(ride.pickupLat),
          Number(ride.pickupLng),
        );
        const label =
          reverse.formattedAddress ||
          [reverse.locality, reverse.city].filter(Boolean).join(', ');
        if (label) data.pickupAddress = String(label).slice(0, 500);
      }

      if (!ride.dropAddress) {
        const reverse = await mapsService.reverseGeocode(
          Number(ride.dropLat),
          Number(ride.dropLng),
        );
        const label =
          reverse.formattedAddress ||
          [reverse.locality, reverse.city].filter(Boolean).join(', ');
        if (label) data.dropAddress = String(label).slice(0, 500);
      }

      if (!Object.keys(data).length) return ride;

      await prisma.ride.update({ where: { id: ride.id }, data });
      return { ...ride, ...data };
    } catch {
      return ride;
    }
  }

  async cancelRide(
    rideId: string,
    actor: { customerId?: string; pilotId?: string; adminId?: string },
    reason?: { reasonCode?: string; reasonText?: string },
  ) {
    const ride = await prisma.ride.findUnique({
      where: { id: rideId },
      include: { cancellation: true },
    });
    if (!ride) throw AppError.notFound('Ride not found');

    if (actor.customerId && ride.customerId !== actor.customerId) {
      throw AppError.forbidden();
    }
    if (actor.pilotId && ride.pilotId !== actor.pilotId) {
      throw AppError.forbidden();
    }

    // Idempotent: already cancelled
    if (ride.status === RideStatus.CANCELLED) {
      return this.getRide(rideId);
    }

    if (!canTransition(ride.status, RideStatus.CANCELLED)) {
      throw new AppError(
        `Cannot cancel ride in status ${ride.status}`,
        409,
        'INVALID_STATE_TRANSITION',
      );
    }

    const cancelledBy: CancelledBy = actor.adminId
      ? CancelledBy.ADMIN
      : actor.pilotId
        ? CancelledBy.PILOT
        : CancelledBy.CUSTOMER;

    if (cancelledBy === CancelledBy.CUSTOMER && !CUSTOMER_CANCELLABLE.includes(ride.status)) {
      throw new AppError(
        'Customers cannot cancel after the trip has started',
        409,
        'INVALID_STATE_TRANSITION',
      );
    }
    if (cancelledBy === CancelledBy.PILOT && !PILOT_CANCELLABLE.includes(ride.status)) {
      throw new AppError(
        'Pilot cannot cancel in the current ride status',
        409,
        'INVALID_STATE_TRANSITION',
      );
    }

    const statusAtCancel = ride.status;
    const scheduleSettings =
      ride.rideType === RideType.SCHEDULED ? await getScheduleSettings() : null;
    const feeAmount =
      ride.rideType === RideType.SCHEDULED &&
      ride.scheduledPickupAt &&
      cancelledBy === CancelledBy.CUSTOMER &&
      scheduleSettings &&
      !canCancelScheduledFree(
        ride.scheduledPickupAt,
        new Date(),
        scheduleSettings.freeCancelMinutes,
      )
        ? scheduleSettings.lateCancelFee
        : 0;

    // Capture offer recipients before invalidating — they need realtime cancel too.
    const pendingOffers = await prisma.rideOffer.findMany({
      where: { rideId, status: 'PENDING' },
      select: { id: true, pilotId: true },
    });
    const notifyPilotIds = [
      ...new Set(
        [ride.pilotId, ...pendingOffers.map((o) => o.pilotId)].filter(
          (id): id is string => Boolean(id),
        ),
      ),
    ];

    if (ride.rideType === RideType.SCHEDULED) {
      await cancelScheduledDispatch(rideId);
      await clearRideReminders(rideId);
    }

    await prisma.$transaction(async (tx) => {
      const result = await rideStateService.transitionInTx(tx, {
        rideId,
        to: RideStatus.CANCELLED,
        actor: {
          type:
            cancelledBy === CancelledBy.ADMIN
              ? 'admin'
              : cancelledBy === CancelledBy.PILOT
                ? 'pilot'
                : 'customer',
          id: actor.adminId ?? actor.pilotId ?? actor.customerId,
        },
        eventType: RideEventType.RIDE_CANCELLED,
        payload: { ...reason, statusAtCancel, cancelledBy, feeAmount },
        data: {
          startOtpHash: null,
          startOtpExpiresAt: null,
          startOtpAttempts: 0,
        },
        idempotent: true,
        silent: true,
      });

      if (!result.alreadyAtTarget || !ride.cancellation) {
        await tx.rideCancellation.upsert({
          where: { rideId },
          create: {
            rideId,
            cancelledBy,
            statusAtCancel,
            reasonCode: reason?.reasonCode,
            reasonText: reason?.reasonText,
            feeAmount,
          },
          update: {},
        });
      }

      await tx.rideOffer.updateMany({
        where: { rideId, status: 'PENDING' },
        data: { status: 'CANCELLED', respondedAt: new Date() },
      });

      if (ride.pilotId) {
        await tx.pilotAvailability.updateMany({
          where: { pilotId: ride.pilotId },
          data: { status: 'ONLINE' },
        });
      }
    });

    const cancelled = await prisma.ride.findUniqueOrThrow({ where: { id: rideId } });
    rideStateService.emitLifecycle(cancelled, statusAtCancel, {
      to: RideStatus.CANCELLED,
      payload: {
        ...reason,
        cancelledBy,
        reasonCode: reason?.reasonCode,
        reasonText: reason?.reasonText,
      },
      notifyPilotIds,
    });

    // Clear OTP cache
    void import('../trips/trips.service')
      .then(({ tripsService }) => tripsService.clearPickupOtpCache(rideId))
      .catch(() => undefined);

    setImmediate(() => {
      void import('../heatmap/services/heatmap-demand.service')
        .then(({ heatmapDemandService }) =>
          heatmapDemandService.onRideStatusChange({
            rideId,
            status: RideStatus.CANCELLED,
            pickupLat: Number(ride.pickupLat),
            pickupLng: Number(ride.pickupLng),
            categoryId: ride.serviceCategoryId,
            zoneId: ride.zoneId,
          }),
        )
        .catch(() => undefined);
      if (ride.pilotId) {
        void import('../heatmap/services/heatmap-supply.service')
          .then(({ heatmapSupplyService }) =>
            heatmapSupplyService.onPilotAvailabilityChange({
              pilotId: ride.pilotId!,
              status: 'ONLINE',
            }),
          )
          .catch(() => undefined);
      }
    });

    await safetyAssistanceService.closeSessionsForRide(
      rideId,
      SafetyAssistanceClosedReason.RIDE_CANCELLED,
    );

    if (ride.rideType === RideType.SCHEDULED) {
      void enqueueCustomerPush({
        customerId: ride.customerId,
        title: 'SCHEDULED RIDE',
        body: 'Your scheduled ride was cancelled.',
        data: { type: 'scheduled_cancelled', rideId },
        idempotencyKey: `scheduled:cancelled:${rideId}:${statusAtCancel}`,
      }).catch(() => undefined);

      if (ride.pilotId) {
        const pilot = await prisma.pilot.findUnique({
          where: { id: ride.pilotId },
          select: { userId: true },
        });
        if (pilot?.userId) {
          void enqueuePush({
            userId: pilot.userId,
            title: 'SCHEDULED RIDE',
            body: 'A scheduled ride assigned to you was cancelled.',
            data: { type: 'scheduled_cancelled', rideId },
            idempotencyKey: `scheduled:cancelled:pilot:${rideId}`,
          }).catch(() => undefined);
        }
      }
    }

    return this.getRide(rideId);
  }

  /**
   * Reschedule a future booking: consume a new scheduled quote, replace dispatch job.
   * Only allowed while still in SCHEDULED (before dispatch starts).
   */
  async rescheduleRide(
    rideId: string,
    customerId: string,
    input: {
      quoteId: string;
      note?: string;
    },
  ) {
    const scheduleSettings = await getScheduleSettings();
    assertSchedulingEnabled(scheduleSettings);
    const ride = await prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride) throw AppError.notFound('Ride not found');
    if (ride.customerId !== customerId) throw AppError.forbidden();
    if (ride.rideType !== RideType.SCHEDULED || ride.status !== RideStatus.SCHEDULED) {
      throw AppError.conflict(
        'Only upcoming scheduled rides can be rescheduled',
        'INVALID_STATE_TRANSITION',
      );
    }

    const meta =
      typeof ride.schedulingMetadata === 'object' && ride.schedulingMetadata
        ? (ride.schedulingMetadata as { rescheduleCount?: number })
        : {};
    const rescheduleCount = Number(meta.rescheduleCount ?? 0);
    if (rescheduleCount >= scheduleSettings.maxReschedules) {
      throw AppError.badRequest(
        `Maximum of ${scheduleSettings.maxReschedules} reschedules reached`,
        { code: 'SCHEDULE_MAX_RESCHEDULES' },
      );
    }
    if (ride.scheduledPickupAt) {
      const cutoffMs = scheduleSettings.rescheduleCutoffMinutes * 60_000;
      if (ride.scheduledPickupAt.getTime() - Date.now() < cutoffMs) {
        throw AppError.badRequest(
          `Reschedule is not allowed within ${scheduleSettings.rescheduleCutoffMinutes} minutes of pickup`,
          { code: 'SCHEDULE_RESCHEDULE_CUTOFF' },
        );
      }
    }

    const quote = await prisma.fareQuote.findUnique({
      where: { id: input.quoteId },
      include: { breakdown: true, ride: true },
    });
    if (!quote || quote.customerId !== customerId) {
      throw AppError.notFound('Fare quote not found');
    }
    if (!quote.scheduledPickupAt) {
      throw AppError.badRequest('Reschedule requires a scheduled fare quote', {
        code: 'SCHEDULE_QUOTE_REQUIRED',
      });
    }
    if (quote.status === 'EXPIRED' || quote.expiresAt < new Date()) {
      throw AppError.badRequest('Fare quote has expired — request a new fare');
    }
    if (quote.status === 'ACCEPTED' || quote.ride) {
      throw AppError.conflict('Fare quote was already used');
    }
    assertCategoryAllowed(scheduleSettings, quote.serviceCategoryId);
    assertValidPickupTime(quote.scheduledPickupAt);

    const scheduledDispatchAt = computeScheduledDispatchAt(
      quote.scheduledPickupAt,
      scheduleSettings.dispatchLeadMinutes,
    );
    const previousPickup = ride.scheduledPickupAt;

    await cancelScheduledDispatch(rideId);
    await clearRideReminders(rideId);

    await prisma.$transaction(async (tx) => {
      const consumed = await tx.fareQuote.updateMany({
        where: {
          id: quote.id,
          status: 'ACTIVE',
          expiresAt: { gt: new Date() },
        },
        data: { status: 'ACCEPTED', acceptedAt: new Date() },
      });
      if (consumed.count !== 1) {
        throw AppError.conflict('Fare quote was already consumed or expired');
      }

      if (ride.fareQuoteId) {
        await tx.fareQuote.updateMany({
          where: { id: ride.fareQuoteId, status: 'ACCEPTED' },
          data: { status: 'SUPERSEDED' },
        });
      }

      await tx.ride.update({
        where: { id: rideId },
        data: {
          fareQuoteId: quote.id,
          serviceCategoryId: quote.serviceCategoryId,
          mode: quote.mode,
          pickupLat: quote.pickupLat,
          pickupLng: quote.pickupLng,
          dropLat: quote.dropLat,
          dropLng: quote.dropLng,
          distanceKm: quote.distanceKm,
          durationMinutes: quote.durationMinutes,
          estimatedFare: quote.estimatedFare,
          scheduledPickupAt: quote.scheduledPickupAt,
          timingPreference: quote.timingPreference,
          scheduledDispatchAt,
          dispatchStartedAt: null,
          schedulingMetadata: {
            ...(typeof ride.schedulingMetadata === 'object' && ride.schedulingMetadata
              ? (ride.schedulingMetadata as object)
              : {}),
            note: input.note,
            previousPickupAt: previousPickup?.toISOString() ?? null,
            rescheduledAt: new Date().toISOString(),
            rescheduleCount: rescheduleCount + 1,
          } as Prisma.InputJsonValue,
        },
      });

      await tx.rideEvent.create({
        data: {
          rideId,
          type: RideEventType.SCHEDULED_RESCHEDULED,
          actorType: 'customer',
          actorId: customerId,
          fromStatus: RideStatus.SCHEDULED,
          toStatus: RideStatus.SCHEDULED,
          payload: {
            previousPickupAt: previousPickup?.toISOString() ?? null,
            scheduledPickupAt: quote.scheduledPickupAt!.toISOString(),
            scheduledDispatchAt: scheduledDispatchAt.toISOString(),
            quoteId: quote.id,
            rescheduleCount: rescheduleCount + 1,
          },
        },
      });
    });

    await enqueueScheduledDispatch(rideId, scheduledDispatchAt);
    await scheduleRideReminders({
      rideId,
      customerId,
      scheduledPickupAt: quote.scheduledPickupAt!,
    });

    void enqueueCustomerPush({
      customerId,
      title: 'SCHEDULED RIDE',
      body: `Your ride was rescheduled to ${quote.scheduledPickupAt!.toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        dateStyle: 'medium',
        timeStyle: 'short',
      })}.`,
      data: { type: 'scheduled_rescheduled', rideId },
      idempotencyKey: `scheduled:rescheduled:${rideId}:${quote.scheduledPickupAt!.toISOString()}`,
    }).catch(() => undefined);

    getSocketGateway()?.emitToCustomer(customerId, 'customer:scheduled:updated', {
      rideId,
      scheduledPickupAt: quote.scheduledPickupAt!.toISOString(),
    });

    return this.getRide(rideId, customerId, 'customer');
  }

  private assertRideAccess(
    ride: { customerId: string; pilotId: string | null },
    requesterId?: string,
    role?: 'customer' | 'pilot' | 'admin',
  ): void {
    if (role === 'customer' && ride.customerId !== requesterId) {
      throw AppError.forbidden();
    }
    if (role === 'pilot' && ride.pilotId !== requesterId) {
      throw AppError.forbidden();
    }
  }
}

export const bookingsService = new BookingsService();

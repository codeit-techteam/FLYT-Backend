import express, { Router } from 'express';
import { UserType, type Ride, type RideOffer } from '@prisma/client';
import { z } from 'zod';
import { authenticate, authorize } from '../../common/middleware/authenticate';
import { validateRequest } from '../../common/middleware/validateRequest';
import { AppError } from '../../common/errors/AppError';
import { sendSuccess } from '../../common/utils/response';
import { prisma } from '../../config/database';
import { pilotsService } from './pilots.service';
import { dispatchService } from '../dispatch/dispatch.service';
import { tripsService } from '../trips/trips.service';
import { bookingsService } from '../bookings/bookings.service';
import { buildPilotEarnings, earningsPeriodStart } from './pilot-earnings';
import { toMissedOfferTrip, toPilotTripHistory } from './pilot-trip-history';

/**
 * Compatibility layer for FLYT-Pilot HTTP adapters (docs/DISPATCH_API.md, TRIP_LIFECYCLE_API.md).
 * Canonical REST paths remain under /pilots and /rides; these aliases preserve the Pilot app contract.
 */

const locationBody = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  recordedAt: z.string().optional(),
  heading: z.number().optional(),
  speedMps: z.number().optional(),
  accuracyM: z.number().optional(),
});

function mapRideStatus(status: string): string {
  switch (status) {
    case 'OFFERED':
      return 'offered';
    case 'ACCEPTED':
      return 'accepted';
    case 'ARRIVED':
      return 'awaiting_rider_verification';
    case 'IN_PROGRESS':
      return 'in_progress';
    case 'COMPLETED':
    case 'PAYMENT_PENDING':
    case 'PAID':
    case 'SETTLED':
      return 'completed';
    case 'CANCELLED':
      return 'cancelled';
    default:
      return status.toLowerCase();
  }
}

function toOfferContract(
  offer: RideOffer & { ride?: Ride | null },
  ride?: Ride | null,
) {
  const r = ride ?? offer.ride;
  const pickup = r
    ? {
        latitude: Number(r.pickupLat),
        longitude: Number(r.pickupLng),
        address: r.pickupAddress,
        label: r.pickupAddress ?? 'Pickup',
      }
    : undefined;
  const drop = r
    ? {
        latitude: Number(r.dropLat),
        longitude: Number(r.dropLng),
        address: r.dropAddress,
        label: r.dropAddress ?? 'Drop',
      }
    : undefined;
  const estimatedFare = r ? Number(r.estimatedFare) : undefined;
  const distanceM = offer.distanceM ? Number(offer.distanceM) : undefined;
  const etaSeconds = offer.etaSeconds ?? undefined;

  return {
    offerId: offer.id,
    rideId: offer.rideId,
    status: mapRideStatus(r?.status ?? 'OFFERED'),
    expiresAt: offer.expiresAt.toISOString(),
    estimatedFare,
    // Pilot app contract aliases
    estimatedFareINR: estimatedFare,
    currency: r?.currency ?? 'INR',
    mode: r?.mode ?? 'STANDARD',
    dispatchMode: String(r?.mode ?? 'STANDARD').toLowerCase(),
    rideType: r?.rideType ?? 'IMMEDIATE',
    scheduledPickupAt: r?.scheduledPickupAt?.toISOString() ?? null,
    timingPreference: r?.timingPreference ?? null,
    tripDurationMinutes: r?.durationMinutes != null ? Number(r.durationMinutes) : null,
    tripDistanceKm: r?.distanceKm != null ? Number(r.distanceKm) : null,
    pickup,
    drop,
    dropoff: drop,
    etaSeconds,
    distanceM,
    pickupEtaMin: etaSeconds != null ? Math.max(1, Math.round(etaSeconds / 60)) : undefined,
    pickupDistanceKm: distanceM != null ? distanceM / 1000 : undefined,
    score: offer.score ? Number(offer.score) : undefined,
  };
}

async function loadRideContract(
  rideId: string,
  pilotId: string,
  /** Prefer the RideOffer UUID that produced this assignment — never remap to Ride.id. */
  preferredOfferId?: string,
) {
  const ride = await prisma.ride.findUnique({
    where: { id: rideId },
    include: {
      customer: { select: { firstName: true, lastName: true } },
      vehicle: true,
      fareQuote: { include: { breakdown: true } },
      commission: true,
    },
  });
  if (!ride || ride.pilotId !== pilotId) {
    throw AppError.forbidden('Ride not assigned to this pilot');
  }

  // Preserve canonical offer identity so Pilot reconcile can match accept → current ride.
  let offerId = preferredOfferId;
  if (!offerId) {
    const acceptedOffer = await prisma.rideOffer.findFirst({
      where: { rideId, pilotId, status: 'ACCEPTED' },
      orderBy: { respondedAt: 'desc' },
      select: { id: true },
    });
    offerId = acceptedOffer?.id;
  }
  if (!offerId) {
    offerId = rideId;
  }

  const pickup = {
    latitude: Number(ride.pickupLat),
    longitude: Number(ride.pickupLng),
    address: ride.pickupAddress,
    label: ride.pickupAddress ?? 'Pickup',
  };
  const drop = {
    latitude: Number(ride.dropLat),
    longitude: Number(ride.dropLng),
    address: ride.dropAddress,
    label: ride.dropAddress ?? 'Drop',
  };
  const estimatedFare = Number(ride.estimatedFare);
  const pilotPayable = ride.commission ? Number(ride.commission.pilotPayable) : undefined;

  return {
    offerId,
    rideId: ride.id,
    status: mapRideStatus(ride.status),
    estimatedFare,
    estimatedFareINR: estimatedFare,
    estimatedPayoutINR: pilotPayable,
    finalFare: ride.finalFare != null ? Number(ride.finalFare) : undefined,
    currency: ride.currency,
    mode: ride.mode,
    dispatchMode: String(ride.mode).toLowerCase(),
    rideType: ride.rideType,
    scheduledPickupAt: ride.scheduledPickupAt?.toISOString() ?? null,
    timingPreference: ride.timingPreference ?? null,
    tripDurationMinutes: ride.durationMinutes != null ? Number(ride.durationMinutes) : null,
    tripDistanceKm: ride.distanceKm != null ? Number(ride.distanceKm) : null,
    pickup,
    drop,
    dropoff: drop,
    customerName: [ride.customer.firstName, ride.customer.lastName].filter(Boolean).join(' ') || 'Customer',
    riderDisplayName:
      [ride.customer.firstName, ride.customer.lastName].filter(Boolean).join(' ') || 'Customer',
    fareBreakdown: ride.fareQuote?.breakdown
      ? {
          base: Number(ride.fareQuote.breakdown.baseFare),
          distance: Number(ride.fareQuote.breakdown.distanceCharge),
          time: Number(ride.fareQuote.breakdown.timeCharge),
          discount: Number(ride.fareQuote.breakdown.discountAmount),
          total: Number(ride.fareQuote.breakdown.total),
          grossFare: Number(ride.fareQuote.breakdown.total),
          platformFee: ride.commission ? Number(ride.commission.commissionAmount) : 0,
          netPayout: pilotPayable,
        }
      : undefined,
    pilotPayable,
  };
}

export const pilotCompatRouter = Router();

pilotCompatRouter.use(authenticate, authorize(UserType.PILOT));

pilotCompatRouter.post('/dispatch/online', async (req, res, next) => {
  try {
    if (!req.user?.pilotId) throw AppError.forbidden();
    const body = locationBody.partial({ latitude: true, longitude: true }).parse(req.body ?? {});
    const result = await pilotsService.goOnline(
      req.user.pilotId,
      body.latitude != null && body.longitude != null
        ? {
            latitude: body.latitude,
            longitude: body.longitude,
            heading: body.heading,
            speedMps: body.speedMps,
          }
        : undefined,
    );
    sendSuccess(res, {
      confirmed: true,
      sessionId: req.user.pilotId,
      message: null,
      status: result.status,
    });
  } catch (error) {
    next(error);
  }
});

pilotCompatRouter.post('/dispatch/offline', async (req, res, next) => {
  try {
    if (!req.user?.pilotId) throw AppError.forbidden();
    await pilotsService.goOffline(req.user.pilotId);
    sendSuccess(res, { confirmed: true });
  } catch (error) {
    next(error);
  }
});

pilotCompatRouter.get('/dispatch/availability', async (req, res, next) => {
  try {
    if (!req.user?.pilotId) throw AppError.forbidden();
    const me = await pilotsService.getMe(req.user.pilotId);
    sendSuccess(res, {
      online: me.availability?.status === 'ONLINE' || me.availability?.status === 'BUSY',
      sessionId: req.user.pilotId,
      dispatchMode: 'standard',
      updatedAt: me.availability?.updatedAt?.toISOString() ?? new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
});

pilotCompatRouter.post(
  '/dispatch/location',
  validateRequest({ body: locationBody }),
  async (req, res, next) => {
    try {
      if (!req.user?.pilotId) throw AppError.forbidden();
      await pilotsService.updateLocation(req.user.pilotId, req.body);
      sendSuccess(res, { updated: true });
    } catch (error) {
      next(error);
    }
  },
);

pilotCompatRouter.get('/dispatch/offers/pending', async (req, res, next) => {
  try {
    if (!req.user?.pilotId) throw AppError.forbidden();
    const offers = await prisma.rideOffer.findMany({
      where: {
        pilotId: req.user.pilotId,
        status: 'PENDING',
        expiresAt: { gt: new Date() },
      },
      include: { ride: true },
      orderBy: { createdAt: 'desc' },
    });
    sendSuccess(res, { offers: offers.map((o) => toOfferContract(o, o.ride)) });
  } catch (error) {
    next(error);
  }
});

pilotCompatRouter.get('/dispatch/current-ride', async (req, res, next) => {
  try {
    if (!req.user?.pilotId) throw AppError.forbidden();
    const ride = await prisma.ride.findFirst({
      where: {
        pilotId: req.user.pilotId,
        status: { in: ['ACCEPTED', 'ARRIVED', 'IN_PROGRESS'] },
      },
      orderBy: { updatedAt: 'desc' },
    });
    sendSuccess(res, {
      ride: ride ? await loadRideContract(ride.id, req.user.pilotId) : null,
    });
  } catch (error) {
    next(error);
  }
});

pilotCompatRouter.post(
  '/dispatch/offers/accept',
  validateRequest({ body: z.object({ offerId: z.string().uuid() }) }),
  async (req, res, next) => {
    try {
      if (!req.user?.pilotId) throw AppError.forbidden();
      const offerId = req.body.offerId as string;
      const { rideId } = await dispatchService.acceptOffer(offerId, req.user.pilotId);
      sendSuccess(res, {
        ride: await loadRideContract(rideId, req.user.pilotId, offerId),
      });
    } catch (error) {
      next(error);
    }
  },
);

pilotCompatRouter.post(
  '/dispatch/offers/decline',
  validateRequest({ body: z.object({ offerId: z.string().uuid() }) }),
  async (req, res, next) => {
    try {
      if (!req.user?.pilotId) throw AppError.forbidden();
      await dispatchService.rejectOffer(req.body.offerId, req.user.pilotId);
      sendSuccess(res, { confirmed: true });
    } catch (error) {
      next(error);
    }
  },
);

pilotCompatRouter.post('/trips/:rideId/arrive', async (req, res, next) => {
  try {
    if (!req.user?.pilotId) throw AppError.forbidden();
    await tripsService.markArrived(req.params.rideId!, req.user.pilotId);
    sendSuccess(res, { ride: await loadRideContract(req.params.rideId!, req.user.pilotId) });
  } catch (error) {
    next(error);
  }
});

pilotCompatRouter.post(
  '/trips/:rideId/verify-otp',
  validateRequest({ body: z.object({ otp: z.string().min(4).max(8) }) }),
  async (req, res, next) => {
    try {
      if (!req.user?.pilotId) throw AppError.forbidden();
      // Pilot app treats successful OTP as trip start
      await tripsService.startTrip(req.params.rideId!, req.user.pilotId, req.body.otp);
      sendSuccess(res, { ride: await loadRideContract(req.params.rideId!, req.user.pilotId) });
    } catch (error) {
      next(error);
    }
  },
);

pilotCompatRouter.post('/trips/:rideId/complete', async (req, res, next) => {
  try {
    if (!req.user?.pilotId) throw AppError.forbidden();
    await tripsService.completeTrip(req.params.rideId!, req.user.pilotId, {
      paymentMethod: req.body?.paymentMethod,
    });
    sendSuccess(res, { ride: await loadRideContract(req.params.rideId!, req.user.pilotId) });
  } catch (error) {
    next(error);
  }
});

pilotCompatRouter.post('/trips/:rideId/cancel', async (req, res, next) => {
  try {
    if (!req.user?.pilotId) throw AppError.forbidden();
    await bookingsService.cancelRide(
      req.params.rideId!,
      { pilotId: req.user.pilotId },
      {
        reasonCode: req.body?.reasonId,
        reasonText: req.body?.reasonLabel ?? req.body?.note,
      },
    );
    sendSuccess(res, { ride: await loadRideContract(req.params.rideId!, req.user.pilotId) });
  } catch (error) {
    next(error);
  }
});

pilotCompatRouter.get('/trips', async (req, res, next) => {
  try {
    if (!req.user?.pilotId) throw AppError.forbidden();
    const pilotId = req.user.pilotId;
    const [rides, offers] = await Promise.all([
      prisma.ride.findMany({
        where: {
          pilotId,
          status: {
            in: [
              'COMPLETED',
              'PAYMENT_PENDING',
              'PAID',
              'SETTLED',
              'CANCELLED',
              'REJECTED',
              'EXPIRED',
              'NO_PILOT_FOUND',
            ],
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
        include: {
          commission: true,
          payment: { select: { status: true } },
          cashCollection: { select: { id: true } },
          serviceCategory: { select: { name: true, code: true } },
          tips: { select: { amount: true, status: true } },
        },
      }),
      prisma.rideOffer.findMany({
        where: { pilotId, status: { in: ['EXPIRED', 'REJECTED', 'CANCELLED'] } },
        orderBy: { createdAt: 'desc' },
        take: 30,
        include: {
          ride: {
            include: {
              serviceCategory: { select: { name: true, code: true } },
            },
          },
        },
      }),
    ]);

    const assignedIds = new Set(rides.map((ride) => ride.id));
    const missed = offers
      .filter((offer) => offer.ride && !assignedIds.has(offer.ride.id))
      .map((offer) =>
        toMissedOfferTrip({
          id: offer.id,
          status: offer.status,
          createdAt: offer.createdAt,
          ride: offer.ride,
        }),
      );

    const trips = [...rides.map((ride) => toPilotTripHistory(ride)), ...missed].sort(
      (a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt),
    );

    sendSuccess(res, { trips });
  } catch (error) {
    next(error);
  }
});

pilotCompatRouter.get('/earnings', async (req, res, next) => {
  try {
    if (!req.user?.pilotId) throw AppError.forbidden();
    const period = String(req.query.period ?? 'today');
    const since = earningsPeriodStart(period);
    const [rides, availability] = await Promise.all([
      prisma.ride.findMany({
        where: {
          pilotId: req.user.pilotId,
          status: { in: ['COMPLETED', 'PAYMENT_PENDING', 'PAID', 'SETTLED'] },
          completedAt: { not: null, gte: since },
        },
        orderBy: { completedAt: 'desc' },
        take: 400,
        include: {
          commission: true,
          tips: { select: { amount: true, status: true } },
        },
      }),
      prisma.pilotAvailability.findUnique({
        where: { pilotId: req.user.pilotId },
        select: { status: true, lastOnlineAt: true },
      }),
    ]);
    sendSuccess(
      res,
      buildPilotEarnings(period, rides, new Date(), {
        status: availability?.status,
        lastOnlineAt: availability?.lastOnlineAt,
      }),
    );
  } catch (error) {
    next(error);
  }
});

const identitySelfieBody = z.object({
  imageBase64: z.string().min(32).max(10_000_000),
  mimeType: z.string().min(3).max(128).default('image/jpeg'),
  fileName: z.string().min(1).max(200).optional(),
});

function imageMime(header: unknown): string {
  const type = String(header ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  return type.startsWith('image/') ? type : 'image/jpeg';
}

pilotCompatRouter.post(
  '/identity-selfie',
  express.raw({
    type: (req) => {
      const type = String(req.headers['content-type'] ?? '').toLowerCase();
      return (
        type.startsWith('image/') ||
        type.startsWith('application/octet-stream') ||
        type === ''
      );
    },
    limit: '6mb',
  }),
  (req, res, next) => {
    if (Buffer.isBuffer(req.body)) {
      next();
      return;
    }
    validateRequest({ body: identitySelfieBody })(req, res, next);
  },
  async (req, res, next) => {
    try {
      if (!req.user?.pilotId) throw AppError.forbidden();
      const result = Buffer.isBuffer(req.body)
        ? await pilotsService.storeIdentitySelfie(
            req.user.pilotId,
            req.body,
            imageMime(req.headers['content-type']),
            typeof req.headers['x-file-name'] === 'string' ? req.headers['x-file-name'] : undefined,
          )
        : await pilotsService.uploadIdentitySelfie(req.user.pilotId, req.body);
      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  },
);

pilotCompatRouter.get('/payouts', async (req, res, next) => {
  try {
    if (!req.user?.pilotId) throw AppError.forbidden();
    const payouts = await prisma.pilotPayout.findMany({
      where: { pilotId: req.user.pilotId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    sendSuccess(res, {
      payouts: payouts.map((p) => ({
        id: p.id,
        amount: Number(p.amount),
        currency: p.currency,
        status: p.status === 'CANCELLED' ? 'failed' : p.status.toLowerCase(),
        date: (p.processedAt ?? p.createdAt).toISOString(),
        destinationMasked: 'Bank account',
        referenceId: p.reference ?? p.id.slice(0, 8).toUpperCase(),
        periodStart: p.periodStart.toISOString(),
        periodEnd: p.periodEnd.toISOString(),
        processedAt: p.processedAt?.toISOString() ?? null,
      })),
    });
  } catch (error) {
    next(error);
  }
});


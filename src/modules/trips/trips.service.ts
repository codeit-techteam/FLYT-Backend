import { PaymentMethod, RideStatus, SafetyAssistanceClosedReason } from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';
import { RideEventType } from '../../common/constants/ride-events';
import { generateOtp, hashOtp, safeEqualHex } from '../../common/utils/crypto';
import { commissionsService } from '../commissions/commissions.service';
import { ledgerService } from '../payments/ledger.service';
import { env } from '../../config/env';
import { safetyAssistanceService } from '../safety-assistance/safety-assistance.service';
import { rideStateService } from '../rides/ride-state.service';

export class TripsService {
  async markArrived(rideId: string, pilotId: string) {
    const ride = await this.requirePilotRide(rideId, pilotId);
    rideStateService.assertTransition(ride.status, RideStatus.ARRIVED);

    const otp = generateOtp(env().OTP_LENGTH);
    const startOtpHash = hashOtp(otp, rideId);
    const startOtpExpiresAt = new Date(Date.now() + env().OTP_EXPIRY_SECONDS * 1000);
    const includeDevOtp = env().NODE_ENV !== 'production';

    const updated = await rideStateService.transition({
      rideId,
      to: RideStatus.ARRIVED,
      allowFrom: [RideStatus.ACCEPTED],
      actor: { type: 'pilot', id: pilotId },
      eventType: RideEventType.PILOT_ARRIVED,
      data: {
        startOtpHash,
        startOtpExpiresAt,
        startOtpAttempts: 0,
      },
      payload: {
        message: 'Pilot has arrived. Share your trip OTP to start.',
        ...(includeDevOtp ? { startOtp: otp } : {}),
      },
      silent: false,
    });

    // Short-lived plaintext mirror for authenticated customer GET /rides/:id/otp only.
    await this.cachePickupOtp(rideId, otp, env().OTP_EXPIRY_SECONDS);

    // Deliver OTP via SMS when provider is configured (never log plaintext OTP).
    const delivery = await this.deliverPickupOtpSms(rideId, otp);

    return {
      rideId,
      status: updated.status,
      statusVersion: updated.statusVersion,
      otpDelivery: delivery,
      ...(includeDevOtp ? { startOtp: otp } : {}),
    };
  }

  /**
   * Customer-triggered resend with cooldown. Does not rotate OTP unless expired/missing.
   */
  async resendPickupOtp(rideId: string, customerId: string) {
    const ride = await prisma.ride.findUnique({
      where: { id: rideId },
      include: { customer: { include: { user: { select: { phone: true } } } } },
    });
    if (!ride) throw AppError.notFound('Ride not found');
    if (ride.customerId !== customerId) throw AppError.forbidden();
    if (ride.status !== RideStatus.ARRIVED) {
      throw AppError.badRequest('Pickup OTP can only be resent after the pilot arrives');
    }

    const { getRedis } = await import('../../config/redis');
    const redis = getRedis();
    const cooldownKey = `ride:otp:resend:${rideId}`;
    const cooling = await redis.get(cooldownKey);
    if (cooling) {
      throw AppError.rateLimited(
        `Please wait ${env().OTP_RESEND_COOLDOWN_SECONDS}s before requesting another OTP`,
      );
    }

    let otp = await redis.get(this.otpCacheKey(rideId));
    const expired = !ride.startOtpExpiresAt || ride.startOtpExpiresAt < new Date();
    if (!otp || !ride.startOtpHash || expired) {
      otp = generateOtp(env().OTP_LENGTH);
      const startOtpHash = hashOtp(otp, rideId);
      const startOtpExpiresAt = new Date(Date.now() + env().OTP_EXPIRY_SECONDS * 1000);
      await prisma.ride.update({
        where: { id: rideId },
        data: { startOtpHash, startOtpExpiresAt, startOtpAttempts: 0 },
      });
      await this.cachePickupOtp(rideId, otp, env().OTP_EXPIRY_SECONDS);
    }

    await redis.set(cooldownKey, '1', 'EX', env().OTP_RESEND_COOLDOWN_SECONDS);
    const delivery = await this.deliverPickupOtpSms(rideId, otp);

    return {
      rideId,
      delivered: delivery.delivered,
      channel: delivery.channel,
      expiresAt: (ride.startOtpExpiresAt ?? new Date(Date.now() + env().OTP_EXPIRY_SECONDS * 1000)).toISOString(),
      cooldownSeconds: env().OTP_RESEND_COOLDOWN_SECONDS,
      ...(env().NODE_ENV !== 'production' ? { otp } : {}),
    };
  }

  private async deliverPickupOtpSms(
    rideId: string,
    otp: string,
  ): Promise<{ delivered: boolean; channel: 'sms' | 'none'; reason?: string }> {
    try {
      const ride = await prisma.ride.findUnique({
        where: { id: rideId },
        include: { customer: { include: { user: { select: { phone: true } } } } },
      });
      const phone = ride?.customer?.user?.phone;
      if (!phone) {
        return { delivered: false, channel: 'none', reason: 'Customer phone unavailable' };
      }

      const { getSmsProvider } = await import('../../infrastructure/sms');
      await getSmsProvider().sendSms(
        phone,
        `FLYT pickup code: ${otp}. Share this with your pilot to start the trip. Do not share with anyone else.`,
      );
      return { delivered: true, channel: 'sms' };
    } catch {
      return { delivered: false, channel: 'none', reason: 'SMS delivery failed' };
    }
  }

  async verifyStartOtp(rideId: string, pilotId: string, otp: string) {
    await this.assertValidStartOtp(rideId, pilotId, otp);
    return { verified: true };
  }

  async startTrip(rideId: string, pilotId: string, otp: string) {
    await this.assertValidStartOtp(rideId, pilotId, otp);

    const updated = await rideStateService.transition({
      rideId,
      to: RideStatus.IN_PROGRESS,
      allowFrom: [RideStatus.ARRIVED],
      actor: { type: 'pilot', id: pilotId },
      eventType: RideEventType.TRIP_STARTED,
      data: {
        startOtpHash: null,
        startOtpExpiresAt: null,
        startOtpAttempts: 0,
      },
      idempotent: true,
    });

    await this.clearPickupOtpCache(rideId);

    return {
      rideId,
      status: updated.status,
      statusVersion: updated.statusVersion,
    };
  }

  async completeTrip(
    rideId: string,
    pilotId: string,
    input?: {
      actualDistanceKm?: number;
      actualDurationMinutes?: number;
      paymentMethod?: PaymentMethod;
    },
  ) {
    const ride = await this.requirePilotRide(rideId, pilotId);

    // Idempotent complete: already settled
    if (
      ride.status === RideStatus.PAYMENT_PENDING ||
      ride.status === RideStatus.PAID ||
      ride.status === RideStatus.SETTLED
    ) {
      const commission = await commissionsService.calculateForRide(rideId);
      return {
        rideId,
        finalFare: Number(ride.finalFare ?? ride.estimatedFare),
        commission,
        status: ride.status,
        statusVersion: ride.statusVersion,
      };
    }

    rideStateService.assertTransition(ride.status, RideStatus.COMPLETED);

    if (ride.rideType === 'SCHEDULED') {
      void import('../scheduling/scheduled-reminders.service')
        .then(({ clearRideReminders }) => clearRideReminders(rideId))
        .catch(() => undefined);
    }

    const finalFare = Number(ride.estimatedFare);
    const paymentMethod =
      input?.paymentMethod ?? ride.paymentMethod ?? PaymentMethod.RAZORPAY;
    const settlementStatus =
      paymentMethod === PaymentMethod.CASH ? RideStatus.PAID : RideStatus.PAYMENT_PENDING;

    const completed = await prisma.$transaction(async (tx) => {
      const step1 = await rideStateService.transitionInTx(tx, {
        rideId,
        to: RideStatus.COMPLETED,
        allowFrom: [RideStatus.IN_PROGRESS],
        actor: { type: 'pilot', id: pilotId },
        eventType: RideEventType.TRIP_COMPLETED,
        payload: { finalFare, paymentMethod },
        data: {
          finalFare,
          distanceKm: input?.actualDistanceKm ?? ride.distanceKm,
          durationMinutes: input?.actualDurationMinutes ?? ride.durationMinutes,
        },
        idempotent: true,
        silent: true,
      });

      if (step1.alreadyAtTarget && step1.ride.status !== RideStatus.COMPLETED) {
        // Already settled further — return current
        return step1.ride;
      }

      const step2 = await rideStateService.transitionInTx(tx, {
        rideId,
        to: settlementStatus,
        allowFrom: [RideStatus.COMPLETED],
        actor: { type: 'system' },
        eventType: `STATUS_${settlementStatus}`,
        payload: { finalFare, paymentMethod },
        data: {
          // completedAt already set; keep final fare
          finalFare,
        },
        idempotent: true,
        silent: true,
      });

      await tx.pilotAvailability.update({
        where: { pilotId },
        data: { status: 'ONLINE' },
      });

      await tx.pilot.update({
        where: { id: pilotId },
        data: { totalTrips: { increment: 1 } },
      });

      return step2.ride;
    });

    rideStateService.emitLifecycle(completed, RideStatus.IN_PROGRESS, {
      to: completed.status,
      payload: { finalFare, paymentMethod },
    });

    const commission = await commissionsService.calculateForRide(rideId);

    if (paymentMethod === PaymentMethod.CASH) {
      const existingCash = await prisma.cashCollection.findUnique({ where: { rideId } });
      if (!existingCash) {
        await prisma.cashCollection.create({
          data: {
            rideId,
            pilotId,
            amountCollected: finalFare,
            commissionDue: commission.commissionAmount,
          },
        });
        await ledgerService.recordCashRideSettlement({
          rideId,
          fareAmount: finalFare,
          commissionAmount: Number(commission.commissionAmount),
          pilotPayable: Number(commission.pilotPayable),
        });
      }
    }

    await safetyAssistanceService.closeSessionsForRide(
      rideId,
      SafetyAssistanceClosedReason.RIDE_COMPLETED,
    );

    return {
      rideId,
      finalFare,
      commission,
      status: completed.status,
      statusVersion: completed.statusVersion,
    };
  }

  /**
   * Customer-only OTP retrieval for the active ARRIVED ride.
   * Never returns the hash. In production this is the recovery path until SMS/push delivery lands.
   */
  async getCustomerPickupOtp(rideId: string, customerId: string) {
    const ride = await prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride) throw AppError.notFound('Ride not found');
    if (ride.customerId !== customerId) throw AppError.forbidden();
    if (ride.status !== RideStatus.ARRIVED) {
      throw AppError.badRequest('Pickup OTP is only available after the pilot arrives');
    }
    if (!ride.startOtpHash || !ride.startOtpExpiresAt) {
      throw AppError.badRequest('Pickup OTP has not been issued');
    }
    if (ride.startOtpExpiresAt < new Date()) {
      throw new AppError('Pickup OTP has expired', 400, 'OTP_EXPIRED');
    }

    // Plaintext is not stored. In non-production, re-issue is not possible from hash.
    // Dev path: OTP was delivered via socket; this endpoint confirms validity window only
    // unless NODE_ENV allows a controlled re-display via ephemeral Redis — for Phase 5
    // we store a short-lived plaintext mirror in Redis at markArrived for customer fetch.
    const { getRedis } = await import('../../config/redis');
    const redis = getRedis();
    const cached = await redis.get(this.otpCacheKey(rideId));
    if (!cached) {
      throw AppError.badRequest(
        'OTP is no longer available for display. Ask your pilot to re-confirm arrival, or wait for SMS delivery.',
      );
    }

    return {
      rideId,
      expiresAt: ride.startOtpExpiresAt.toISOString(),
      otp: cached,
    };
  }

  /** Cache plaintext OTP briefly for authenticated customer fetch (never logged). */
  async cachePickupOtp(rideId: string, otp: string, ttlSeconds: number): Promise<void> {
    const { getRedis } = await import('../../config/redis');
    await getRedis().set(this.otpCacheKey(rideId), otp, 'EX', ttlSeconds);
  }

  async clearPickupOtpCache(rideId: string): Promise<void> {
    const { getRedis } = await import('../../config/redis');
    await getRedis().del(this.otpCacheKey(rideId));
  }

  private otpCacheKey(rideId: string): string {
    return `ride:otp:${rideId}`;
  }

  private async assertValidStartOtp(rideId: string, pilotId: string, otp: string): Promise<void> {
    const ride = await this.requirePilotRide(rideId, pilotId);
    if (ride.status !== RideStatus.ARRIVED) {
      throw new AppError('Ride must be ARRIVED to verify OTP', 409, 'INVALID_STATE_TRANSITION');
    }
    if (!ride.startOtpHash) {
      throw AppError.badRequest('Start OTP not issued');
    }
    if (ride.startOtpExpiresAt && ride.startOtpExpiresAt < new Date()) {
      throw new AppError('Pickup OTP has expired', 400, 'OTP_EXPIRED');
    }
    if (ride.startOtpAttempts >= env().OTP_MAX_ATTEMPTS) {
      throw new AppError('Maximum OTP attempts exceeded', 400, 'OTP_MAX_ATTEMPTS');
    }

    const expected = hashOtp(otp, rideId);
    if (!safeEqualHex(expected, ride.startOtpHash)) {
      await prisma.ride.update({
        where: { id: rideId },
        data: { startOtpAttempts: { increment: 1 } },
      });
      throw new AppError('Invalid trip OTP', 400, 'OTP_INVALID');
    }
  }

  private async requirePilotRide(rideId: string, pilotId: string) {
    const ride = await prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride) throw AppError.notFound('Ride not found');
    if (ride.pilotId !== pilotId) throw AppError.forbidden('Ride not assigned to this pilot');
    if (ride.status === RideStatus.CANCELLED) {
      throw new AppError(
        'This ride has been cancelled by the customer.',
        409,
        'RIDE_ALREADY_CANCELLED',
        { rideId, status: ride.status, statusVersion: ride.statusVersion },
      );
    }
    return ride;
  }
}

export const tripsService = new TripsService();

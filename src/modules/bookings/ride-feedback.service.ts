import { Prisma, RideStatus, TipStatus } from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';
import { getPaymentProvider } from '../../infrastructure/payments';
import { env } from '../../config/env';

const COMPLETED: RideStatus[] = [
  RideStatus.COMPLETED,
  RideStatus.PAYMENT_PENDING,
  RideStatus.PAID,
  RideStatus.SETTLED,
];

export class RideFeedbackService {
  async submitRating(
    customerId: string,
    rideId: string,
    input: {
      captainId: string;
      stars: number;
      tags?: string[];
      comment?: string;
      idempotencyKey: string;
    },
  ) {
    if (!Number.isInteger(input.stars) || input.stars < 1 || input.stars > 5) {
      throw AppError.validation('Stars must be an integer from 1 to 5');
    }

    const existingByKey = await prisma.rideRating.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existingByKey) {
      if (
        existingByKey.rideId !== rideId ||
        existingByKey.pilotId !== input.captainId ||
        existingByKey.stars !== input.stars
      ) {
        throw AppError.conflict('Idempotency key was already used with a different payload');
      }
      return this.mapRating(existingByKey);
    }

    const ride = await prisma.ride.findUnique({
      where: { id: rideId },
      select: {
        id: true,
        customerId: true,
        pilotId: true,
        status: true,
        rating: true,
      },
    });
    if (!ride || ride.customerId !== customerId) throw AppError.notFound('Ride not found');
    if (!ride.pilotId || ride.pilotId !== input.captainId) {
      throw AppError.badRequest('Pilot does not match this ride');
    }
    if (!COMPLETED.includes(ride.status)) {
      throw AppError.conflict('Ride must be completed before rating');
    }
    if (ride.rating) {
      throw AppError.conflict('Ride already rated');
    }

    const tags = (input.tags ?? []).map((t) => t.trim()).filter(Boolean).slice(0, 12);
    const comment = input.comment?.trim() || null;
    if (comment && comment.length > 500) {
      throw AppError.validation('Comment is too long');
    }

    const rating = await prisma.$transaction(async (tx) => {
      const created = await tx.rideRating.create({
        data: {
          rideId,
          customerId,
          pilotId: input.captainId,
          stars: input.stars,
          tags,
          comment,
          idempotencyKey: input.idempotencyKey,
        },
      });

      const pilot = await tx.pilot.findUnique({
        where: { id: input.captainId },
        select: { ratingAvg: true, ratingCount: true },
      });
      if (pilot) {
        const count = pilot.ratingCount + 1;
        const avg =
          (Number(pilot.ratingAvg) * pilot.ratingCount + input.stars) / Math.max(count, 1);
        await tx.pilot.update({
          where: { id: input.captainId },
          data: {
            ratingCount: count,
            ratingAvg: new Prisma.Decimal(avg.toFixed(2)),
          },
        });
      }

      return created;
    });

    return this.mapRating(rating);
  }

  async createTipOrder(
    customerId: string,
    rideId: string,
    input: {
      captainId: string;
      amount: number;
      currency?: 'INR';
      paymentMethodId?: string;
      idempotencyKey: string;
    },
  ) {
    if (!(input.amount > 0) || input.amount > 5000) {
      throw AppError.validation('Enter a valid tip amount');
    }
    const currency = input.currency ?? 'INR';
    if (currency !== 'INR') throw AppError.validation('Tips are charged in INR');

    const existing = await prisma.rideTip.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) {
      if (existing.rideId !== rideId || Number(existing.amount) !== input.amount) {
        throw AppError.conflict('Idempotency key was already used with a different payload');
      }
      return this.mapTipOrder(existing);
    }

    const ride = await prisma.ride.findUnique({
      where: { id: rideId },
      select: { id: true, customerId: true, pilotId: true, status: true, rideNumber: true },
    });
    if (!ride || ride.customerId !== customerId) throw AppError.notFound('Ride not found');
    if (!ride.pilotId || ride.pilotId !== input.captainId) {
      throw AppError.badRequest('Pilot does not match this ride');
    }
    if (!COMPLETED.includes(ride.status)) {
      throw AppError.conflict('Ride must be completed before tipping');
    }

    const provider = getPaymentProvider();
    const amountPaise = Math.round(input.amount * 100);
    const order = await provider.createOrder({
      amountPaise,
      currency,
      receipt: `tip_${ride.rideNumber}`.slice(0, 40),
      notes: { rideId, customerId, type: 'TIP' },
    });

    const tip = await prisma.rideTip.create({
      data: {
        rideId,
        customerId,
        pilotId: input.captainId,
        amount: input.amount,
        currency,
        status: TipStatus.PENDING,
        paymentMethodId: input.paymentMethodId,
        providerOrderId: order.orderId,
        idempotencyKey: input.idempotencyKey,
      },
    });

    return this.mapTipOrder(tip);
  }

  async verifyTip(
    customerId: string,
    rideId: string,
    orderId: string,
    input: {
      idempotencyKey: string;
      providerPaymentId?: string;
      signature?: string;
    },
  ) {
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        orderId,
      );
    const tip = await prisma.rideTip.findFirst({
      where: {
        rideId,
        customerId,
        ...(isUuid
          ? { OR: [{ id: orderId }, { providerOrderId: orderId }] }
          : { providerOrderId: orderId }),
      },
    });
    if (!tip) throw AppError.notFound('Tip order not found');

    if (tip.status === TipStatus.PAID) {
      return this.mapTipVerification(tip);
    }

    const provider = getPaymentProvider();
    const providerPaymentId =
      input.providerPaymentId ||
      (env().PAYMENT_PROVIDER === 'development'
        ? `dev_tip_${tip.id.slice(0, 8)}`
        : undefined);
    const signature =
      input.signature ||
      (env().PAYMENT_PROVIDER === 'development' ? 'dev_valid_signature' : undefined);

    if (!providerPaymentId || !tip.providerOrderId || !signature) {
      throw AppError.badRequest('Payment verification details are required');
    }

    const valid = provider.verifyPayment({
      orderId: tip.providerOrderId,
      paymentId: providerPaymentId,
      signature,
    });
    if (!valid) {
      await prisma.rideTip.update({
        where: { id: tip.id },
        data: { status: TipStatus.FAILED },
      });
      throw AppError.badRequest('Tip payment verification failed');
    }

    const updated = await prisma.rideTip.update({
      where: { id: tip.id },
      data: {
        status: TipStatus.PAID,
        providerPaymentId,
        transactionId: providerPaymentId,
        paidAt: new Date(),
      },
    });

    return this.mapTipVerification(updated);
  }

  private mapRating(rating: {
    rideId: string;
    pilotId: string;
    stars: number;
    tags: string[];
    comment: string | null;
    createdAt: Date;
  }) {
    return {
      rideId: rating.rideId,
      captainId: rating.pilotId,
      stars: rating.stars,
      tags: rating.tags,
      comment: rating.comment ?? undefined,
      submittedAt: rating.createdAt.toISOString(),
    };
  }

  private mapTipOrder(tip: {
    id: string;
    rideId: string;
    amount: Prisma.Decimal | number;
    currency: string;
    status: TipStatus;
    providerOrderId: string | null;
  }) {
    return {
      orderId: tip.providerOrderId ?? tip.id,
      tipId: tip.id,
      rideId: tip.rideId,
      amount: Number(tip.amount),
      currency: tip.currency as 'INR',
      status: tip.status === TipStatus.PAID ? 'paid' : tip.status === TipStatus.FAILED ? 'failed' : 'pending',
    };
  }

  private mapTipVerification(tip: {
    id: string;
    rideId: string;
    amount: Prisma.Decimal | number;
    currency: string;
    status: TipStatus;
    providerOrderId: string | null;
    transactionId: string | null;
  }) {
    return {
      ...this.mapTipOrder(tip),
      transactionId: tip.transactionId ?? undefined,
    };
  }
}

export const rideFeedbackService = new RideFeedbackService();

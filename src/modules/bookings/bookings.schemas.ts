import { z } from 'zod';
import { ExperienceMode, Gender, RideStatus, RideType, TimingPreference } from '@prisma/client';

const coords = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  address: z.string().max(500).optional(),
});

const isoDateTime = z.string().datetime({ offset: true }).or(z.string().datetime());

export const ridePassengerSchema = z.object({
  bookingFor: z.enum(['self', 'someone_else']),
  name: z.string().trim().max(80).optional(),
  phone: z.string().trim().max(20).optional(),
  gender: z.nativeEnum(Gender).optional(),
  dateOfBirth: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});

export const quoteSchema = z.object({
  serviceCategoryId: z.string().uuid(),
  pickup: coords,
  drop: coords,
  mode: z.nativeEnum(ExperienceMode).optional(),
  passenger: ridePassengerSchema.optional(),
  idempotencyKey: z.string().min(8).max(128).optional(),
  scheduledPickupAt: isoDateTime.optional(),
  timingPreference: z.nativeEnum(TimingPreference).optional(),
  desiredArrivalAt: isoDateTime.optional(),
});

export const rateCardSchema = z.object({
  pickup: coords,
  drop: coords,
  mode: z.nativeEnum(ExperienceMode).optional(),
  passenger: ridePassengerSchema.optional(),
  serviceCategoryCodes: z.array(z.string().min(2).max(64)).max(20).optional(),
  scheduledPickupAt: isoDateTime.optional(),
  timingPreference: z.nativeEnum(TimingPreference).optional(),
  desiredArrivalAt: isoDateTime.optional(),
});

export const createRideSchema = z.object({
  quoteId: z.string().uuid(),
  paymentMethod: z.enum(['RAZORPAY', 'CASH']).default('RAZORPAY'),
  idempotencyKey: z.string().min(8).max(128).optional(),
  /** Optional address labels for history UI (coords come from the locked quote). */
  pickupAddress: z.string().max(500).optional(),
  dropAddress: z.string().max(500).optional(),
  /**
   * When SCHEDULED (or quote already has scheduledPickupAt), create a future booking
   * that does not dispatch immediately.
   */
  rideType: z.nativeEnum(RideType).optional(),
});

export const rescheduleRideSchema = z.object({
  quoteId: z.string().uuid(),
  scheduledPickupAt: isoDateTime.optional(),
  desiredArrivalAt: isoDateTime.optional(),
  timingPreference: z.nativeEnum(TimingPreference).optional(),
  note: z.string().max(280).optional(),
});

export const cancelRideSchema = z.object({
  reasonCode: z.string().max(64).optional(),
  reasonText: z.string().max(500).optional(),
});

export const listRidesQuerySchema = z.object({
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  status: z.nativeEnum(RideStatus).optional(),
  rideType: z.nativeEnum(RideType).optional(),
  /**
   * Convenience filter for customer history UI.
   * Ignored when `status` is also provided.
   */
  statusGroup: z.enum(['all', 'completed', 'cancelled', 'scheduled']).optional(),
});

export const rideIdParams = z.object({
  rideId: z.string().uuid(),
});

export const offerIdParams = z.object({
  offerId: z.string().uuid(),
});

export const rateRideSchema = z.object({
  captainId: z.string().uuid(),
  stars: z.number().int().min(1).max(5),
  tags: z.array(z.string().min(1).max(64)).max(12).optional(),
  comment: z.string().max(500).optional(),
  idempotencyKey: z.string().min(8).max(128),
});

export const createTipSchema = z.object({
  captainId: z.string().uuid(),
  amount: z.number().positive().max(5000),
  currency: z.literal('INR').optional(),
  paymentMethodId: z.string().max(64).optional(),
  idempotencyKey: z.string().min(8).max(128),
});

export const verifyTipSchema = z.object({
  idempotencyKey: z.string().min(8).max(128),
  providerPaymentId: z.string().max(128).optional(),
  signature: z.string().max(512).optional(),
});

export const tipOrderParams = z.object({
  rideId: z.string().uuid(),
  orderId: z.string().min(8).max(128),
});

/**
 * Pilot trip history payload. Only rides and offers that belong to the requesting pilot.
 * Amounts come from stored fare and commission rows. Missing distance stays null.
 */

type Money = { toString(): string } | number | string | null | undefined;

export interface PilotTripHistoryInput {
  id: string;
  rideNumber?: string | null;
  status: string;
  mode?: string | null;
  pickupAddress?: string | null;
  dropAddress?: string | null;
  distanceKm?: Money;
  durationMinutes?: Money;
  estimatedFare?: Money;
  finalFare?: Money;
  currency?: string | null;
  paymentMethod?: string | null;
  completedAt?: Date | null;
  cancelledAt?: Date | null;
  createdAt: Date;
  serviceCategory?: { name?: string | null; code?: string | null } | null;
  commission?: {
    fareAmount: Money;
    commissionAmount: Money;
    pilotPayable: Money;
  } | null;
  payment?: { status?: string | null } | null;
  cashCollection?: { id: string } | null;
  tips?: { amount: Money; status?: string | null }[] | null;
}

export interface PilotTripHistoryOfferInput {
  id: string;
  status: 'EXPIRED' | 'REJECTED' | string;
  createdAt: Date;
  ride: PilotTripHistoryInput;
}

function money(value: Money): number | null {
  if (value == null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value.toString());
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

function historyStatus(status: string): string {
  switch (status) {
    case 'COMPLETED':
    case 'PAYMENT_PENDING':
    case 'PAID':
    case 'SETTLED':
      return 'completed';
    case 'CANCELLED':
      return 'cancelled';
    case 'REJECTED':
      return 'rejected';
    case 'EXPIRED':
    case 'NO_PILOT_FOUND':
      return 'missed';
    case 'ACCEPTED':
      return 'accepted';
    case 'ARRIVED':
      return 'awaiting_rider_verification';
    case 'IN_PROGRESS':
      return 'in_progress';
    default:
      return status.toLowerCase();
  }
}

function payoutStatus(ride: PilotTripHistoryInput, status: string): 'pending' | 'paid' | 'failed' {
  if (ride.payment?.status === 'FAILED') return 'failed';
  if (ride.payment?.status === 'CAPTURED') return 'paid';
  if (ride.cashCollection) return 'paid';
  if (ride.status === 'PAID' || ride.status === 'SETTLED') return 'paid';
  if (status === 'completed' && ride.paymentMethod === 'CASH') return 'paid';
  return 'pending';
}

function wholeMinutes(value: Money): number | null {
  const n = money(value);
  if (n == null) return null;
  return Math.max(0, Math.round(n));
}

export function toPilotTripHistory(ride: PilotTripHistoryInput) {
  const status = historyStatus(ride.status);
  const earned = status === 'completed' || ride.commission != null;
  const tips = earned
    ? (ride.tips ?? [])
        .filter((tip) => (tip.status ?? 'PAID') === 'PAID')
        .reduce((sum, tip) => sum + (money(tip.amount) ?? 0), 0)
    : 0;
  const gross = earned
    ? (money(ride.commission?.fareAmount) ?? money(ride.finalFare) ?? money(ride.estimatedFare) ?? 0)
    : 0;
  const platformFee = earned ? (money(ride.commission?.commissionAmount) ?? 0) : 0;
  const net = earned
    ? (money(ride.commission?.pilotPayable) ?? Math.max(0, gross - platformFee)) + tips
    : 0;
  const when = ride.completedAt ?? ride.cancelledAt ?? ride.createdAt;

  return {
    id: ride.id,
    rideId: ride.id,
    reference: ride.rideNumber ?? ride.id.slice(0, 8).toUpperCase(),
    status,
    mode: (ride.mode ?? 'STANDARD').toLowerCase(),
    pickupLabel: ride.pickupAddress?.trim() || 'Pickup',
    dropoffLabel: ride.dropAddress?.trim() || 'Drop-off',
    distanceKm: money(ride.distanceKm),
    durationMin: wholeMinutes(ride.durationMinutes),
    completedAt: when.toISOString(),
    createdAt: ride.createdAt.toISOString(),
    vehicleLabel: ride.serviceCategory?.name ?? ride.serviceCategory?.code ?? null,
    paymentMethod: ride.paymentMethod ?? null,
    payoutStatus: payoutStatus(ride, status),
    currency: ride.currency ?? 'INR',
    fare: {
      grossFare: gross,
      platformFee,
      incentives: 0,
      tips,
      adjustments: 0,
      netPayout: net,
      currency: 'INR' as const,
    },
  };
}

export function toMissedOfferTrip(offer: PilotTripHistoryOfferInput) {
  const trip = toPilotTripHistory({
    ...offer.ride,
    status: offer.status === 'REJECTED' ? 'REJECTED' : 'EXPIRED',
    createdAt: offer.createdAt,
    completedAt: offer.createdAt,
  });
  return { ...trip, id: `offer_${offer.id}`, offerId: offer.id };
}

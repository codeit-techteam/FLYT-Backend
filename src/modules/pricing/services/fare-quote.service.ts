import { prisma } from '../../../config/database';
import { AppError } from '../../../common/errors/AppError';
import { getSocketGateway } from '../../../config/socket';

/**
 * Fare quote lifecycle helpers (CREATED/ACTIVE → ACCEPTED|EXPIRED|CANCELLED|SUPERSEDED).
 * Booking confirmation remains the primary accept path via BookingsService.createRide.
 */
export class FareQuoteService {
  async getQuote(quoteId: string, customerId: string) {
    const quote = await prisma.fareQuote.findUnique({
      where: { id: quoteId },
      include: { breakdown: true, ride: true },
    });
    if (!quote || quote.customerId !== customerId) {
      throw AppError.notFound('Fare quote not found');
    }

    if (quote.status === 'ACTIVE' && quote.expiresAt < new Date()) {
      const expired = await prisma.fareQuote.update({
        where: { id: quote.id },
        data: { status: 'EXPIRED' },
        include: { breakdown: true, ride: true },
      });
      getSocketGateway()?.emitToCustomer(customerId, 'pricing:quote:expired', {
        quoteId: expired.id,
        expiresAt: expired.expiresAt.toISOString(),
      });
      return expired;
    }

    return quote;
  }

  async cancelQuote(quoteId: string, customerId: string) {
    const quote = await this.getQuote(quoteId, customerId);
    if (quote.status === 'ACCEPTED' || quote.ride) {
      throw AppError.conflict('Cannot cancel an accepted fare quote');
    }
    if (quote.status === 'CANCELLED') return quote;

    return prisma.fareQuote.update({
      where: { id: quoteId },
      data: { status: 'CANCELLED', cancelledAt: new Date() },
      include: { breakdown: true },
    });
  }

  async expireStaleQuotes(limit = 200): Promise<number> {
    const result = await prisma.fareQuote.updateMany({
      where: {
        status: 'ACTIVE',
        expiresAt: { lt: new Date() },
      },
      data: { status: 'EXPIRED' },
    });
    return Math.min(result.count, limit);
  }

  mapPublic(quote: {
    id: string;
    status: string;
    estimatedFare: { toString(): string } | number;
    currency: string;
    expiresAt: Date;
    acceptedAt: Date | null;
    surgePolicyId: string | null;
    surgePolicyVersion: number | null;
    demandSnapshotAt: Date | null;
    h3CellId: string | null;
    createdAt: Date;
    breakdown: {
      baseFare: { toString(): string } | number;
      distanceCharge: { toString(): string } | number;
      timeCharge: { toString(): string } | number;
      waitingCharge: { toString(): string } | number;
      bookingFee?: { toString(): string } | number | null;
      nightSurcharge?: { toString(): string } | number | null;
      airportSurcharge?: { toString(): string } | number | null;
      extras: { toString(): string } | number;
      surgeMultiplier: { toString(): string } | number;
      surgeAdjustment: { toString(): string } | number;
      discountAmount: { toString(): string } | number;
      discountReason: string | null;
      taxAmount?: { toString(): string } | number | null;
      subtotal: { toString(): string } | number;
      total: { toString(): string } | number;
      minimumFareApplied: boolean;
    } | null;
  }) {
    const n = (v: { toString(): string } | number | null | undefined) => Number(v ?? 0);
    const b = quote.breakdown;
    const normalFare = b
      ? n(b.baseFare) +
        n(b.distanceCharge) +
        n(b.timeCharge) +
        n(b.waitingCharge) +
        n(b.bookingFee) +
        n(b.nightSurcharge) +
        n(b.airportSurcharge) +
        n(b.extras)
      : n(quote.estimatedFare);

    return {
      quoteId: quote.id,
      status: quote.status,
      currency: quote.currency,
      expiresAt: quote.expiresAt.toISOString(),
      acceptedAt: quote.acceptedAt?.toISOString() ?? null,
      createdAt: quote.createdAt.toISOString(),
      pricingPolicyId: quote.surgePolicyId,
      pricingPolicyVersion: quote.surgePolicyVersion,
      demandSnapshotAt: quote.demandSnapshotAt?.toISOString() ?? null,
      // H3 cell retained server-side; not exposed as raw customer GPS.
      pickupCellPresent: Boolean(quote.h3CellId),
      fare: b
        ? {
            baseFare: n(b.baseFare),
            distanceCharge: n(b.distanceCharge),
            timeCharge: n(b.timeCharge),
            waitingCharge: n(b.waitingCharge),
            bookingFee: n(b.bookingFee),
            nightSurcharge: n(b.nightSurcharge),
            airportSurcharge: n(b.airportSurcharge),
            extras: n(b.extras),
            normalFare: Math.round(normalFare * 100) / 100,
            surgeMultiplier: n(b.surgeMultiplier),
            surgeAmount: n(b.surgeAdjustment),
            discountAmount: n(b.discountAmount),
            discountReason: b.discountReason,
            taxAmount: n(b.taxAmount),
            subtotal: n(b.subtotal),
            total: n(b.total),
            minimumFareApplied: b.minimumFareApplied,
          }
        : {
            total: n(quote.estimatedFare),
            normalFare: n(quote.estimatedFare),
            surgeMultiplier: 1,
            surgeAmount: 0,
            bookingFee: 0,
            nightSurcharge: 0,
            airportSurcharge: 0,
            taxAmount: 0,
          },
    };
  }
}

export const fareQuoteService = new FareQuoteService();

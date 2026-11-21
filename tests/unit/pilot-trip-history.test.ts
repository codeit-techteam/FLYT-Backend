import { describe, expect, it } from 'vitest';
import { toMissedOfferTrip, toPilotTripHistory } from '../../src/modules/pilots/pilot-trip-history';

const createdAt = new Date('2026-11-21T08:30:00.000Z');

describe('pilot trip history', () => {
  it('uses commission payable and stored route fields for a completed ride', () => {
    const trip = toPilotTripHistory({
      id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      rideNumber: 'FLYT-1042',
      status: 'COMPLETED',
      mode: 'STANDARD',
      pickupAddress: 'Keota',
      dropAddress: 'KPS Mall',
      distanceKm: '6.420',
      durationMinutes: '18.40',
      estimatedFare: '150.00',
      finalFare: '160.00',
      paymentMethod: 'CASH',
      completedAt: new Date('2026-11-21T09:00:00.000Z'),
      createdAt,
      serviceCategory: { name: 'Mini', code: 'CAB' },
      commission: { fareAmount: '160.00', commissionAmount: '32.00', pilotPayable: '128.00' },
      cashCollection: { id: 'cash' },
      tips: [{ amount: '20.00', status: 'PAID' }],
    });

    expect(trip.reference).toBe('FLYT-1042');
    expect(trip.status).toBe('completed');
    expect(trip.pickupLabel).toBe('Keota');
    expect(trip.dropoffLabel).toBe('KPS Mall');
    expect(trip.distanceKm).toBe(6.42);
    expect(trip.durationMin).toBe(18);
    expect(trip.fare.netPayout).toBe(148);
    expect(trip.fare.platformFee).toBe(32);
    expect(trip.fare.tips).toBe(20);
    expect(trip.payoutStatus).toBe('paid');
    expect(trip.vehicleLabel).toBe('Mini');
    expect(trip.paymentMethod).toBe('CASH');
  });

  it('does not invent earnings for a cancelled ride without a commission', () => {
    const trip = toPilotTripHistory({
      id: 'bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee',
      status: 'CANCELLED',
      pickupAddress: null,
      dropAddress: null,
      distanceKm: null,
      finalFare: '200.00',
      createdAt,
      cancelledAt: createdAt,
    });

    expect(trip.status).toBe('cancelled');
    expect(trip.fare.netPayout).toBe(0);
    expect(trip.distanceKm).toBeNull();
    expect(trip.pickupLabel).toBe('Pickup');
  });

  it('records an expired offer as a missed trip for that pilot only', () => {
    const trip = toMissedOfferTrip({
      id: 'offer-1',
      status: 'EXPIRED',
      createdAt,
      ride: {
        id: 'ride-1',
        rideNumber: 'FLYT-9',
        status: 'SEARCHING',
        pickupAddress: 'Madhapur',
        dropAddress: 'Gachibowli',
        estimatedFare: '90',
        createdAt,
      },
    });

    expect(trip.id).toBe('offer_offer-1');
    expect(trip.status).toBe('missed');
    expect(trip.fare.netPayout).toBe(0);
    expect(trip.pickupLabel).toBe('Madhapur');
  });
});

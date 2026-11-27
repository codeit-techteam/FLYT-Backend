import { describe, expect, it } from 'vitest';
import { RideStatus } from '@prisma/client';
import {
  canTransition,
  CUSTOMER_CANCELLABLE,
  SCHEDULED_PENDING_STATUSES,
} from '../../src/common/constants/ride';

describe('Scheduled ride cancellation notify contract', () => {
  it('allows SCHEDULED → CANCELLED and keeps CANCELLED terminal', () => {
    expect(canTransition(RideStatus.SCHEDULED, RideStatus.CANCELLED)).toBe(true);
    expect(canTransition(RideStatus.CANCELLED, RideStatus.SEARCHING)).toBe(false);
    expect(canTransition(RideStatus.CANCELLED, RideStatus.ACCEPTED)).toBe(false);
    expect(SCHEDULED_PENDING_STATUSES).toContain(RideStatus.SCHEDULED);
  });

  it('allows customer cancel after pilot assignment (ACCEPTED/ARRIVED)', () => {
    expect(CUSTOMER_CANCELLABLE).toContain(RideStatus.ACCEPTED);
    expect(CUSTOMER_CANCELLABLE).toContain(RideStatus.ARRIVED);
    expect(canTransition(RideStatus.ACCEPTED, RideStatus.CANCELLED)).toBe(true);
    expect(canTransition(RideStatus.ARRIVED, RideStatus.CANCELLED)).toBe(true);
  });

  it('exposes RIDE_ALREADY_CANCELLED as a known conflict code', async () => {
    const { AppError } = await import('../../src/common/errors/AppError');
    const err = new AppError(
      'This ride has been cancelled by the customer.',
      409,
      'RIDE_ALREADY_CANCELLED',
      { rideId: 'r1', status: 'CANCELLED' },
    );
    expect(err.code).toBe('RIDE_ALREADY_CANCELLED');
    expect(err.statusCode).toBe(409);
  });
});

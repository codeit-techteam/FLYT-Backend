import { describe, expect, it } from 'vitest';
import { RideStatus } from '@prisma/client';
import {
  canTransition,
  CUSTOMER_CANCELLABLE,
  PILOT_CANCELLABLE,
} from '../../src/common/constants/ride';

describe('Cancellation policy', () => {
  it('allows customer cancel before trip start', () => {
    for (const status of [
      RideStatus.REQUESTED,
      RideStatus.SEARCHING,
      RideStatus.OFFERED,
      RideStatus.ACCEPTED,
      RideStatus.ARRIVED,
      RideStatus.NO_PILOT_FOUND,
    ]) {
      expect(CUSTOMER_CANCELLABLE.includes(status)).toBe(true);
      expect(canTransition(status, RideStatus.CANCELLED)).toBe(true);
    }
  });

  it('blocks customer cancel after ride started', () => {
    expect(CUSTOMER_CANCELLABLE.includes(RideStatus.IN_PROGRESS)).toBe(false);
    // Transition table still lists CANCELLED for IN_PROGRESS (admin/system),
    // but customer policy rejects it.
    expect(canTransition(RideStatus.IN_PROGRESS, RideStatus.CANCELLED)).toBe(true);
  });

  it('allows pilot cancel only while assigned and not started', () => {
    expect(PILOT_CANCELLABLE).toContain(RideStatus.ACCEPTED);
    expect(PILOT_CANCELLABLE).toContain(RideStatus.ARRIVED);
    expect(PILOT_CANCELLABLE).not.toContain(RideStatus.IN_PROGRESS);
    expect(PILOT_CANCELLABLE).not.toContain(RideStatus.SEARCHING);
  });

  it('treats duplicate cancel as terminal (no further transitions)', () => {
    expect(canTransition(RideStatus.CANCELLED, RideStatus.CANCELLED)).toBe(false);
    expect(canTransition(RideStatus.CANCELLED, RideStatus.SEARCHING)).toBe(false);
  });
});

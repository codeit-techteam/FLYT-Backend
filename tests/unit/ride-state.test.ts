import { describe, expect, it } from 'vitest';
import { RideStatus } from '@prisma/client';
import {
  canTransition,
  CUSTOMER_CANCELLABLE,
  PILOT_CANCELLABLE,
  RIDE_TRANSITIONS,
} from '../../src/common/constants/ride';

describe('Ride state machine', () => {
  it('allows the core happy-path transitions', () => {
    expect(canTransition(RideStatus.REQUESTED, RideStatus.SEARCHING)).toBe(true);
    expect(canTransition(RideStatus.SEARCHING, RideStatus.OFFERED)).toBe(true);
    expect(canTransition(RideStatus.OFFERED, RideStatus.ACCEPTED)).toBe(true);
    expect(canTransition(RideStatus.SEARCHING, RideStatus.ACCEPTED)).toBe(true);
    expect(canTransition(RideStatus.ACCEPTED, RideStatus.ARRIVED)).toBe(true);
    expect(canTransition(RideStatus.ARRIVED, RideStatus.IN_PROGRESS)).toBe(true);
    expect(canTransition(RideStatus.IN_PROGRESS, RideStatus.COMPLETED)).toBe(true);
    expect(canTransition(RideStatus.COMPLETED, RideStatus.PAYMENT_PENDING)).toBe(true);
    expect(canTransition(RideStatus.PAYMENT_PENDING, RideStatus.PAID)).toBe(true);
    expect(canTransition(RideStatus.COMPLETED, RideStatus.PAID)).toBe(true);
  });

  it('rejects invalid transitions', () => {
    expect(canTransition(RideStatus.COMPLETED, RideStatus.ACCEPTED)).toBe(false);
    expect(canTransition(RideStatus.CANCELLED, RideStatus.SEARCHING)).toBe(false);
    expect(canTransition(RideStatus.PAID, RideStatus.IN_PROGRESS)).toBe(false);
    expect(canTransition(RideStatus.ARRIVED, RideStatus.SEARCHING)).toBe(false);
  });

  it('treats terminal states as closed', () => {
    for (const terminal of [
      RideStatus.CANCELLED,
      RideStatus.REJECTED,
      RideStatus.EXPIRED,
      RideStatus.SETTLED,
    ]) {
      expect(RIDE_TRANSITIONS[terminal]).toEqual([]);
    }
  });

  it('allows cancel from active pre-trip states', () => {
    for (const status of CUSTOMER_CANCELLABLE) {
      expect(canTransition(status, RideStatus.CANCELLED)).toBe(true);
    }
    expect(CUSTOMER_CANCELLABLE.includes(RideStatus.IN_PROGRESS)).toBe(false);
  });

  it('restricts pilot cancellation', () => {
    expect(PILOT_CANCELLABLE).toEqual([RideStatus.ACCEPTED, RideStatus.ARRIVED]);
    expect(PILOT_CANCELLABLE.includes(RideStatus.IN_PROGRESS)).toBe(false);
    expect(PILOT_CANCELLABLE.includes(RideStatus.SEARCHING)).toBe(false);
  });

  it('allows OFFERED to return to SEARCHING', () => {
    expect(canTransition(RideStatus.OFFERED, RideStatus.SEARCHING)).toBe(true);
  });
});

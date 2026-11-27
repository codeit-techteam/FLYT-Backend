import { describe, expect, it } from 'vitest';
import { RideStatus } from '@prisma/client';
import { canTransition } from '../../src/common/constants/ride';

describe('Phase 6 search timeout transitions', () => {
  it('allows SEARCHING and OFFERED to become NO_PILOT_FOUND', () => {
    expect(canTransition(RideStatus.SEARCHING, RideStatus.NO_PILOT_FOUND)).toBe(true);
    expect(canTransition(RideStatus.OFFERED, RideStatus.NO_PILOT_FOUND)).toBe(true);
  });

  it('allows REQUESTED to EXPIRED for hard timeout paths', () => {
    expect(canTransition(RideStatus.REQUESTED, RideStatus.EXPIRED)).toBe(true);
  });

  it('allows NO_PILOT_FOUND recovery or cancel', () => {
    expect(canTransition(RideStatus.NO_PILOT_FOUND, RideStatus.CANCELLED)).toBe(true);
    expect(canTransition(RideStatus.NO_PILOT_FOUND, RideStatus.SEARCHING)).toBe(true);
  });

  it('allows SCHEDULED → SEARCHING for deferred dispatch start', () => {
    expect(canTransition(RideStatus.SCHEDULED, RideStatus.SEARCHING)).toBe(true);
  });
});

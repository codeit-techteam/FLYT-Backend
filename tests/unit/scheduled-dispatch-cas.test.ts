import { describe, expect, it } from 'vitest';
import { RideStatus } from '@prisma/client';
import { canTransition } from '../../src/common/constants/ride';

/**
 * Documents the CAS contract for scheduled dispatch start vs cancel:
 * only SCHEDULED may move to SEARCHING; CANCELLED is terminal.
 */
describe('Scheduled dispatch vs cancel race contract', () => {
  it('allows SCHEDULED → SEARCHING and rejects CANCELLED → SEARCHING', () => {
    expect(canTransition(RideStatus.SCHEDULED, RideStatus.SEARCHING)).toBe(true);
    expect(canTransition(RideStatus.CANCELLED, RideStatus.SEARCHING)).toBe(false);
  });

  it('keeps CANCELLED terminal against ACCEPTED / OFFERED resurrection', () => {
    expect(canTransition(RideStatus.CANCELLED, RideStatus.ACCEPTED)).toBe(false);
    expect(canTransition(RideStatus.CANCELLED, RideStatus.OFFERED)).toBe(false);
    expect(canTransition(RideStatus.CANCELLED, RideStatus.SCHEDULED)).toBe(false);
  });
});

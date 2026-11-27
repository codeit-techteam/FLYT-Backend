import { describe, expect, it } from 'vitest';
import {
  computeResponderEligibility,
  maskPhoneForAdmin,
} from '../../src/modules/sos/sos-eligibility';

const base = {
  optedIn: true,
  pausedByPilot: false,
  adminDisabled: false,
  pilotStatus: 'ACTIVE',
  availabilityStatus: 'ONLINE',
  locationUpdatedAt: new Date(),
  locationAccuracyM: 20,
  verificationStatus: 'APPROVED',
  hasActiveSosAssignment: false,
  hasConflictingRide: false,
  hasActiveCooldown: false,
  staleLocationSeconds: 90,
};

describe('computeResponderEligibility', () => {
  it('marks opted-in online fresh GPS pilot as AVAILABLE', () => {
    const result = computeResponderEligibility(base);
    expect(result.status).toBe('AVAILABLE');
    expect(result.assignable).toBe(true);
  });

  it('marks offline opted-in pilot as OFFLINE', () => {
    const result = computeResponderEligibility({
      ...base,
      availabilityStatus: 'OFFLINE',
    });
    expect(result.status).toBe('OFFLINE');
    expect(result.assignable).toBe(false);
  });

  it('marks stale GPS as LOCATION_STALE', () => {
    const result = computeResponderEligibility({
      ...base,
      locationUpdatedAt: new Date(Date.now() - 5 * 60_000),
    });
    expect(result.status).toBe('LOCATION_STALE');
    expect(result.assignable).toBe(false);
  });

  it('marks conflicting ride as BUSY', () => {
    const result = computeResponderEligibility({
      ...base,
      hasConflictingRide: true,
    });
    expect(result.status).toBe('BUSY');
    expect(result.assignable).toBe(false);
  });

  it('marks active SOS assignment as RESPONDING', () => {
    const result = computeResponderEligibility({
      ...base,
      hasActiveSosAssignment: true,
    });
    expect(result.status).toBe('RESPONDING');
    expect(result.assignable).toBe(false);
  });

  it('marks suspended account as INELIGIBLE', () => {
    const result = computeResponderEligibility({
      ...base,
      pilotStatus: 'SUSPENDED',
    });
    expect(result.status).toBe('INELIGIBLE');
    expect(result.assignable).toBe(false);
  });

  it('marks unverified docs as INELIGIBLE', () => {
    const result = computeResponderEligibility({
      ...base,
      verificationStatus: 'PENDING',
    });
    expect(result.status).toBe('INELIGIBLE');
  });

  it('marks admin-disabled as INELIGIBLE even when otherwise available', () => {
    const result = computeResponderEligibility({
      ...base,
      adminDisabled: true,
    });
    expect(result.status).toBe('INELIGIBLE');
    expect(result.assignable).toBe(false);
  });

  it('marks opted-out as OPTED_OUT', () => {
    const result = computeResponderEligibility({
      ...base,
      optedIn: false,
    });
    expect(result.status).toBe('OPTED_OUT');
  });

  it('marks paused participation as PAUSED', () => {
    const result = computeResponderEligibility({
      ...base,
      pausedByPilot: true,
    });
    expect(result.status).toBe('PAUSED');
  });
});

describe('maskPhoneForAdmin', () => {
  it('masks Indian mobiles while keeping last 4 digits', () => {
    expect(maskPhoneForAdmin('+919876543210')).toBe('+91******3210');
    expect(maskPhoneForAdmin('9876543210')).toBe('+91******3210');
  });

  it('handles short/null values safely', () => {
    expect(maskPhoneForAdmin(null)).toBeNull();
    expect(maskPhoneForAdmin('12')).toBe('****');
  });
});

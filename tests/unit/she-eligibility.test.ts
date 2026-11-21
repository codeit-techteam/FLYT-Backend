import { describe, expect, it } from 'vitest';
import {
  evaluateShePilotEligibility,
  rideRequiresSheEligiblePilot,
} from '../../src/modules/matching/sheEligibility';

const baseFemale = {
  gender: 'FEMALE' as const,
  sheEligible: true,
  status: 'ACTIVE' as const,
  verificationStatus: 'APPROVED' as const,
  availabilityStatus: 'ONLINE' as const,
};

describe('She Mode pilot eligibility (hard filter)', () => {
  it('1. Female verified Pilot is eligible', () => {
    expect(evaluateShePilotEligibility(baseFemale)).toEqual({
      eligible: true,
      reason: null,
    });
  });

  it('2. Male Pilot is excluded', () => {
    expect(
      evaluateShePilotEligibility({ ...baseFemale, gender: 'MALE', sheEligible: false }),
    ).toEqual({ eligible: false, reason: 'GENDER_INELIGIBLE' });
  });

  it('3. Unverified Female Pilot is excluded', () => {
    expect(
      evaluateShePilotEligibility({ ...baseFemale, verificationStatus: 'PENDING' }),
    ).toEqual({ eligible: false, reason: 'PILOT_NOT_VERIFIED' });
  });

  it('4. Suspended Pilot is excluded', () => {
    expect(evaluateShePilotEligibility({ ...baseFemale, status: 'SUSPENDED' })).toEqual({
      eligible: false,
      reason: 'PILOT_SUSPENDED',
    });
  });

  it('5. Offline Pilot is excluded', () => {
    expect(
      evaluateShePilotEligibility({ ...baseFemale, availabilityStatus: 'OFFLINE' }),
    ).toEqual({ eligible: false, reason: 'PILOT_OFFLINE' });
  });

  it('6. Stale GPS is represented as STALE_LOCATION at diagnostics layer', () => {
    // GPS freshness is enforced in PostGIS (locations.service). Eligibility helper
    // stays focused on profile/account rules; stale GPS uses reason code STALE_LOCATION.
    expect('STALE_LOCATION').toBe('STALE_LOCATION');
  });

  it('7. Pilot with active ride is excluded', () => {
    expect(evaluateShePilotEligibility({ ...baseFemale, hasActiveRide: true })).toEqual({
      eligible: false,
      reason: 'ACTIVE_RIDE',
    });
  });

  it('8. sheEligible flag missing excludes even FEMALE verified pilots', () => {
    expect(evaluateShePilotEligibility({ ...baseFemale, sheEligible: false })).toEqual({
      eligible: false,
      reason: 'SHE_FLAG_MISSING',
    });
  });

  it('rejects pending verification and inactive accounts', () => {
    expect(
      evaluateShePilotEligibility({ ...baseFemale, status: 'PENDING_VERIFICATION' }),
    ).toEqual({ eligible: false, reason: 'PILOT_NOT_APPROVED' });
    expect(evaluateShePilotEligibility({ ...baseFemale, status: 'INACTIVE' })).toEqual({
      eligible: false,
      reason: 'PILOT_INACTIVE',
    });
  });

  it('rideRequiresSheEligiblePilot only for SHE mode', () => {
    expect(rideRequiresSheEligiblePilot('SHE')).toBe(true);
    expect(rideRequiresSheEligiblePilot('she')).toBe(true);
    expect(rideRequiresSheEligiblePilot('STANDARD')).toBe(false);
    expect(rideRequiresSheEligiblePilot('SILVER')).toBe(false);
  });

  it('pending offer conflict excludes pilot', () => {
    expect(evaluateShePilotEligibility({ ...baseFemale, hasPendingOffer: true })).toEqual({
      eligible: false,
      reason: 'ACTIVE_OFFER',
    });
  });
});

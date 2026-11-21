import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
  dispatchMaxRetriesForMode,
  matchingRadiusMetersForMode,
  matchingWeightsForMode,
  rideIsSilverMode,
  searchTimeoutSecondsForMode,
} from '../../src/modules/matching/silverDispatch';
import { ModesService } from '../../src/modules/modes/modes.service';

vi.mock('../../src/config/env', () => ({
  env: () => ({
    MATCHING_RADIUS_METERS: 5000,
    MATCHING_WEIGHT_ETA: 0.4,
    MATCHING_WEIGHT_DISTANCE: 0.2,
    MATCHING_WEIGHT_ELIGIBILITY: 0.15,
    MATCHING_WEIGHT_AVAILABILITY: 0.15,
    MATCHING_WEIGHT_QUALITY: 0.1,
    DISPATCH_MAX_RETRIES: 5,
    DISPATCH_SEARCH_TIMEOUT_SECONDS: 180,
    SILVER_MIN_AGE_YEARS: 60,
    SILVER_MATCHING_WEIGHT_ETA: 0.5,
    SILVER_MATCHING_WEIGHT_DISTANCE: 0.2,
    SILVER_MATCHING_WEIGHT_AVAILABILITY: 0.15,
    SILVER_MATCHING_WEIGHT_QUALITY: 0.1,
    SILVER_MATCHING_WEIGHT_FRESHNESS: 0.05,
    SILVER_MATCHING_RADIUS_MULTIPLIER: 1.2,
    SILVER_DISPATCH_RETRY_BONUS: 2,
    SILVER_SEARCH_TIMEOUT_BONUS_SECONDS: 60,
  }),
}));

describe('Silver Mode dispatch policy', () => {
  it('identifies SILVER rides only', () => {
    expect(rideIsSilverMode('SILVER')).toBe(true);
    expect(rideIsSilverMode('silver')).toBe(true);
    expect(rideIsSilverMode('STANDARD')).toBe(false);
    expect(rideIsSilverMode('SHE')).toBe(false);
  });

  it('uses ETA-first ranking weights for Silver', () => {
    const silver = matchingWeightsForMode('SILVER');
    expect(silver.eta).toBe(0.5);
    expect(silver.distance).toBe(0.2);
    expect(silver.freshness).toBe(0.05);
    expect(silver.eta).toBeGreaterThan(matchingWeightsForMode('STANDARD').eta);
  });

  it('widens Silver search radius modestly without unbounded priority', () => {
    expect(matchingRadiusMetersForMode('STANDARD')).toBe(5000);
    expect(matchingRadiusMetersForMode('SILVER')).toBe(6000);
  });

  it('gives Silver a configurable retry and search-timeout bonus', () => {
    expect(dispatchMaxRetriesForMode('STANDARD')).toBe(5);
    expect(dispatchMaxRetriesForMode('SILVER')).toBe(7);
    expect(searchTimeoutSecondsForMode('STANDARD')).toBe(180);
    expect(searchTimeoutSecondsForMode('SILVER')).toBe(240);
  });
});

describe('Silver eligibility age boundaries', () => {
  const service = new ModesService();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.UTC(2026, 10, 21))); // 2026-11-21
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('age 60 on birthday is eligible when DOB verified', () => {
    const dob = new Date(Date.UTC(1966, 10, 21));
    expect(service.ageInYears(dob)).toBe(60);
    expect(
      service.isSilverEligible({ dateOfBirth: dob, dobVerified: true }),
    ).toBe(true);
  });

  it('age 61 is eligible when DOB verified', () => {
    const dob = new Date(Date.UTC(1965, 10, 21));
    expect(service.ageInYears(dob)).toBe(61);
    expect(
      service.isSilverEligible({ dateOfBirth: dob, dobVerified: true }),
    ).toBe(true);
  });

  it('age 59 is not eligible', () => {
    const dob = new Date(Date.UTC(1967, 10, 21));
    expect(service.ageInYears(dob)).toBe(59);
    expect(
      service.isSilverEligible({ dateOfBirth: dob, dobVerified: true }),
    ).toBe(false);
  });

  it('day before 60th birthday is not eligible', () => {
    const dob = new Date(Date.UTC(1966, 10, 22));
    expect(service.ageInYears(dob)).toBe(59);
    expect(
      service.isSilverEligible({ dateOfBirth: dob, dobVerified: true }),
    ).toBe(false);
  });

  it('rejects unverified DOB even when age is 60+', () => {
    const dob = new Date(Date.UTC(1950, 0, 1));
    expect(
      service.isSilverEligible({ dateOfBirth: dob, dobVerified: false }),
    ).toBe(false);
  });

  it('rejects missing DOB', () => {
    expect(
      service.isSilverEligible({ dateOfBirth: null, dobVerified: true }),
    ).toBe(false);
  });
});

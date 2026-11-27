import { describe, expect, it } from 'vitest';
import {
  applyEma,
  applyHysteresis,
  calculateDemandPressure,
  clampMultiplier,
  isWithinActiveHours,
  mapPressureToMultiplier,
  parseThresholds,
} from '../../src/modules/pricing/algorithms/surge-multiplier';
import { surgeEligibilityService } from '../../src/modules/pricing/services/surge-eligibility.service';
import { DEFAULT_SURGE_THRESHOLDS } from '../../src/modules/pricing/surge.constants';
import type { SurgePolicyRuntime } from '../../src/modules/pricing/surge.types';
import { PricingService } from '../../src/modules/pricing/pricing.service';
import type { PricingConfiguration } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';

const thresholds = parseThresholds([...DEFAULT_SURGE_THRESHOLDS]);

const basePolicy = (): SurgePolicyRuntime => ({
  id: 'policy-1',
  name: 'Hyderabad default',
  cityId: 'hyderabad',
  zoneId: null,
  categoryId: null,
  h3CellId: null,
  enabled: true,
  priority: 100,
  demandWindowSeconds: 300,
  minimumDemand: 2,
  minimumSupply: 0,
  maximumMultiplier: 1.5,
  entryPressure: 0.5,
  exitPressure: 0.35,
  smoothingAlpha: 0.35,
  neighbourRingK: 1,
  maxDataAgeSeconds: 90,
  unmetDemandMultiplier: 1.25,
  thresholds,
  surgeableComponents: [
    'baseFare',
    'distanceCharge',
    'timeCharge',
    'waitingCharge',
    'extras',
  ],
  daysOfWeek: [],
  activeFromMinute: null,
  activeToMinute: null,
  effectiveFrom: new Date(Date.now() - 60_000),
  effectiveUntil: null,
  version: 1,
  published: true,
  emergencyDisabled: false,
});

const demand = (activeDemand: number, availableSupply: number, extras?: Partial<{
  dataAgeSeconds: number;
  degraded: boolean;
}>) => ({
  h3CellId: 'cell-a',
  cityId: 'hyderabad',
  categoryId: 'cat-bike',
  zoneId: null,
  activeDemand,
  availableSupply,
  smoothedActiveDemand: activeDemand,
  smoothedAvailableSupply: availableSupply,
  dataAgeSeconds: extras?.dataAgeSeconds ?? 5,
  calculatedAt: new Date(),
  degraded: extras?.degraded ?? false,
});

describe('surge multiplier algorithm', () => {
  it('TEST A — normal demand keeps 1.00x', () => {
    const pressure = calculateDemandPressure(1, 10);
    expect(pressure).toBeLessThan(0.5);
    expect(mapPressureToMultiplier(pressure, thresholds, 1.5)).toBe(1);
  });

  it('TEST B — high demand maps to configured multiplier', () => {
    const pressure = calculateDemandPressure(8, 4); // 2.0
    expect(pressure).toBe(2);
    expect(mapPressureToMultiplier(pressure, thresholds, 1.5)).toBe(1.4);
  });

  it('TEST C — supply increase lowers pressure toward normal', () => {
    const high = calculateDemandPressure(8, 2); // 4
    const low = calculateDemandPressure(8, 20); // 0.4
    expect(high).toBeGreaterThan(low);
    expect(mapPressureToMultiplier(low, thresholds, 1.5)).toBe(1);

    const smoothed = applyEma(low, high, 0.35);
    expect(smoothed).toBeLessThan(high);
    expect(smoothed).toBeGreaterThan(low);
  });

  it('TEST D — zero supply uses capped unmet pressure (never Infinity)', () => {
    const pressure = calculateDemandPressure(5, 0);
    expect(Number.isFinite(pressure)).toBe(true);
    expect(pressure).toBeLessThanOrEqual(10);

    const result = surgeEligibilityService.evaluate({
      demand: demand(5, 0),
      policy: basePolicy(),
    });
    expect(result.eligibilityStatus).toBe('UNMET_DEMAND');
    expect(result.appliedMultiplier).toBe(1.25);
    expect(result.appliedMultiplier).toBeLessThanOrEqual(1.5);
  });

  it('TEST E — stale data uses safe fallback 1.0x', () => {
    const result = surgeEligibilityService.evaluate({
      demand: demand(10, 1, { dataAgeSeconds: 500 }),
      policy: basePolicy(),
    });
    expect(result.eligibilityStatus).toBe('DEGRADED');
    expect(result.appliedMultiplier).toBe(1);
    expect(result.degraded).toBe(true);
  });

  it('enforces maximum cap', () => {
    expect(clampMultiplier(3, 1.5)).toBe(1.5);
    expect(mapPressureToMultiplier(99, thresholds, 1.5)).toBe(1.5);
  });

  it('applies hysteresis on entry/exit', () => {
    const raising = applyHysteresis({
      proposedMultiplier: 1.25,
      previousApplied: 1,
      smoothedPressure: 0.4,
      entryPressure: 0.5,
      exitPressure: 0.35,
    });
    expect(raising).toBe(1);

    const holding = applyHysteresis({
      proposedMultiplier: 1,
      previousApplied: 1.25,
      smoothedPressure: 0.4,
      entryPressure: 0.5,
      exitPressure: 0.35,
    });
    expect(holding).toBe(1.25);
  });

  it('respects active hours window', () => {
    const mondayNoon = new Date(Date.UTC(2026, 10, 2, 12, 0, 0)); // Mon
    expect(isWithinActiveHours(mondayNoon, [1], 10 * 60, 14 * 60)).toBe(true);
    expect(isWithinActiveHours(mondayNoon, [1], 15 * 60, 18 * 60)).toBe(false);
    expect(isWithinActiveHours(mondayNoon, [2], null, null)).toBe(false);
  });
});

describe('surge eligibility engine', () => {
  it('TEST F — category isolation is call-site responsibility (pressure uses provided category demand)', () => {
    const bike = surgeEligibilityService.evaluate({
      demand: demand(10, 1),
      policy: { ...basePolicy(), categoryId: 'cat-bike' },
    });
    const cab = surgeEligibilityService.evaluate({
      demand: { ...demand(0, 20), categoryId: 'cat-cab', activeDemand: 0, smoothedActiveDemand: 0 },
      policy: { ...basePolicy(), categoryId: 'cat-cab', minimumDemand: 2 },
    });
    expect(bike.appliedMultiplier).toBeGreaterThan(1);
    expect(cab.appliedMultiplier).toBe(1);
    expect(cab.eligibilityStatus).toBe('INELIGIBLE');
  });

  it('disabled policy never surges', () => {
    const result = surgeEligibilityService.evaluate({
      demand: demand(20, 1),
      policy: { ...basePolicy(), enabled: false },
    });
    expect(result.appliedMultiplier).toBe(1);
    expect(result.eligibilityStatus).toBe('DISABLED');
  });

  it('She Mode force-zero excludes surge', () => {
    const result = surgeEligibilityService.evaluate({
      demand: demand(20, 1),
      policy: basePolicy(),
      forceZeroSurge: true,
    });
    expect(result.appliedMultiplier).toBe(1);
    expect(result.eligibilityStatus).toBe('EXCLUDED');
    expect(result.zeroSurgeForced).toBe(true);
  });

  it('emergency-disabled policy never applies surge', () => {
    const policy = { ...basePolicy(), emergencyDisabled: true };
    const result = surgeEligibilityService.evaluate({
      demand: demand(20, 1),
      policy,
    });
    expect(result.appliedMultiplier).toBe(1);
    expect(result.eligibilityStatus).toBe('DISABLED');
    expect(result.eligibilityReason).toContain('emergency');
  });

  it('draft unpublished policy never applies surge', () => {
    const policy = { ...basePolicy(), published: false, enabled: false };
    const result = surgeEligibilityService.evaluate({
      demand: demand(20, 1),
      policy,
    });
    expect(result.appliedMultiplier).toBe(1);
    expect(result.eligibilityStatus).toBe('DISABLED');
  });
});

describe('fare calculation with surge (TEST G / J)', () => {
  const service = new PricingService();
  const pricing = {
    id: '00000000-0000-0000-0000-000000000001',
    serviceCategoryId: '00000000-0000-0000-0000-000000000002',
    vehicleCategoryId: '00000000-0000-0000-0000-000000000003',
    zoneId: null,
    currency: 'INR',
    baseFare: new Decimal(100),
    perKmRate: new Decimal(0),
    perMinuteRate: new Decimal(0),
    waitingPerMinute: new Decimal(0),
    minimumFare: new Decimal(40),
    cancellationFee: new Decimal(20),
    commissionPercent: new Decimal(20),
    isActive: true,
    effectiveFrom: new Date(),
    effectiveTo: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as PricingConfiguration;

  it('applies 1.25x surge then silver discount with decimal money', () => {
    const result = service.calculate({
      pricing,
      distanceKm: 0,
      durationMinutes: 0,
      waitingMinutes: 0,
      extras: 0,
      silverEligible: true,
      surgeMultiplier: 1.25,
    });

    expect(result.normalFare).toBe(100);
    expect(result.surgeAdjustment).toBe(25);
    expect(result.subtotal).toBe(125);
    expect(result.discountAmount).toBe(12.5);
    expect(result.total).toBe(112.5);
  });

  it('does not double-apply surge when multiplier already baked into quote path', () => {
    const once = service.calculate({
      pricing,
      distanceKm: 0,
      durationMinutes: 0,
      waitingMinutes: 0,
      extras: 0,
      silverEligible: false,
      surgeMultiplier: 1.25,
    });
    // Re-running with same multiplier is idempotent for a locked quote amount.
    const again = service.calculate({
      pricing,
      distanceKm: 0,
      durationMinutes: 0,
      waitingMinutes: 0,
      extras: 0,
      silverEligible: false,
      surgeMultiplier: 1.25,
    });
    expect(once.total).toBe(again.total);
    expect(once.total).toBe(125);
  });
});

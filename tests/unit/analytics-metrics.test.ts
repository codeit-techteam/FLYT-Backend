import { describe, expect, it } from 'vitest';
import { FLYT_CITIES } from '../../src/modules/geo/cities';
import { cityPickupBounds, ridePickupWithinCityWhere } from '../../src/modules/admin/ride-city-filter';
import {
  buildTwoHourActivityBuckets,
  computeDemandLevel,
  endOfIstDay,
  mapServiceCategoryToVehicleBucket,
  ratePct,
  resolveAnalyticsDateRange,
  resolveGrossBookingValue,
  rideOutcomeRates,
  startOfIstDay,
  todayIstIsoDate,
  twoHourBucketLabel,
} from '../../src/modules/admin/analytics-metrics';

describe('analytics-metrics', () => {
  it('ratePct returns null when denominator is zero', () => {
    expect(ratePct(5, 0)).toBeNull();
    expect(ratePct(0, 10)).toBe(0);
  });

  it('rideOutcomeRates uses completed+cancelled denominator', () => {
    expect(rideOutcomeRates(80, 20)).toEqual({
      completionRatePct: 80,
      cancellationRatePct: 20,
    });
    expect(rideOutcomeRates(0, 0).completionRatePct).toBeNull();
  });

  it('computeDemandLevel applies thresholds and zero-online rule', () => {
    expect(computeDemandLevel(10, 0)).toBe('high');
    expect(computeDemandLevel(0, 0)).toBe('low');
    expect(computeDemandLevel(3, 10)).toBe('moderate');
    expect(computeDemandLevel(5, 10)).toBe('high');
  });

  it('twoHourBucketLabel buckets hours correctly', () => {
    expect(twoHourBucketLabel(0)).toBe('00');
    expect(twoHourBucketLabel(1)).toBe('00');
    expect(twoHourBucketLabel(23)).toBe('22');
    const buckets = buildTwoHourActivityBuckets([
      { hour: 1, count: 3 },
      { hour: 2, count: 2 },
    ]);
    expect(buckets.find((b) => b.hour === '00')?.rides).toBe(3);
    expect(buckets.find((b) => b.hour === '02')?.rides).toBe(2);
  });

  it('mapServiceCategoryToVehicleBucket matches substrings', () => {
    expect(mapServiceCategoryToVehicleBucket('FLYT_BIKE')).toBe('bike');
    expect(mapServiceCategoryToVehicleBucket('premium_sedan')).toBe('sedan');
    expect(mapServiceCategoryToVehicleBucket('unknown')).toBeNull();
  });

  it('city ride filters isolate Kolkata from Hyderabad bounds', () => {
    const kol = cityPickupBounds('kolkata');
    const hyd = cityPickupBounds('hyderabad');
    expect(kol.swLat).not.toBe(hyd.swLat);
    const kolkataWhere = ridePickupWithinCityWhere('kolkata');
    const hyderabadWhere = ridePickupWithinCityWhere('hyderabad');
    expect(kolkataWhere).not.toEqual(hyderabadWhere);
    expect(FLYT_CITIES.kolkata!.bounds.northEast.latitude).toBeGreaterThan(
      FLYT_CITIES.hyderabad!.bounds.southWest.latitude,
    );
  });

  it('resolveAnalyticsDateRange expands YYYY-MM-DD to full IST days', () => {
    const { from, to } = resolveAnalyticsDateRange('2026-11-25', '2026-11-25');
    expect(from.toISOString()).toBe(startOfIstDay('2026-11-25').toISOString());
    expect(to.toISOString()).toBe(endOfIstDay('2026-11-25').toISOString());
    expect(to.getTime() - from.getTime()).toBeGreaterThan(23 * 60 * 60 * 1000);
  });

  it('resolveAnalyticsDateRange rejects inverted and oversized ranges', () => {
    expect(() => resolveAnalyticsDateRange('2026-11-26', '2026-11-25')).toThrow(
      /Start date/,
    );
    expect(() => resolveAnalyticsDateRange('2024-01-01', '2026-01-10')).toThrow(
      /366/,
    );
  });

  it('todayIstIsoDate returns YYYY-MM-DD', () => {
    expect(todayIstIsoDate()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('resolveGrossBookingValue prefers payments then falls back to fares', () => {
    expect(
      resolveGrossBookingValue({ paymentsTotal: 500, completedFareTotal: 1200 }),
    ).toBe(500);
    expect(
      resolveGrossBookingValue({ paymentsTotal: 0, completedFareTotal: 1208.3 }),
    ).toBe(1208.3);
    expect(
      resolveGrossBookingValue({ paymentsTotal: 0, completedFareTotal: 0 }),
    ).toBe(0);
  });
});
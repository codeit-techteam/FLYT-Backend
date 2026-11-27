import { describe, expect, it } from 'vitest';
import {
  parseAdminCityIdParam,
  resolveCityFromLatLngPair,
  resolveRideCityFromLatLng,
  resolveSosCityFromIncident,
  ridePickupWithinCityWhere,
  toFiniteCoord,
} from '../../src/modules/admin/ride-city-filter';

describe('admin ride city filter', () => {
  it('resolves Kolkata pickup GPS without defaulting to Hyderabad', () => {
    const city = resolveRideCityFromLatLng(22.5726, 88.3639);
    expect(city?.cityId).toBe('kolkata');
    expect(city?.city).toBe('Kolkata');
    expect(city?.state).toBe('West Bengal');
  });

  it('resolves Hyderabad pickup GPS', () => {
    const city = resolveRideCityFromLatLng(17.4435, 78.3772);
    expect(city?.cityId).toBe('hyderabad');
    expect(city?.city).toBe('Hyderabad');
  });

  it('returns null for unserved coordinates (no Hyderabad fallback)', () => {
    expect(resolveRideCityFromLatLng(13.0827, 80.2707)).toBeNull();
    expect(resolveRideCityFromLatLng(Number.NaN, Number.NaN)).toBeNull();
  });

  it('parses cityId query without inventing a default city', () => {
    expect(parseAdminCityIdParam(undefined)).toBeNull();
    expect(parseAdminCityIdParam('all')).toBeNull();
    expect(parseAdminCityIdParam('kolkata')).toBe('kolkata');
    expect(parseAdminCityIdParam('hyderabad')).toBe('hyderabad');
    expect(() => parseAdminCityIdParam('mumbai')).toThrow();
  });

  it('builds pickup bbox filters for Kolkata that exclude Hyderabad coords', () => {
    const where = ridePickupWithinCityWhere('kolkata');
    expect(where.pickupLat).toEqual({ gte: 22.25, lte: 23.05 });
    expect(where.pickupLng).toEqual({ gte: 88.15, lte: 88.55 });
  });

  it('does not resolve city from invalid pickup coordinates', () => {
    expect(toFiniteCoord('not-a-number')).toBeNull();
    expect(resolveCityFromLatLngPair(Number.NaN, 78.3772)).toBeNull();
    expect(resolveCityFromLatLngPair(17.4435, undefined)).toBeNull();
  });

  it('resolves SOS city from last coords before trigger', () => {
    const fromLast = resolveSosCityFromIncident({
      lastLatitude: 22.5726,
      lastLongitude: 88.3639,
      triggerLatitude: 17.4435,
      triggerLongitude: 78.3772,
    });
    expect(fromLast?.cityId).toBe('kolkata');

    const fromTrigger = resolveSosCityFromIncident({
      lastLatitude: null,
      lastLongitude: null,
      triggerLatitude: 17.4435,
      triggerLongitude: 78.3772,
    });
    expect(fromTrigger?.cityId).toBe('hyderabad');
  });
});

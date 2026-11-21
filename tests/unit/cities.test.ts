import { describe, expect, it } from 'vitest';
import {
  findCityForLatLng,
  resolveCityIdFromBounds,
  resolveCityIdFromLatLng,
  servedCityNames,
} from '../../src/modules/geo/cities';

describe('operating cities', () => {
  it('maps Hyderabad GPS to hyderabad', () => {
    expect(resolveCityIdFromLatLng(17.4435, 78.3772)).toBe('hyderabad');
    expect(findCityForLatLng(17.4435, 78.3772)?.name).toBe('Hyderabad');
  });

  it('maps Kolkata, Howrah, and Hooghly GPS to kolkata', () => {
    expect(resolveCityIdFromLatLng(22.5726, 88.3639)).toBe('kolkata');
    expect(resolveCityIdFromLatLng(22.5958, 88.2636)).toBe('kolkata');
    // Bandel / Keota — the Pilot home map in Hooghly
    expect(resolveCityIdFromLatLng(22.91, 88.4)).toBe('kolkata');
  });

  it('resolves a Kolkata map viewport to kolkata', () => {
    expect(
      resolveCityIdFromBounds({
        northEast: { latitude: 23.0, longitude: 88.5 },
        southWest: { latitude: 22.4, longitude: 88.2 },
      }),
    ).toBe('kolkata');
  });

  it('does not claim an unserved city', () => {
    expect(resolveCityIdFromLatLng(13.0827, 80.2707)).toBeNull();
    expect(servedCityNames()).toContain('Kolkata');
    expect(servedCityNames()).toContain('Hyderabad');
  });
});

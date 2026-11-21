import { describe, expect, it } from 'vitest';
import { partsFromGoogleComponents } from '../../src/infrastructure/maps/addressParts';

describe('reverse geocode address parts', () => {
  it('reads Kolkata locality fields from Google address components', () => {
    const parts = partsFromGoogleComponents([
      { long_name: 'Howrah', types: ['sublocality_level_1', 'sublocality', 'political'] },
      { long_name: 'Kolkata', types: ['locality', 'political'] },
      { long_name: 'West Bengal', types: ['administrative_area_level_1', 'political'] },
      { long_name: 'India', types: ['country', 'political'] },
    ]);
    expect(parts.city).toBe('Kolkata');
    expect(parts.area).toBe('Howrah');
    expect(parts.state).toBe('West Bengal');
    expect(parts.country).toBe('India');
  });

  it('does not invent a city when components are missing', () => {
    expect(partsFromGoogleComponents(undefined)).toEqual({
      city: undefined,
      locality: undefined,
      area: undefined,
      state: undefined,
      country: undefined,
    });
  });
});

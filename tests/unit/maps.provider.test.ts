import { describe, expect, it } from 'vitest';
import { DevelopmentMapsProvider } from '../../src/infrastructure/maps/development.maps';

describe('DevelopmentMapsProvider', () => {
  const maps = new DevelopmentMapsProvider();

  it('computes a haversine route with polyline', async () => {
    const route = await maps.getRoute(
      { lat: 17.4435, lng: 78.3772 },
      { lat: 17.4401, lng: 78.3489 },
    );
    expect(route.provider).toBe('development');
    expect(route.distanceMeters).toBeGreaterThan(1000);
    expect(route.durationSeconds).toBeGreaterThan(60);
    expect(route.polyline).toBeTruthy();
  });

  it('returns development place suggestions', async () => {
    const suggestions = await maps.autocompletePlaces({ query: 'airport' });
    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions[0]?.placeId).toBe('dev_airport');
  });

  it('returns place details for known ids', async () => {
    const details = await maps.getPlaceDetails({ placeId: 'dev_hitech' });
    expect(details?.location.lat).toBeCloseTo(17.4435, 3);
  });

  it('builds a route matrix', async () => {
    const matrix = await maps.computeRouteMatrix(
      [{ lat: 17.44, lng: 78.38 }],
      [
        { lat: 17.45, lng: 78.39 },
        { lat: 17.42, lng: 78.35 },
      ],
    );
    expect(matrix).toHaveLength(2);
    expect(matrix.every((e) => e.status === 'OK')).toBe(true);
  });
});

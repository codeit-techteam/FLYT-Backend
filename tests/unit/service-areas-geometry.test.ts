import { describe, expect, it } from 'vitest';
import {
  approximateAreaSqKm,
  parsePolygonInput,
  ringCentroid,
} from '../../src/modules/service-areas/geometry';

describe('service-areas geometry helpers', () => {
  const hydRing: Array<[number, number]> = [
    [78.3, 17.3],
    [78.55, 17.3],
    [78.55, 17.55],
    [78.3, 17.55],
    [78.3, 17.3],
  ];

  it('parses and closes a polygon ring', () => {
    const open = {
      type: 'Polygon',
      coordinates: [
        [
          [78.3, 17.3],
          [78.55, 17.3],
          [78.55, 17.55],
          [78.3, 17.55],
        ],
      ],
    };
    const polygon = parsePolygonInput(open);
    expect(polygon.type).toBe('Polygon');
    const outer = polygon.coordinates[0]!;
    expect(outer[0]).toEqual(outer[outer.length - 1]);
  });

  it('rejects invalid coordinates', () => {
    expect(() =>
      parsePolygonInput({
        type: 'Polygon',
        coordinates: [
          [
            [200, 17],
            [78.5, 17],
            [78.5, 18],
            [200, 17],
          ],
        ],
      }),
    ).toThrow();
  });

  it('computes a positive approximate area', () => {
    expect(approximateAreaSqKm(hydRing)).toBeGreaterThan(100);
  });

  it('computes a centroid inside the ring bounds', () => {
    const c = ringCentroid(hydRing);
    expect(c.lat).toBeGreaterThan(17.3);
    expect(c.lat).toBeLessThan(17.55);
    expect(c.lng).toBeGreaterThan(78.3);
    expect(c.lng).toBeLessThan(78.55);
  });
});

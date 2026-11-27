import { describe, expect, it } from 'vitest';
import { h3Service } from '../../src/modules/heatmap/services/h3.service';
import { heatmapCalculationService } from '../../src/modules/heatmap/services/heatmap-calculation.service';
import { defaultHeatmapConfig } from '../../src/modules/heatmap/heatmap.config';
import {
  HEATMAP_DEFAULT_RESOLUTION,
  HEATMAP_KEYS,
  HEATMAP_SUPPORTED_RESOLUTIONS,
} from '../../src/modules/heatmap/heatmap.constants';

describe('H3 service', () => {
  const hydLat = 17.385;
  const hydLng = 78.4867;

  it('converts Hyderabad coordinates to a valid H3 cell', () => {
    const cell = h3Service.latLngToCell(hydLat, hydLng, 8);
    expect(h3Service.isValidCell(cell)).toBe(true);
    expect(h3Service.getResolution(cell)).toBe(8);
  });

  it('rejects invalid coordinates', () => {
    expect(() => h3Service.latLngToCell(999, 0, 8)).toThrow();
    expect(() => h3Service.latLngToCell(0, 999, 8)).toThrow();
  });

  it('generates a closed polygon boundary', () => {
    const cell = h3Service.latLngToCell(hydLat, hydLng, 8);
    const ring = h3Service.cellToPolygon(cell);
    expect(ring.length).toBeGreaterThanOrEqual(7);
    expect(ring[0]).toEqual(ring[ring.length - 1]);
  });

  it('returns neighbours via gridDisk', () => {
    const cell = h3Service.latLngToCell(hydLat, hydLng, 8);
    const neighbours = h3Service.neighbours(cell, 1);
    expect(neighbours.length).toBe(7);
    expect(neighbours).toContain(cell);
  });

  it('supports configured resolutions 8 and 9', () => {
    expect(HEATMAP_SUPPORTED_RESOLUTIONS).toEqual([8, 9]);
    const c8 = h3Service.latLngToCell(hydLat, hydLng, 8);
    const c9 = h3Service.latLngToCell(hydLat, hydLng, 9);
    expect(c8).not.toBe(c9);
    expect(h3Service.convertResolution(c8, 9)).toBeTruthy();
  });

  it('enumerates cells in a viewport bounds', () => {
    const cells = h3Service.cellsInBounds(
      {
        northEast: { latitude: 17.45, longitude: 78.52 },
        southWest: { latitude: 17.35, longitude: 78.42 },
      },
      HEATMAP_DEFAULT_RESOLUTION,
    );
    expect(cells.length).toBeGreaterThan(5);
    expect(cells.length).toBeLessThan(500);
  });

  it('indexes Kolkata coordinates at the same production resolution', () => {
    const cell = h3Service.latLngToCell(22.5726, 88.3639, 8);
    expect(h3Service.isValidCell(cell)).toBe(true);
    expect(h3Service.getResolution(cell)).toBe(8);
    const hyd = h3Service.latLngToCell(17.385, 78.4867, 8);
    expect(cell).not.toBe(hyd);
  });
});

describe('Heatmap calculation', () => {
  const config = defaultHeatmapConfig();

  it('computes demand pressure as demand / max(1, supply)', () => {
    expect(heatmapCalculationService.calculatePressure(20, 4)).toBe(5);
    expect(heatmapCalculationService.calculatePressure(12, 8)).toBe(1.5);
    expect(heatmapCalculationService.calculatePressure(5, 10)).toBe(0.5);
  });

  it('handles zero supply with unmet demand without Infinity/NaN', () => {
    const result = heatmapCalculationService.calculate({
      activeDemand: 3,
      availablePilots: 0,
      config,
    });
    expect(Number.isFinite(result.demandPressure)).toBe(true);
    expect(result.unmetDemand).toBe(true);
    expect(result.intensity).toBe('RED');
  });

  it('marks zero/zero as GREY insufficient data', () => {
    const result = heatmapCalculationService.calculate({
      activeDemand: 0,
      availablePilots: 0,
      config,
    });
    expect(result.intensity).toBe('GREY');
    expect(result.demandPressure).toBe(0);
  });

  it('classifies thresholds into colour bands', () => {
    expect(
      heatmapCalculationService.calculate({
        activeDemand: 1,
        availablePilots: 4,
        config,
      }).intensity,
    ).toBe('GREEN');
    expect(
      heatmapCalculationService.calculate({
        activeDemand: 6,
        availablePilots: 4,
        config,
      }).intensity,
    ).toBe('YELLOW');
    expect(
      heatmapCalculationService.calculate({
        activeDemand: 14,
        availablePilots: 4,
        config,
      }).intensity,
    ).toBe('ORANGE');
    expect(
      heatmapCalculationService.calculate({
        activeDemand: 24,
        availablePilots: 4,
        config,
      }).intensity,
    ).toBe('RED');
  });

  it('applies EMA smoothing', () => {
    const smoothed = heatmapCalculationService.applyEma(5, 1, 0.35);
    expect(smoothed).toBeCloseTo(0.35 * 5 + 0.65 * 1, 5);
  });

  it('applies hysteresis when downgrading colour bands', () => {
    const downgrade = heatmapCalculationService.classifyIntensity(
      config.redThreshold - 0.05,
      config,
      'RED',
      false,
    );
    expect(downgrade).toBe('RED');

    const clearDowngrade = heatmapCalculationService.classifyIntensity(
      config.redThreshold - config.hysteresisMargin - 0.5,
      config,
      'RED',
      false,
    );
    expect(clearDowngrade).not.toBe('RED');
  });
});

describe('Heatmap Redis key design', () => {
  it('namespaces cell and pilot keys', () => {
    expect(HEATMAP_KEYS.cell(8, 'cat', 'abc')).toBe('heatmap:cell:8:cat:abc');
    expect(HEATMAP_KEYS.pilotCell('p1')).toBe('heatmap:pilot:p1:cell');
    expect(HEATMAP_KEYS.demandSet(8, 'cat', 'abc')).toContain('heatmap:demand');
  });
});

describe('Heatmap category compatibility', () => {
  it('maps CAB pilot vehicles to car request codes including MINI/SEDAN/SUV', async () => {
    const { requestCodesServedByPilot } = await import(
      '../../src/modules/heatmap/heatmap-category.util'
    );
    const codes = requestCodesServedByPilot('CAB');
    expect(codes).toEqual(expect.arrayContaining(['CAB', 'MINI', 'SEDAN', 'SUV']));
    expect(codes).not.toContain('BIKE');
  });

  it('keeps BIKE exact-only', async () => {
    const { requestCodesServedByPilot } = await import(
      '../../src/modules/heatmap/heatmap-category.util'
    );
    expect(requestCodesServedByPilot('BIKE')).toEqual(['BIKE']);
  });
});

describe('Heatmap configuration inheritance', () => {
  const defaults = {
    resolution: 8,
    demandWindowSeconds: 300,
    pilotFreshnessSeconds: 60,
    greenThreshold: 0.5,
    yellowThreshold: 1.5,
    orangeThreshold: 3,
    redThreshold: 5,
    zeroSupplyIntensity: 'RED' as const,
    emaAlpha: 0.35,
    hysteresisMargin: 0.25,
    broadcastIntervalMs: 5000,
    snapshotIntervalSeconds: 60,
    enabled: true,
  };

  it('overrides only the fields a child scope sets', async () => {
    const { mergeHeatmapLayers } = await import(
      '../../src/modules/heatmap/heatmap-config.resolve'
    );
    const merged = mergeHeatmapLayers(
      defaults,
      [
        {
          scope: 'GLOBAL',
          label: 'Global Default',
          scopeKey: 'global',
          version: 1,
          values: { resolution: 8, demandWindowSeconds: 300, pilotFreshnessSeconds: 60 },
        },
        {
          scope: 'CITY',
          label: 'Hyderabad',
          scopeKey: 'city:hyderabad',
          version: 2,
          values: { resolution: 8 },
        },
        {
          scope: 'ZONE',
          label: 'Gachibowli',
          scopeKey: 'zone:gachibowli',
          version: 3,
          values: { pilotFreshnessSeconds: 45 },
        },
        {
          scope: 'CATEGORY',
          label: 'Bike',
          scopeKey: 'city-category:hyderabad:bike',
          version: 4,
          values: { demandWindowSeconds: 180 },
        },
      ],
      'CATEGORY',
    );

    expect(merged.values.resolution).toBe(8);
    expect(merged.values.pilotFreshnessSeconds).toBe(45);
    expect(merged.values.demandWindowSeconds).toBe(180);
    expect(merged.fields.demandWindowSeconds.overriddenHere).toBe(true);
    expect(merged.fields.pilotFreshnessSeconds.overriddenHere).toBe(false);
    expect(merged.fields.pilotFreshnessSeconds.sourceLabel).toBe('Gachibowli');
    expect(merged.fields.resolution.sourceLabel).toBe('Hyderabad');
  });

  it('inherits enabled=false and does not treat a null child as enabled', async () => {
    const { mergeHeatmapLayers } = await import(
      '../../src/modules/heatmap/heatmap-config.resolve'
    );
    const merged = mergeHeatmapLayers(
      defaults,
      [
        {
          scope: 'CITY',
          label: 'Hyderabad',
          scopeKey: 'city:hyderabad',
          version: 2,
          values: { enabled: false },
        },
        {
          scope: 'ZONE',
          label: 'Gachibowli',
          scopeKey: 'zone:gachibowli',
          version: 3,
          values: { pilotFreshnessSeconds: 45 },
        },
      ],
      'ZONE',
    );
    expect(merged.values.enabled).toBe(false);
    expect(merged.fields.enabled.overriddenHere).toBe(false);
    expect(merged.fields.pilotFreshnessSeconds.overriddenHere).toBe(true);
  });

  it('rejects unordered thresholds, bad resolution, window, and freshness', async () => {
    const { validateOverridePatch } = await import(
      '../../src/modules/heatmap/heatmap-config.resolve'
    );
    expect(() =>
      validateOverridePatch(
        { greenThreshold: 5, yellowThreshold: 1, orangeThreshold: 3, redThreshold: 4 },
        defaults,
      ),
    ).toThrow(/strictly ordered/);
    expect(() => validateOverridePatch({ resolution: 7 }, defaults)).toThrow(/resolution/i);
    expect(() => validateOverridePatch({ demandWindowSeconds: 10 }, defaults)).toThrow(/Demand window/);
    expect(() => validateOverridePatch({ pilotFreshnessSeconds: 5 }, defaults)).toThrow(/freshness/i);
    expect(() => validateOverridePatch({ greenThreshold: -1 }, defaults)).toThrow(/non-negative/);
  });

  it('builds stable scope keys and parent chains', async () => {
    const { heatmapScopeKey, parentLayerKeys } = await import(
      '../../src/modules/heatmap/heatmap-config.resolve'
    );
    expect(heatmapScopeKey({ scope: 'GLOBAL' })).toBe('global');
    expect(heatmapScopeKey({ scope: 'CITY', cityId: 'hyderabad' })).toBe('city:hyderabad');
    expect(heatmapScopeKey({ scope: 'ZONE', cityId: 'hyderabad', zoneId: 'zone-1' })).toBe(
      'zone:zone-1',
    );
    expect(
      heatmapScopeKey({ scope: 'CATEGORY', cityId: 'hyderabad', categoryId: 'bike' }),
    ).toBe('city-category:hyderabad:bike');
    expect(parentLayerKeys({ scope: 'CITY', cityId: 'hyderabad' })).toEqual(['global']);
    expect(
      parentLayerKeys({
        scope: 'CATEGORY',
        cityId: 'hyderabad',
        zoneId: 'zone-1',
        categoryId: 'bike',
      }),
    ).toEqual(['global', 'city:hyderabad', 'zone:zone-1', 'city-category:hyderabad:bike']);
  });
});

describe('Heatmap zero-demand cells', () => {
  it('does not mark zero demand + zero supply as critical unmet demand', () => {
    const result = heatmapCalculationService.calculate({
      activeDemand: 0,
      availablePilots: 0,
      config: defaultHeatmapConfig(),
    });
    expect(result.unmetDemand).toBe(false);
    expect(result.intensity).toBe('GREY');
  });
});

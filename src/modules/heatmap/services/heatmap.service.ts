import { prisma } from '../../../config/database';
import { AppError } from '../../../common/errors/AppError';
import { env } from '../../../config/env';
import { cityDisplayName, FLYT_CITIES, getFlytCity, resolveCityIdFromBounds } from '../../geo/cities';
import { getHeatmapConfig } from '../heatmap.config';
import {
  HEATMAP_CLIENT_STALE_SECONDS,
  HEATMAP_COLOR_LABELS,
  HEATMAP_DEFAULT_CITY_ID,
  HEATMAP_ROOMS,
} from '../heatmap.constants';
import type {
  HeatmapBounds,
  HeatmapCellPayload,
  HeatmapInitialPayload,
} from '../heatmap.types';
import { heatmapAggregationService } from './heatmap-aggregation.service';
import { heatmapCacheService } from './heatmap-cache.service';
import { heatmapCalculationService } from './heatmap-calculation.service';
import { heatmapDemandService } from './heatmap-demand.service';
import { heatmapSupplyService } from './heatmap-supply.service';
import { h3Service } from './h3.service';

function resolveDefaultCityId(): string {
  return env().HEATMAP_DEFAULT_CITY_ID ?? HEATMAP_DEFAULT_CITY_ID;
}

/** Ray-casting point-in-ring for GeoJSON Polygon rings ([lng, lat][]). */
function pointInRing(lat: number, lng: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0]!;
    const yi = ring[i]![1]!;
    const xj = ring[j]![0]!;
    const yj = ring[j]![1]!;
    const intersect =
      yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + Number.EPSILON) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export class HeatmapService {
  async getInitial(input: {
    cityId?: string;
    categoryId: string;
    bounds?: HeatmapBounds;
    resolution?: number;
    zoneId?: string;
  }): Promise<HeatmapInitialPayload> {
    const cityId =
      input.cityId ??
      (input.bounds ? resolveCityIdFromBounds(input.bounds) : null) ??
      resolveDefaultCityId();
    const config = await getHeatmapConfig({
      cityId,
      categoryId: input.categoryId,
      zoneId: input.zoneId,
    });
    if (!config.enabled) {
      throw AppError.badRequest(
        'Heatmap is disabled for this scope. Disabled configuration skips live reads until it is enabled again.',
      );
    }

    const bounds =
      input.bounds ??
      (input.zoneId
        ? (await this.boundsForZone(input.zoneId)) ?? (await this.defaultBoundsForCity(cityId))
        : await this.defaultBoundsForCity(cityId));

    const viewResolution = input.resolution ?? config.resolution;
    let cells = await heatmapAggregationService.getCellsForViewport({
      cityId,
      categoryId: input.categoryId,
      zoneId: input.zoneId,
      bounds,
      resolution: viewResolution,
      includeGeometry: true,
    });

    if (input.zoneId) {
      cells = await this.filterCellsByZone(cells, input.zoneId);
    }

    const updatedAt =
      (await heatmapCacheService.getCityUpdatedAt(cityId)) ?? new Date().toISOString();
    const generatedAt = new Date().toISOString();

    return {
      type: 'heatmap:initial',
      cityId,
      categoryId: input.categoryId,
      zoneId: input.zoneId ?? null,
      resolution: viewResolution,
      resolutionMismatch: viewResolution !== config.resolution,
      updatedAt,
      staleAfterSeconds: HEATMAP_CLIENT_STALE_SECONDS,
      isDemo: false,
      cells,
      legend: heatmapCalculationService.legend(config).map((l) => ({
        ...l,
        label: HEATMAP_COLOR_LABELS[l.color] ?? l.label,
      })),
      appliedConfig: {
        resolution: config.resolution,
        demandWindowSeconds: config.demandWindowSeconds,
        pilotFreshnessSeconds: config.pilotFreshnessSeconds,
        configVersion: config.configVersion,
        scopeKey: config.scopeKey,
        enabled: config.enabled,
        generatedAt,
        layers: config.layers,
      },
    };
  }

  /** Read cell metrics without mutating EMA state when a cache entry exists. */
  async getCell(h3CellId: string, categoryId: string, cityId?: string) {
    h3Service.assertValidCell(h3CellId);
    const city = cityId ?? resolveDefaultCityId();
    const config = await getHeatmapConfig({ cityId: city, categoryId });
    const resolution = config.resolution;

    const cached = await heatmapCacheService.getCell(resolution, categoryId, h3CellId);
    if (cached) {
      const updatedAt =
        (await heatmapCacheService.getCityUpdatedAt(city)) ?? cached.calculatedAt;
      return {
        h3CellId,
        activeDemand: cached.activeDemand,
        availablePilots: cached.availablePilots,
        demandPressure: cached.demandPressure,
        smoothedPressure: cached.smoothedPressure,
        intensity: cached.intensity,
        color: cached.intensity,
        unmetDemand: cached.activeDemand > 0 && cached.availablePilots === 0,
        calculatedAt: cached.calculatedAt,
        dataFreshnessSeconds: Math.max(
          0,
          Math.floor((Date.now() - Date.parse(cached.calculatedAt)) / 1000),
        ),
        center: h3Service.cellToCenter(h3CellId),
        vertices: h3Service.cellToPolygon(h3CellId),
        categoryId,
        resolution,
        cityId: city,
        cityUpdatedAt: updatedAt,
        insights: this.buildInsights({
          activeDemand: cached.activeDemand,
          availablePilots: cached.availablePilots,
          demandPressure: cached.demandPressure,
          intensity: cached.intensity,
          dataFreshnessSeconds: Math.max(
            0,
            Math.floor((Date.now() - Date.parse(cached.calculatedAt)) / 1000),
          ),
        }),
      };
    }

    const cell = await heatmapAggregationService.recalculateCell({
      cityId: city,
      categoryId,
      h3CellId,
      resolution,
    });
    if (!cell) throw AppError.notFound('Heatmap cell not found');
    return {
      ...cell,
      cityId: city,
      insights: this.buildInsights(cell),
    };
  }

  async getTopPressureCells(input: {
    cityId?: string;
    categoryId: string;
    zoneId?: string;
    resolution?: number;
    limit?: number;
    sort?: 'pressure' | 'demand' | 'supply' | 'recent';
  }) {
    const cityId = input.cityId ?? resolveDefaultCityId();
    const limit = Math.min(Math.max(input.limit ?? 40, 1), 100);
    const sort = input.sort ?? 'pressure';

    const initial = await this.getInitial({
      cityId,
      categoryId: input.categoryId,
      zoneId: input.zoneId,
      resolution: input.resolution,
    });

    const sorted = [...initial.cells].sort((a, b) => {
      switch (sort) {
        case 'demand':
          return b.activeDemand - a.activeDemand || b.demandPressure - a.demandPressure;
        case 'supply':
          return a.availablePilots - b.availablePilots || b.demandPressure - a.demandPressure;
        case 'recent':
          return Date.parse(b.calculatedAt) - Date.parse(a.calculatedAt);
        case 'pressure':
        default:
          return b.demandPressure - a.demandPressure || b.activeDemand - a.activeDemand;
      }
    });

    const zoneName = input.zoneId
      ? (
          await prisma.serviceZone.findUnique({
            where: { id: input.zoneId },
            select: { name: true },
          })
        )?.name ?? null
      : null;

    return {
      cityId,
      categoryId: input.categoryId,
      zoneId: input.zoneId ?? null,
      zoneName,
      updatedAt: initial.updatedAt,
      resolution: initial.resolution,
      sort,
      cells: sorted.slice(0, limit).map((cell, index) => ({
        rank: index + 1,
        h3CellId: cell.h3CellId,
        cityId,
        zoneName,
        activeDemand: cell.activeDemand,
        availablePilots: cell.availablePilots,
        demandPressure: cell.demandPressure,
        smoothedPressure: cell.smoothedPressure,
        intensity: cell.intensity,
        unmetDemand: cell.unmetDemand,
        calculatedAt: cell.calculatedAt,
        center: cell.center,
        vertices: cell.vertices,
        categoryId: cell.categoryId,
        resolution: cell.resolution,
      })),
    };
  }

  async listZones(cityId?: string) {
    const city = cityId ?? resolveDefaultCityId();
    const zones = await prisma.serviceZone.findMany({
      where: {
        isActive: true,
        OR: [
          { cityId: city },
          { city: { equals: cityDisplayName(city), mode: 'insensitive' } },
        ],
      },
      orderBy: { name: 'asc' },
    });
    return zones.map((z) => ({
      id: z.id,
      code: z.code,
      name: z.name,
      city: z.city,
      cityId: z.cityId,
      isActive: z.isActive,
      boundaryGeoJson: z.boundaryGeoJson ? JSON.parse(z.boundaryGeoJson) : null,
    }));
  }

  async getConfiguration(cityId?: string) {
    const city = cityId ?? resolveDefaultCityId();
    return getHeatmapConfig({ cityId: city });
  }

  async listConfigurations(cityId?: string) {
    return prisma.heatmapConfiguration.findMany({
      where: cityId ? { cityId } : undefined,
      orderBy: { updatedAt: 'desc' },
      include: {
        zone: { select: { id: true, code: true, name: true } },
        category: { select: { id: true, code: true, name: true } },
      },
    });
  }

  async analytics(input: {
    cityId?: string;
    categoryId?: string;
    zoneId?: string;
    from?: Date;
    to?: Date;
    limit?: number;
  }) {
    const cityId = input.cityId ?? resolveDefaultCityId();
    const from = input.from ?? new Date(Date.now() - 24 * 60 * 60 * 1000);
    const to = input.to ?? new Date();

    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      throw AppError.badRequest('Invalid from/to date for heatmap analytics');
    }
    if (from > to) {
      throw AppError.badRequest('from must be before to');
    }
    const maxRangeMs = 31 * 24 * 60 * 60 * 1000;
    if (to.getTime() - from.getTime() > maxRangeMs) {
      throw AppError.badRequest('Analytics range cannot exceed 31 days');
    }

    const limit = Math.min(Math.max(input.limit ?? 200, 1), 500);

    // Note: snapshot.zoneId is not yet populated by the worker; zone scoping for
    // historical analytics is reserved. Live zone filtering uses geometry.
    const snapshots = await prisma.heatmapCellSnapshot.findMany({
      where: {
        cityId,
        calculatedAt: { gte: from, lte: to },
        ...(input.categoryId ? { categoryId: input.categoryId } : {}),
      },
      orderBy: { calculatedAt: 'desc' },
      take: limit,
    });

    const totals = snapshots.reduce(
      (acc, s) => {
        acc.activeDemand += s.activeDemand;
        acc.availablePilots += s.availablePilots;
        acc.samples += 1;
        acc.pressureSum += Number(s.demandPressure);
        return acc;
      },
      { activeDemand: 0, availablePilots: 0, samples: 0, pressureSum: 0 },
    );

    // Latest snapshot per cell for a truthful "current window" ranking.
    const latestByCell = new Map<string, (typeof snapshots)[number]>();
    for (const s of snapshots) {
      if (!latestByCell.has(s.h3CellId)) latestByCell.set(s.h3CellId, s);
    }
    const topCells = [...latestByCell.values()]
      .sort((a, b) => Number(b.demandPressure) - Number(a.demandPressure))
      .slice(0, 40)
      .map((s) => ({
        h3CellId: s.h3CellId,
        categoryId: s.categoryId,
        activeDemand: s.activeDemand,
        availablePilots: s.availablePilots,
        demandPressure: Number(s.demandPressure),
        intensity: s.intensity,
        calculatedAt: s.calculatedAt.toISOString(),
      }));

    const latestCells = [...latestByCell.values()];
    const latestDemand = latestCells.reduce((sum, cell) => sum + cell.activeDemand, 0);
    const latestSupply = latestCells.reduce((sum, cell) => sum + cell.availablePilots, 0);
    const latestPressure = latestCells.reduce((sum, cell) => sum + Number(cell.demandPressure), 0);
    const resolutions = [...new Set(snapshots.map((s) => s.resolution))];
    const configVersions = [
      ...new Set(
        snapshots
          .map((s) => s.configVersion)
          .filter((version): version is number => version != null),
      ),
    ];
    const demandWindows = [
      ...new Set(
        snapshots
          .map((s) => s.demandWindowSeconds)
          .filter((window): window is number => window != null),
      ),
    ];

    let redisMetrics: Record<string, number> = {};
    let cacheAvailable = true;
    try {
      redisMetrics = await heatmapCacheService.getMetrics();
    } catch {
      cacheAvailable = false;
    }

    return {
      cityId,
      from: from.toISOString(),
      to: to.toISOString(),
      totals: {
        activeDemand: totals.activeDemand,
        availablePilots: totals.availablePilots,
        samples: totals.samples,
        avgPressure: totals.samples ? totals.pressureSum / totals.samples : 0,
        uniqueCells: latestByCell.size,
      },
      latestTotals: {
        activeDemand: latestDemand,
        availablePilots: latestSupply,
        samples: latestCells.length,
        avgPressure: latestCells.length ? latestPressure / latestCells.length : 0,
      },
      configurationContext: {
        resolutions,
        configVersions,
        demandWindows,
        multipleConfigurations: resolutions.length > 1 || configVersions.length > 1,
        note: 'Snapshots keep the H3 resolution, demand window, and configuration version they were written with. They are not recalculated when configuration changes.',
      },
      topCells,
      snapshots: snapshots.map((s) => ({
        h3CellId: s.h3CellId,
        categoryId: s.categoryId,
        resolution: s.resolution,
        configVersion: s.configVersion,
        demandWindowSeconds: s.demandWindowSeconds,
        pilotFreshnessSeconds: s.pilotFreshnessSeconds,
        activeDemand: s.activeDemand,
        availablePilots: s.availablePilots,
        demandPressure: Number(s.demandPressure),
        intensity: s.intensity,
        calculatedAt: s.calculatedAt.toISOString(),
      })),
      redisMetrics,
      cacheAvailable,
    };
  }

  async health(cityId?: string) {
    const city = cityId ?? resolveDefaultCityId();
    const updatedAt = await heatmapCacheService.getCityUpdatedAt(city);
    const metrics = await heatmapCacheService.getMetrics();
    const config = await getHeatmapConfig({ cityId: city });
    const ageSeconds = updatedAt
      ? Math.floor((Date.now() - Date.parse(updatedAt)) / 1000)
      : null;

    // No aggregation yet → not "live". Stale when age exceeds client threshold.
    const hasData = updatedAt !== null;
    const stale =
      !hasData || (ageSeconds !== null && ageSeconds > HEATMAP_CLIENT_STALE_SECONDS);

    return {
      cityId: city,
      enabled: config.enabled,
      resolution: config.resolution,
      lastUpdatedAt: updatedAt,
      ageSeconds,
      stale,
      hasData,
      staleAfterSeconds: HEATMAP_CLIENT_STALE_SECONDS,
      status: !config.enabled
        ? 'disabled'
        : !hasData
          ? 'empty'
          : stale
            ? 'stale'
            : 'live',
      metrics,
    };
  }

  async recover(cityId?: string) {
    const city = cityId ?? resolveDefaultCityId();
    const demand = await heatmapDemandService.rebuildActiveDemandFromDb(city);
    const supply = await heatmapSupplyService.rebuildSupplyFromDb(city);
    await heatmapAggregationService.processDirtyCities([city]);
    return { cityId: city, demandRestored: demand, supplyRestored: supply };
  }

  subscribeRoom(cityId: string, categoryId?: string | null): string {
    if (categoryId) return HEATMAP_ROOMS.cityCategory(cityId, categoryId);
    return HEATMAP_ROOMS.city(cityId);
  }

  private buildInsights(cell: {
    activeDemand: number;
    availablePilots: number;
    demandPressure: number;
    intensity: string;
    dataFreshnessSeconds?: number;
  }): string[] {
    const insights: string[] = [];
    if (cell.activeDemand > 0 && cell.availablePilots === 0) {
      insights.push('Supply shortage — active demand with no eligible Pilots in this cell.');
    } else if (cell.activeDemand > 0 && cell.availablePilots > 0 && cell.demandPressure >= 2) {
      insights.push('High demand relative to eligible Pilot supply.');
    } else if (cell.activeDemand === 0 && cell.availablePilots > 0) {
      insights.push('Adequate supply with no current ride demand in this cell.');
    } else if (cell.activeDemand === 0 && cell.availablePilots === 0) {
      insights.push('No current demand or eligible Pilot supply in this cell.');
    } else {
      insights.push('Demand and supply are within normal operational range.');
    }
    if ((cell.dataFreshnessSeconds ?? 0) > HEATMAP_CLIENT_STALE_SECONDS) {
      insights.push('Cell metrics may be stale — refresh or wait for the next aggregation.');
    }
    if (cell.intensity === 'RED') {
      insights.push('Critical pressure band — prioritize Pilot repositioning or dispatch review.');
    }
    return insights;
  }

  private async filterCellsByZone(
    cells: HeatmapCellPayload[],
    zoneId: string,
  ): Promise<HeatmapCellPayload[]> {
    const zone = await prisma.serviceZone.findUnique({ where: { id: zoneId } });
    if (!zone?.boundaryGeoJson) return cells;
    try {
      const geo = JSON.parse(zone.boundaryGeoJson) as { coordinates?: number[][][] };
      const ring = geo.coordinates?.[0];
      if (!ring?.length) return cells;
      return cells.filter((c) => pointInRing(c.center.latitude, c.center.longitude, ring));
    } catch {
      return cells;
    }
  }

  private async boundsForZone(zoneId: string): Promise<HeatmapBounds | null> {
    const zone = await prisma.serviceZone.findUnique({ where: { id: zoneId } });
    if (!zone?.boundaryGeoJson) return null;
    try {
      const geo = JSON.parse(zone.boundaryGeoJson) as { coordinates?: number[][][] };
      const ring = geo.coordinates?.[0];
      if (!ring?.length) return null;
      const lats = ring.map((c) => c[1]!);
      const lngs = ring.map((c) => c[0]!);
      return {
        northEast: { latitude: Math.max(...lats), longitude: Math.max(...lngs) },
        southWest: { latitude: Math.min(...lats), longitude: Math.min(...lngs) },
      };
    } catch {
      return null;
    }
  }

  private async defaultBoundsForCity(cityId: string): Promise<HeatmapBounds> {
    const zone = await prisma.serviceZone.findFirst({
      where: {
        isActive: true,
        OR: [
          { cityId },
          { city: { equals: cityDisplayName(cityId), mode: 'insensitive' } },
        ],
      },
    });

    if (zone?.boundaryGeoJson) {
      try {
        const geo = JSON.parse(zone.boundaryGeoJson) as {
          coordinates?: number[][][];
        };
        const ring = geo.coordinates?.[0];
        if (ring?.length) {
          const lats = ring.map((c) => c[1]!);
          const lngs = ring.map((c) => c[0]!);
          return {
            northEast: {
              latitude: Math.max(...lats),
              longitude: Math.max(...lngs),
            },
            southWest: {
              latitude: Math.min(...lats),
              longitude: Math.min(...lngs),
            },
          };
        }
      } catch {
        // fall through
      }
    }

    const known = getFlytCity(cityId);
    if (known) return known.bounds;

    const operating = await prisma.operatingCity.findUnique({ where: { id: cityId } });
    if (operating) {
      const lat = Number(operating.latitude);
      const lng = Number(operating.longitude);
      const delta = 0.15;
      return {
        northEast: { latitude: lat + delta, longitude: lng + delta },
        southWest: { latitude: lat - delta, longitude: lng - delta },
      };
    }

    // Last resort: first known FLYT city bounds (not a silent Hyderabad claim by id).
    const fallback = Object.values(FLYT_CITIES)[0];
    if (fallback) return fallback.bounds;
    throw AppError.badRequest(`No geographic bounds configured for city ${cityId}`);
  }
}

export const heatmapService = new HeatmapService();

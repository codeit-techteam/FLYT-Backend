import { prisma } from '../../../config/database';
import { AppError } from '../../../common/errors/AppError';
import { env } from '../../../config/env';
import { cityDisplayName, FLYT_CITIES, resolveCityIdFromBounds, type FlytCityId } from '../../geo/cities';
import { getHeatmapConfig, invalidateHeatmapConfigCache } from '../heatmap.config';
import {
  HEATMAP_CLIENT_STALE_SECONDS,
  HEATMAP_COLOR_LABELS,
  HEATMAP_DEFAULT_CITY_ID,
  HEATMAP_ROOMS,
} from '../heatmap.constants';
import type {
  HeatmapBounds,
  HeatmapInitialPayload,
  HeatmapRuntimeConfig,
} from '../heatmap.types';
import { heatmapAggregationService } from './heatmap-aggregation.service';
import { heatmapCacheService } from './heatmap-cache.service';
import { heatmapCalculationService } from './heatmap-calculation.service';
import { heatmapDemandService } from './heatmap-demand.service';
import { heatmapSupplyService } from './heatmap-supply.service';
import { h3Service } from './h3.service';

export class HeatmapService {
  async getInitial(input: {
    cityId?: string;
    categoryId: string;
    bounds?: HeatmapBounds;
    resolution?: number;
  }): Promise<HeatmapInitialPayload> {
    const cityId =
      input.cityId ??
      (input.bounds ? resolveCityIdFromBounds(input.bounds) : null) ??
      env().HEATMAP_DEFAULT_CITY_ID ??
      HEATMAP_DEFAULT_CITY_ID;
    const config = await getHeatmapConfig({ cityId, categoryId: input.categoryId });
    if (!config.enabled) {
      throw AppError.badRequest('Heatmap is disabled for this city');
    }

    const bounds =
      input.bounds ??
      (await this.defaultBoundsForCity(cityId));

    const cells = await heatmapAggregationService.getCellsForViewport({
      cityId,
      categoryId: input.categoryId,
      bounds,
      resolution: input.resolution ?? config.resolution,
      includeGeometry: true,
    });

    const updatedAt =
      (await heatmapCacheService.getCityUpdatedAt(cityId)) ?? new Date().toISOString();

    return {
      type: 'heatmap:initial',
      cityId,
      categoryId: input.categoryId,
      resolution: input.resolution ?? config.resolution,
      updatedAt,
      staleAfterSeconds: HEATMAP_CLIENT_STALE_SECONDS,
      isDemo: false,
      cells,
      legend: heatmapCalculationService.legend(config).map((l) => ({
        ...l,
        label: HEATMAP_COLOR_LABELS[l.color] ?? l.label,
      })),
    };
  }

  async getCell(h3CellId: string, categoryId: string, cityId?: string) {
    h3Service.assertValidCell(h3CellId);
    const city = cityId ?? HEATMAP_DEFAULT_CITY_ID;
    const config = await getHeatmapConfig({ cityId: city, categoryId });
    const cell = await heatmapAggregationService.recalculateCell({
      cityId: city,
      categoryId,
      h3CellId,
      resolution: config.resolution,
    });
    if (!cell) throw AppError.notFound('Heatmap cell not found');
    return cell;
  }

  async listZones(cityId?: string) {
    const city = cityId ?? HEATMAP_DEFAULT_CITY_ID;
    const zones = await prisma.serviceZone.findMany({
      where: {
        isActive: true,
        city: { equals: cityDisplayName(city), mode: 'insensitive' },
      },
      orderBy: { name: 'asc' },
    });
    return zones.map((z) => ({
      id: z.id,
      code: z.code,
      name: z.name,
      city: z.city,
      isActive: z.isActive,
      boundaryGeoJson: z.boundaryGeoJson ? JSON.parse(z.boundaryGeoJson) : null,
    }));
  }

  async getConfiguration(cityId?: string) {
    const city = cityId ?? HEATMAP_DEFAULT_CITY_ID;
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

  async upsertConfiguration(
    adminId: string,
    input: Partial<HeatmapRuntimeConfig> & { cityId: string; id?: string },
  ) {
    const existing = input.id
      ? await prisma.heatmapConfiguration.findUnique({ where: { id: input.id } })
      : await prisma.heatmapConfiguration.findFirst({
          where: {
            cityId: input.cityId,
            zoneId: input.zoneId ?? null,
            categoryId: input.categoryId ?? null,
          },
        });

    const data = {
      cityId: input.cityId,
      zoneId: input.zoneId ?? null,
      categoryId: input.categoryId ?? null,
      resolution: input.resolution ?? existing?.resolution ?? 8,
      demandWindowSeconds:
        input.demandWindowSeconds ?? existing?.demandWindowSeconds ?? 300,
      pilotFreshnessSeconds:
        input.pilotFreshnessSeconds ?? existing?.pilotFreshnessSeconds ?? 60,
      greenThreshold: input.greenThreshold ?? Number(existing?.greenThreshold ?? 0.5),
      yellowThreshold: input.yellowThreshold ?? Number(existing?.yellowThreshold ?? 1.5),
      orangeThreshold: input.orangeThreshold ?? Number(existing?.orangeThreshold ?? 3),
      redThreshold: input.redThreshold ?? Number(existing?.redThreshold ?? 5),
      zeroSupplyIntensity:
        input.zeroSupplyIntensity ?? existing?.zeroSupplyIntensity ?? 'RED',
      emaAlpha: input.emaAlpha ?? Number(existing?.emaAlpha ?? 0.35),
      hysteresisMargin:
        input.hysteresisMargin ?? Number(existing?.hysteresisMargin ?? 0.25),
      broadcastIntervalMs:
        input.broadcastIntervalMs ?? existing?.broadcastIntervalMs ?? 5000,
      snapshotIntervalSeconds:
        input.snapshotIntervalSeconds ?? existing?.snapshotIntervalSeconds ?? 60,
      enabled: input.enabled ?? existing?.enabled ?? true,
      updatedByAdminId: adminId,
    };

    h3Service.assertResolution(data.resolution);

    const saved = existing
      ? await prisma.heatmapConfiguration.update({ where: { id: existing.id }, data })
      : await prisma.heatmapConfiguration.create({ data });

    await prisma.heatmapConfigAudit.create({
      data: {
        configId: saved.id,
        adminId,
        beforeJson: existing ?? {},
        afterJson: saved,
      },
    });

    invalidateHeatmapConfigCache();
    return saved;
  }

  async analytics(input: {
    cityId?: string;
    categoryId?: string;
    from?: Date;
    to?: Date;
    limit?: number;
  }) {
    const cityId = input.cityId ?? HEATMAP_DEFAULT_CITY_ID;
    const from = input.from ?? new Date(Date.now() - 24 * 60 * 60 * 1000);
    const to = input.to ?? new Date();

    const snapshots = await prisma.heatmapCellSnapshot.findMany({
      where: {
        cityId,
        calculatedAt: { gte: from, lte: to },
        ...(input.categoryId ? { categoryId: input.categoryId } : {}),
      },
      orderBy: { calculatedAt: 'desc' },
      take: input.limit ?? 200,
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

    return {
      cityId,
      from: from.toISOString(),
      to: to.toISOString(),
      totals: {
        ...totals,
        avgPressure: totals.samples ? totals.pressureSum / totals.samples : 0,
      },
      snapshots: snapshots.map((s) => ({
        h3CellId: s.h3CellId,
        categoryId: s.categoryId,
        activeDemand: s.activeDemand,
        availablePilots: s.availablePilots,
        demandPressure: Number(s.demandPressure),
        intensity: s.intensity,
        calculatedAt: s.calculatedAt.toISOString(),
      })),
      redisMetrics: await heatmapCacheService.getMetrics(),
    };
  }

  async health(cityId?: string) {
    const city = cityId ?? HEATMAP_DEFAULT_CITY_ID;
    const updatedAt = await heatmapCacheService.getCityUpdatedAt(city);
    const metrics = await heatmapCacheService.getMetrics();
    const config = await getHeatmapConfig({ cityId: city });
    const ageSeconds = updatedAt
      ? Math.floor((Date.now() - Date.parse(updatedAt)) / 1000)
      : null;

    return {
      cityId: city,
      enabled: config.enabled,
      resolution: config.resolution,
      lastUpdatedAt: updatedAt,
      ageSeconds,
      stale: ageSeconds !== null && ageSeconds > HEATMAP_CLIENT_STALE_SECONDS,
      metrics,
    };
  }

  async recover(cityId?: string) {
    const city = cityId ?? HEATMAP_DEFAULT_CITY_ID;
    const demand = await heatmapDemandService.rebuildActiveDemandFromDb(city);
    const supply = await heatmapSupplyService.rebuildSupplyFromDb(city);
    await heatmapAggregationService.processDirtyCities([city]);
    return { cityId: city, demandRestored: demand, supplyRestored: supply };
  }

  subscribeRoom(cityId: string, categoryId?: string | null): string {
    if (categoryId) return HEATMAP_ROOMS.cityCategory(cityId, categoryId);
    return HEATMAP_ROOMS.city(cityId);
  }

  private async defaultBoundsForCity(cityId: string): Promise<HeatmapBounds> {
    const zone = await prisma.serviceZone.findFirst({
      where: {
        isActive: true,
        city: { equals: cityDisplayName(cityId), mode: 'insensitive' },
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

    const known = FLYT_CITIES[cityId as FlytCityId];
    if (known) return known.bounds;

    return FLYT_CITIES.hyderabad.bounds;
  }
}

export const heatmapService = new HeatmapService();

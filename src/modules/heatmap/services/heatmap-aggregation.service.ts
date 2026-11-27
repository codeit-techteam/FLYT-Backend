import { prisma } from '../../../config/database';
import { logger } from '../../../config/logger';
import { getHeatmapConfig, widestHeatmapWindow } from '../heatmap.config';
import { HEATMAP_DEFAULT_CITY_ID } from '../heatmap.constants';
import type { HeatmapCellPayload, HeatmapBounds } from '../heatmap.types';
import { h3Service } from './h3.service';
import { heatmapCacheService } from './heatmap-cache.service';
import { heatmapCalculationService } from './heatmap-calculation.service';
import { heatmapBroadcastService } from './heatmap-broadcast.service';

export class HeatmapAggregationService {
  async recalculateCell(input: {
    cityId: string;
    categoryId: string;
    h3CellId: string;
    resolution: number;
  }): Promise<HeatmapCellPayload | null> {
    const config = await getHeatmapConfig({
      cityId: input.cityId,
      categoryId: input.categoryId,
    });
    if (!config.enabled) return null;

    const [activeDemand, availablePilots, previous] = await Promise.all([
      heatmapCacheService.demandCount(input.resolution, input.categoryId, input.h3CellId),
      heatmapCacheService.supplyCount(input.resolution, input.categoryId, input.h3CellId),
      heatmapCacheService.getSmoothed(input.resolution, input.categoryId, input.h3CellId),
    ]);

    const result = heatmapCalculationService.calculate({
      activeDemand,
      availablePilots,
      previousSmoothedPressure: previous?.pressure,
      previousIntensity: previous?.intensity,
      config,
    });

    const calculatedAt = result.calculatedAt.toISOString();
    const ttl = Math.max(config.demandWindowSeconds, config.pilotFreshnessSeconds) * 2;

    await heatmapCacheService.setSmoothed(
      input.resolution,
      input.categoryId,
      input.h3CellId,
      result.smoothedPressure,
      result.intensity,
      ttl,
    );

    await heatmapCacheService.setCell(
      {
        h3CellId: input.h3CellId,
        activeDemand: result.activeDemand,
        availablePilots: result.availablePilots,
        demandPressure: result.demandPressure,
        smoothedPressure: result.smoothedPressure,
        intensity: result.intensity,
        calculatedAt,
        categoryId: input.categoryId,
        resolution: input.resolution,
        cityId: input.cityId,
      },
      ttl,
    );

    // Notify surge worker that this cell's demand/supply changed (does not apply fares).
    void import('../../pricing/services/surge-cache.service')
      .then(({ surgeCacheService }) =>
        surgeCacheService.markCityDirty(
          input.cityId,
          `${input.resolution}:${input.categoryId}:${input.h3CellId}`,
        ),
      )
      .catch(() => undefined);

    await heatmapCacheService.incrMetric('cell_updates');

    const payload: HeatmapCellPayload = {
      h3CellId: input.h3CellId,
      activeDemand: result.activeDemand,
      availablePilots: result.availablePilots,
      demandPressure: result.demandPressure,
      smoothedPressure: result.smoothedPressure,
      intensity: result.intensity,
      color: result.color,
      unmetDemand: result.unmetDemand,
      calculatedAt,
      dataFreshnessSeconds: 0,
      center: h3Service.cellToCenter(input.h3CellId),
      vertices: h3Service.cellToPolygon(input.h3CellId),
      categoryId: input.categoryId,
      resolution: input.resolution,
    };

    heatmapBroadcastService.queueCellUpdate({
      cityId: input.cityId,
      categoryId: input.categoryId,
      resolution: input.resolution,
      cell: payload,
    });

    return payload;
  }

  async processDirtyCities(cityIds: string[] = [HEATMAP_DEFAULT_CITY_ID]): Promise<number> {
    let updated = 0;
    for (const cityId of cityIds) {
      const dirty = await heatmapCacheService.consumeDirtyCells(cityId);
      for (const item of dirty) {
        const config = await getHeatmapConfig({ cityId, categoryId: item.categoryId });
        if (!config.enabled) continue;
        await this.recalculateCell({
          cityId,
          categoryId: item.categoryId,
          h3CellId: item.h3CellId,
          resolution: config.resolution,
        });
        updated += 1;
      }
    }
    return updated;
  }

  async persistSnapshots(cityId: string): Promise<number> {
    const widest = await widestHeatmapWindow(cityId);
    const dirty = await heatmapCacheService.consumeDirtyCells(cityId);
    // Also snapshot recently calculated cells via pilot/demand tables.
    const cells = new Map<string, { categoryId: string; h3CellId: string }>();
    for (const d of dirty) cells.set(`${d.categoryId}:${d.h3CellId}`, d);

    const recentPilots = await prisma.heatmapPilotCell.findMany({
      where: {
        cityId,
        isEligibleSupply: true,
        updatedAt: { gte: new Date(Date.now() - 5 * 60_000) },
      },
      select: { categoryId: true, h3CellId: true },
      take: 500,
    });
    for (const p of recentPilots) {
      cells.set(`${p.categoryId}:${p.h3CellId}`, p);
    }

    const recentDemand = await prisma.heatmapDemandEvent.findMany({
      where: {
        cityId,
        isActiveDemand: true,
        occurredAt: { gte: new Date(Date.now() - widest.demandWindowSeconds * 1000) },
      },
      select: { categoryId: true, h3CellId: true },
      take: 500,
    });
    for (const d of recentDemand) {
      cells.set(`${d.categoryId}:${d.h3CellId}`, d);
    }

    let count = 0;
    const now = new Date();
    for (const item of cells.values()) {
      const config = await getHeatmapConfig({ cityId, categoryId: item.categoryId });
      if (!config.enabled) continue;
      const cell = await this.recalculateCell({
        cityId,
        categoryId: item.categoryId,
        h3CellId: item.h3CellId,
        resolution: config.resolution,
      });
      if (!cell) continue;

      await prisma.heatmapCellSnapshot.create({
        data: {
          cityId,
          h3CellId: cell.h3CellId,
          resolution: cell.resolution,
          categoryId: cell.categoryId,
          activeDemand: cell.activeDemand,
          availablePilots: cell.availablePilots,
          demandPressure: cell.demandPressure,
          intensity: cell.intensity,
          smoothedPressure: cell.smoothedPressure,
          configVersion: config.configVersion,
          demandWindowSeconds: config.demandWindowSeconds,
          pilotFreshnessSeconds: config.pilotFreshnessSeconds,
          calculatedAt: now,
        },
      });
      count += 1;
    }

    logger.info({ cityId, count }, 'Heatmap snapshots persisted');
    return count;
  }

  async getCellsForViewport(input: {
    cityId: string;
    categoryId: string;
    bounds: HeatmapBounds;
    zoneId?: string | null;
    resolution?: number;
    includeGeometry?: boolean;
  }): Promise<HeatmapCellPayload[]> {
    const config = await getHeatmapConfig({
      cityId: input.cityId,
      categoryId: input.categoryId,
      zoneId: input.zoneId,
    });
    const resolution = input.resolution ?? config.resolution;
    const cellIds = h3Service.cellsInBounds(input.bounds, resolution);
    const includeGeometry = input.includeGeometry !== false;
    const updatedAt = (await heatmapCacheService.getCityUpdatedAt(input.cityId)) ?? new Date().toISOString();
    const freshnessBase = Date.parse(updatedAt);

    const out: HeatmapCellPayload[] = [];
    for (const h3CellId of cellIds) {
      let cached = await heatmapCacheService.getCell(resolution, input.categoryId, h3CellId);
      if (!cached) {
        // Lazy calc for empty cells that still sit in viewport — skip GREY noise unless demanded.
        const demand = await heatmapCacheService.demandCount(
          resolution,
          input.categoryId,
          h3CellId,
        );
        const supply = await heatmapCacheService.supplyCount(
          resolution,
          input.categoryId,
          h3CellId,
        );
        if (demand === 0 && supply === 0) continue;
        const computed = await this.recalculateCell({
          cityId: input.cityId,
          categoryId: input.categoryId,
          h3CellId,
          resolution,
        });
        if (computed) out.push(computed);
        continue;
      }

      out.push({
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
          Math.floor((Date.now() - (Date.parse(cached.calculatedAt) || freshnessBase)) / 1000),
        ),
        center: h3Service.cellToCenter(h3CellId),
        vertices: includeGeometry ? h3Service.cellToPolygon(h3CellId) : [],
        categoryId: input.categoryId,
        resolution,
      });
    }

    return out;
  }
}

export const heatmapAggregationService = new HeatmapAggregationService();

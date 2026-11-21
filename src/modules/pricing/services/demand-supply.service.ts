import { env } from '../../../config/env';
import { heatmapCacheService } from '../../heatmap/services/heatmap-cache.service';
import { h3Service } from '../../heatmap/services/h3.service';
import { getHeatmapConfig } from '../../heatmap/heatmap.config';
import { HEATMAP_DEFAULT_CITY_ID } from '../../heatmap/heatmap.constants';
import type { DemandSupplyInput } from '../surge.types';

/**
 * Reads demand/supply from the existing HeatMap Redis aggregation.
 * Does NOT re-implement aggregation — pricing consumes HeatMap cell metrics.
 */
export class DemandSupplyService {
  async forPickup(input: {
    lat: number;
    lng: number;
    categoryId: string;
    cityId?: string;
    zoneId?: string | null;
    neighbourRingK?: number;
  }): Promise<DemandSupplyInput> {
    const cityId = input.cityId ?? env().HEATMAP_DEFAULT_CITY_ID ?? HEATMAP_DEFAULT_CITY_ID;
    const config = await getHeatmapConfig({ cityId, categoryId: input.categoryId });
    const resolution = config.resolution;
    const h3CellId = h3Service.latLngToCell(input.lat, input.lng, resolution);
    const ringK = Math.max(0, input.neighbourRingK ?? 1);
    const cells = h3Service.neighbours(h3CellId, ringK);

    let activeDemand = 0;
    let availableSupply = 0;
    let newestAt: Date | null = null;
    let cellsWithData = 0;

    const center = await heatmapCacheService.getCell(resolution, input.categoryId, h3CellId);

    for (const cellId of cells) {
      const cached = await heatmapCacheService.getCell(resolution, input.categoryId, cellId);
      if (!cached) {
        // Fall back to live set counts when metrics cache is cold.
        const [d, s] = await Promise.all([
          heatmapCacheService.demandCount(resolution, input.categoryId, cellId),
          heatmapCacheService.supplyCount(resolution, input.categoryId, cellId),
        ]);
        activeDemand += d;
        availableSupply += s;
        if (d > 0 || s > 0) cellsWithData += 1;
        continue;
      }
      activeDemand += cached.activeDemand;
      availableSupply += cached.availablePilots;
      cellsWithData += 1;
      const at = new Date(cached.calculatedAt);
      if (!newestAt || at > newestAt) newestAt = at;
    }

    // Prefer center cell demand/supply for "active" levels; use ring for smoothed.
    const centerDemand = center?.activeDemand ?? (await heatmapCacheService.demandCount(
      resolution,
      input.categoryId,
      h3CellId,
    ));
    const centerSupply = center?.availablePilots ?? (await heatmapCacheService.supplyCount(
      resolution,
      input.categoryId,
      h3CellId,
    ));

    const calculatedAt = newestAt ?? (center ? new Date(center.calculatedAt) : new Date());
    const dataAgeSeconds = Math.max(
      0,
      Math.floor((Date.now() - calculatedAt.getTime()) / 1000),
    );

    const degraded = cellsWithData === 0;
    return {
      h3CellId,
      cityId,
      categoryId: input.categoryId,
      zoneId: input.zoneId ?? null,
      activeDemand: centerDemand,
      availableSupply: centerSupply,
      smoothedActiveDemand: activeDemand,
      smoothedAvailableSupply: availableSupply,
      dataAgeSeconds,
      calculatedAt,
      degraded,
      degradeReason: degraded ? 'No fresh demand/supply metrics for pickup cell neighbourhood' : undefined,
    };
  }
}

export const demandSupplyService = new DemandSupplyService();

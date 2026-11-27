import { getRedis } from '../../../config/redis';
import { HEATMAP_KEYS } from '../heatmap.constants';
import type { HeatmapIntensityBand } from '../heatmap.types';

export interface CachedCellState {
  activeDemand: number;
  availablePilots: number;
  demandPressure: number;
  smoothedPressure: number;
  intensity: HeatmapIntensityBand;
  calculatedAt: string;
  categoryId: string;
  resolution: number;
  cityId: string;
}

export class HeatmapCacheService {
  private redis() {
    return getRedis();
  }

  async getCell(
    resolution: number,
    categoryId: string,
    h3CellId: string,
  ): Promise<CachedCellState | null> {
    const raw = await this.redis().get(HEATMAP_KEYS.cell(resolution, categoryId, h3CellId));
    if (!raw) return null;
    return JSON.parse(raw) as CachedCellState;
  }

  async setCell(state: CachedCellState & { h3CellId: string }, ttlSeconds: number): Promise<void> {
    const key = HEATMAP_KEYS.cell(state.resolution, state.categoryId, state.h3CellId);
    await this.redis().setex(key, Math.max(30, ttlSeconds), JSON.stringify(state));
    await this.redis().set(
      HEATMAP_KEYS.cityUpdatedAt(state.cityId),
      state.calculatedAt,
    );
  }

  async getSmoothed(
    resolution: number,
    categoryId: string,
    h3CellId: string,
  ): Promise<{ pressure: number; intensity: HeatmapIntensityBand } | null> {
    const raw = await this.redis().get(HEATMAP_KEYS.smoothed(resolution, categoryId, h3CellId));
    if (!raw) return null;
    return JSON.parse(raw) as { pressure: number; intensity: HeatmapIntensityBand };
  }

  async setSmoothed(
    resolution: number,
    categoryId: string,
    h3CellId: string,
    pressure: number,
    intensity: HeatmapIntensityBand,
    ttlSeconds: number,
  ): Promise<void> {
    await this.redis().setex(
      HEATMAP_KEYS.smoothed(resolution, categoryId, h3CellId),
      Math.max(30, ttlSeconds),
      JSON.stringify({ pressure, intensity }),
    );
  }

  /** Idempotent add ride to active demand set. Returns true if newly added. */
  async addDemandRide(
    resolution: number,
    categoryId: string,
    h3CellId: string,
    rideId: string,
    ttlSeconds: number,
  ): Promise<boolean> {
    const key = HEATMAP_KEYS.demandSet(resolution, categoryId, h3CellId);
    const added = await this.redis().sadd(key, rideId);
    await this.redis().expire(key, Math.max(30, ttlSeconds));
    await this.redis().setex(
      HEATMAP_KEYS.rideCell(rideId),
      Math.max(30, ttlSeconds),
      JSON.stringify({ resolution, categoryId, h3CellId }),
    );
    return added === 1;
  }

  async removeDemandRide(rideId: string): Promise<{
    resolution: number;
    categoryId: string;
    h3CellId: string;
  } | null> {
    const raw = await this.redis().get(HEATMAP_KEYS.rideCell(rideId));
    if (!raw) return null;
    const loc = JSON.parse(raw) as {
      resolution: number;
      categoryId: string;
      h3CellId: string;
    };
    await this.redis().srem(
      HEATMAP_KEYS.demandSet(loc.resolution, loc.categoryId, loc.h3CellId),
      rideId,
    );
    await this.redis().del(HEATMAP_KEYS.rideCell(rideId));
    return loc;
  }

  async demandCount(
    resolution: number,
    categoryId: string,
    h3CellId: string,
  ): Promise<number> {
    return this.redis().scard(HEATMAP_KEYS.demandSet(resolution, categoryId, h3CellId));
  }

  /**
   * Place a Pilot into one or more service-category supply sets for an H3 cell.
   * Clears any previous cell/category membership first (supports CAB umbrella).
   */
  async addSupplyPilot(
    resolution: number,
    categoryId: string | string[],
    h3CellId: string,
    pilotId: string,
    ttlSeconds: number,
  ): Promise<void> {
    const categoryIds = Array.isArray(categoryId) ? categoryId : [categoryId];
    const uniqueCategories = [...new Set(categoryIds.filter(Boolean))];
    if (!uniqueCategories.length) return;

    const prevRaw = await this.redis().get(HEATMAP_KEYS.pilotCell(pilotId));
    if (prevRaw) {
      const prev = JSON.parse(prevRaw) as {
        resolution: number;
        categoryId?: string;
        categoryIds?: string[];
        h3CellId: string;
      };
      const prevCategories =
        prev.categoryIds?.length ? prev.categoryIds : prev.categoryId ? [prev.categoryId] : [];
      for (const prevCat of prevCategories) {
        const sameCell =
          prev.h3CellId === h3CellId &&
          prev.resolution === resolution &&
          uniqueCategories.includes(prevCat);
        if (!sameCell) {
          await this.redis().srem(
            HEATMAP_KEYS.supplySet(prev.resolution, prevCat, prev.h3CellId),
            pilotId,
          );
        }
      }
    }

    const ttl = Math.max(30, ttlSeconds);
    for (const cat of uniqueCategories) {
      const key = HEATMAP_KEYS.supplySet(resolution, cat, h3CellId);
      await this.redis().sadd(key, pilotId);
      await this.redis().expire(key, ttl);
    }
    await this.redis().setex(
      HEATMAP_KEYS.pilotCell(pilotId),
      ttl,
      JSON.stringify({
        resolution,
        categoryId: uniqueCategories[0],
        categoryIds: uniqueCategories,
        h3CellId,
      }),
    );
  }

  async removeSupplyPilot(pilotId: string): Promise<{
    resolution: number;
    categoryId: string;
    categoryIds: string[];
    h3CellId: string;
  } | null> {
    const raw = await this.redis().get(HEATMAP_KEYS.pilotCell(pilotId));
    if (!raw) return null;
    const loc = JSON.parse(raw) as {
      resolution: number;
      categoryId?: string;
      categoryIds?: string[];
      h3CellId: string;
    };
    const categoryIds =
      loc.categoryIds?.length ? loc.categoryIds : loc.categoryId ? [loc.categoryId] : [];
    for (const cat of categoryIds) {
      await this.redis().srem(
        HEATMAP_KEYS.supplySet(loc.resolution, cat, loc.h3CellId),
        pilotId,
      );
    }
    await this.redis().del(HEATMAP_KEYS.pilotCell(pilotId));
    return {
      resolution: loc.resolution,
      categoryId: categoryIds[0] ?? loc.categoryId ?? '',
      categoryIds,
      h3CellId: loc.h3CellId,
    };
  }

  async supplyCount(
    resolution: number,
    categoryId: string,
    h3CellId: string,
  ): Promise<number> {
    return this.redis().scard(HEATMAP_KEYS.supplySet(resolution, categoryId, h3CellId));
  }

  async markCityDirty(cityId: string, h3CellId: string, categoryId: string): Promise<void> {
    await this.redis().sadd(HEATMAP_KEYS.cityDirty(cityId), `${categoryId}:${h3CellId}`);
  }

  async consumeDirtyCells(cityId: string): Promise<Array<{ categoryId: string; h3CellId: string }>> {
    const key = HEATMAP_KEYS.cityDirty(cityId);
    const members = await this.redis().smembers(key);
    if (members.length) await this.redis().del(key);
    return members.map((m) => {
      const [categoryId, h3CellId] = m.split(':');
      return { categoryId: categoryId!, h3CellId: h3CellId! };
    });
  }

  async getCityUpdatedAt(cityId: string): Promise<string | null> {
    return this.redis().get(HEATMAP_KEYS.cityUpdatedAt(cityId));
  }

  async incrMetric(field: string, by = 1): Promise<void> {
    await this.redis().hincrby(HEATMAP_KEYS.metrics(), field, by);
  }

  async getMetrics(): Promise<Record<string, number>> {
    const raw = await this.redis().hgetall(HEATMAP_KEYS.metrics());
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw)) out[k] = Number(v) || 0;
    return out;
  }
}

export const heatmapCacheService = new HeatmapCacheService();

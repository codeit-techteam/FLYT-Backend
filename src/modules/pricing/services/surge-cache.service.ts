import { getRedis } from '../../../config/redis';
import { SURGE_KEYS } from '../surge.constants';
import type { CachedSurgeCellState } from '../surge.types';

export class SurgeCacheService {
  private redis() {
    return getRedis();
  }

  async getCell(
    resolution: number,
    categoryId: string,
    h3CellId: string,
  ): Promise<CachedSurgeCellState | null> {
    const raw = await this.redis().get(SURGE_KEYS.cell(resolution, categoryId, h3CellId));
    if (!raw) return null;
    return JSON.parse(raw) as CachedSurgeCellState;
  }

  async setCell(state: CachedSurgeCellState, ttlSeconds = 120): Promise<void> {
    await this.redis().setex(
      SURGE_KEYS.cell(state.resolution, state.categoryId, state.h3CellId),
      Math.max(30, ttlSeconds),
      JSON.stringify(state),
    );
  }

  async isEmergencyDisabled(): Promise<boolean> {
    const v = await this.redis().get(SURGE_KEYS.emergencyDisable());
    return v === '1';
  }

  async setEmergencyDisabled(disabled: boolean): Promise<void> {
    if (disabled) {
      await this.redis().set(SURGE_KEYS.emergencyDisable(), '1');
    } else {
      await this.redis().del(SURGE_KEYS.emergencyDisable());
    }
  }

  async bumpPolicyVersion(cityId: string): Promise<number> {
    return this.redis().incr(SURGE_KEYS.policyVersion(cityId));
  }

  async markCityDirty(cityId: string, cellKey: string): Promise<void> {
    await this.redis().sadd(SURGE_KEYS.cityDirty(cityId), cellKey);
  }

  async popDirtyCells(cityId: string, limit = 200): Promise<string[]> {
    const key = SURGE_KEYS.cityDirty(cityId);
    const members = await this.redis().smembers(key);
    const batch = members.slice(0, limit);
    if (batch.length) {
      await this.redis().srem(key, ...batch);
    }
    return batch;
  }
}

export const surgeCacheService = new SurgeCacheService();

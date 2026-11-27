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

  async isEmergencyDisabled(scope?: { cityId?: string | null; zoneId?: string | null }): Promise<boolean> {
    const redis = this.redis();
    if ((await redis.get(SURGE_KEYS.emergencyDisable())) === '1') return true;
    if (scope?.zoneId && (await redis.get(SURGE_KEYS.emergencyDisableZone(scope.zoneId))) === '1') {
      return true;
    }
    if (scope?.cityId && (await redis.get(SURGE_KEYS.emergencyDisableCity(scope.cityId))) === '1') {
      return true;
    }
    return false;
  }

  async setEmergencyDisabled(
    disabled: boolean,
    scope?: { cityId?: string | null; zoneId?: string | null },
  ): Promise<void> {
    const redis = this.redis();
    if (scope?.zoneId) {
      const key = SURGE_KEYS.emergencyDisableZone(scope.zoneId);
      if (disabled) await redis.set(key, '1');
      else await redis.del(key);
      return;
    }
    if (scope?.cityId) {
      const key = SURGE_KEYS.emergencyDisableCity(scope.cityId);
      if (disabled) await redis.set(key, '1');
      else await redis.del(key);
      return;
    }
    if (disabled) {
      await redis.set(SURGE_KEYS.emergencyDisable(), '1');
    } else {
      await redis.del(SURGE_KEYS.emergencyDisable());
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

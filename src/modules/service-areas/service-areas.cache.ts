import { getRedis } from '../../config/redis';
import { logger } from '../../config/logger';

const CITY_CACHE_KEY = 'service_areas:cities:v1';
const ZONE_CACHE_PREFIX = 'service_areas:zones:';
const TTL_SECONDS = 60;

export async function getCachedJson<T>(key: string): Promise<T | null> {
  try {
    const raw = await getRedis().get(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch (err) {
    logger.warn({ err, key }, 'service-areas cache read failed');
    return null;
  }
}

export async function setCachedJson(key: string, value: unknown, ttl = TTL_SECONDS): Promise<void> {
  try {
    await getRedis().set(key, JSON.stringify(value), 'EX', ttl);
  } catch (err) {
    logger.warn({ err, key }, 'service-areas cache write failed');
  }
}

export async function invalidateServiceAreaCaches(cityId?: string): Promise<void> {
  try {
    const redis = getRedis();
    const keys = [CITY_CACHE_KEY];
    if (cityId) keys.push(`${ZONE_CACHE_PREFIX}${cityId}`);
    else {
      const found = await redis.keys(`${ZONE_CACHE_PREFIX}*`);
      keys.push(...found);
    }
    if (keys.length) await redis.del(...keys);
  } catch (err) {
    logger.warn({ err }, 'service-areas cache invalidation failed');
  }
}

export const serviceAreaCacheKeys = {
  cities: CITY_CACHE_KEY,
  zonesForCity: (cityId: string) => `${ZONE_CACHE_PREFIX}${cityId}`,
};

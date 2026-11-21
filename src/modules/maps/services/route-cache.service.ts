import { createHash } from 'crypto';
import { getRedis } from '../../../config/redis';
import { logger } from '../../../config/logger';
import type { GeocodeResult, LatLng, PlaceDetails, RouteResult } from '../../../infrastructure/maps';

const ROUTE_TTL_SECONDS = 120;
const GEOCODE_TTL_SECONDS = 86_400;
const PLACE_TTL_SECONDS = 86_400;
const PREFIX = 'maps:cache';

function roundCoord(n: number): string {
  return n.toFixed(5);
}

function hashKey(parts: string[]): string {
  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
}

export class RouteCacheService {
  private memory = new Map<string, { expiresAt: number; value: unknown }>();

  async getRoute(origin: LatLng, destination: LatLng): Promise<RouteResult | null> {
    const key = `${PREFIX}:route:${hashKey([
      roundCoord(origin.lat),
      roundCoord(origin.lng),
      roundCoord(destination.lat),
      roundCoord(destination.lng),
    ])}`;
    return this.get<RouteResult>(key);
  }

  async setRoute(origin: LatLng, destination: LatLng, value: RouteResult): Promise<void> {
    const key = `${PREFIX}:route:${hashKey([
      roundCoord(origin.lat),
      roundCoord(origin.lng),
      roundCoord(destination.lat),
      roundCoord(destination.lng),
    ])}`;
    await this.set(key, value, ROUTE_TTL_SECONDS);
  }

  async getGeocode(address: string): Promise<LatLng | null> {
    const key = `${PREFIX}:geocode:${hashKey([address.trim().toLowerCase()])}`;
    return this.get<LatLng>(key);
  }

  async setGeocode(address: string, value: LatLng): Promise<void> {
    const key = `${PREFIX}:geocode:${hashKey([address.trim().toLowerCase()])}`;
    await this.set(key, value, GEOCODE_TTL_SECONDS);
  }

  async getReverseGeocode(point: LatLng): Promise<GeocodeResult | null> {
    const key = `${PREFIX}:rev:${hashKey([roundCoord(point.lat), roundCoord(point.lng)])}`;
    return this.get<GeocodeResult>(key);
  }

  async setReverseGeocode(point: LatLng, value: GeocodeResult): Promise<void> {
    const key = `${PREFIX}:rev:${hashKey([roundCoord(point.lat), roundCoord(point.lng)])}`;
    await this.set(key, value, GEOCODE_TTL_SECONDS);
  }

  async getPlaceDetails(placeId: string): Promise<PlaceDetails | null> {
    const key = `${PREFIX}:place:${hashKey([placeId])}`;
    return this.get<PlaceDetails>(key);
  }

  async setPlaceDetails(placeId: string, value: PlaceDetails): Promise<void> {
    const key = `${PREFIX}:place:${hashKey([placeId])}`;
    await this.set(key, value, PLACE_TTL_SECONDS);
  }

  private async get<T>(key: string): Promise<T | null> {
    const mem = this.memory.get(key);
    if (mem && mem.expiresAt > Date.now()) {
      return mem.value as T;
    }
    try {
      const raw = await getRedis().get(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as T;
      this.memory.set(key, { expiresAt: Date.now() + 30_000, value: parsed });
      return parsed;
    } catch (error) {
      logger.debug({ err: error, key }, 'Maps cache get failed');
      return null;
    }
  }

  private async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    this.memory.set(key, { expiresAt: Date.now() + Math.min(ttlSeconds, 60) * 1000, value });
    try {
      await getRedis().set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (error) {
      logger.debug({ err: error, key }, 'Maps cache set failed');
    }
  }
}

export const routeCacheService = new RouteCacheService();

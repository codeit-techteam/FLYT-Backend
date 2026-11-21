import { prisma } from '../../config/database';
import { env } from '../../config/env';
import {
  HEATMAP_DEFAULT_CITY_ID,
  HEATMAP_DEFAULT_RESOLUTION,
  HEATMAP_MAX_ZERO_SUPPLY_PRESSURE,
} from './heatmap.constants';
import type { HeatmapRuntimeConfig } from './heatmap.types';

const DEFAULTS: HeatmapRuntimeConfig = {
  cityId: HEATMAP_DEFAULT_CITY_ID,
  zoneId: null,
  categoryId: null,
  resolution: HEATMAP_DEFAULT_RESOLUTION,
  demandWindowSeconds: 300,
  pilotFreshnessSeconds: 60,
  greenThreshold: 0.5,
  yellowThreshold: 1.5,
  orangeThreshold: 3.0,
  redThreshold: 5.0,
  zeroSupplyIntensity: 'RED',
  emaAlpha: 0.35,
  hysteresisMargin: 0.25,
  broadcastIntervalMs: 5000,
  snapshotIntervalSeconds: 60,
  enabled: true,
  maxZeroSupplyPressure: HEATMAP_MAX_ZERO_SUPPLY_PRESSURE,
};

let cache: { value: HeatmapRuntimeConfig; at: number; key: string } | null = null;

function cacheKey(cityId: string, categoryId?: string | null, zoneId?: string | null): string {
  return `${cityId}:${zoneId ?? ''}:${categoryId ?? ''}`;
}

export async function getHeatmapConfig(input?: {
  cityId?: string;
  categoryId?: string | null;
  zoneId?: string | null;
}): Promise<HeatmapRuntimeConfig> {
  const cityId = input?.cityId ?? env().HEATMAP_DEFAULT_CITY_ID ?? HEATMAP_DEFAULT_CITY_ID;
  const categoryId = input?.categoryId ?? null;
  const zoneId = input?.zoneId ?? null;
  const key = cacheKey(cityId, categoryId, zoneId);
  const now = Date.now();
  if (cache && cache.key === key && now - cache.at < 30_000) {
    return cache.value;
  }

  // Prefer most specific config: category+zone → category → zone → city default
  const rows = await prisma.heatmapConfiguration.findMany({
    where: { cityId, enabled: true },
    orderBy: { updatedAt: 'desc' },
  });

  const match =
    rows.find((r) => r.categoryId === categoryId && r.zoneId === zoneId) ??
    rows.find((r) => r.categoryId === categoryId && r.zoneId == null) ??
    rows.find((r) => r.categoryId == null && r.zoneId === zoneId) ??
    rows.find((r) => r.categoryId == null && r.zoneId == null) ??
    null;

  const value: HeatmapRuntimeConfig = {
    cityId,
    zoneId: match?.zoneId ?? zoneId,
    categoryId: match?.categoryId ?? categoryId,
    resolution: match?.resolution ?? env().HEATMAP_DEFAULT_RESOLUTION ?? DEFAULTS.resolution,
    demandWindowSeconds:
      match?.demandWindowSeconds ??
      env().HEATMAP_DEMAND_WINDOW_SECONDS ??
      DEFAULTS.demandWindowSeconds,
    pilotFreshnessSeconds:
      match?.pilotFreshnessSeconds ??
      env().HEATMAP_PILOT_FRESHNESS_SECONDS ??
      DEFAULTS.pilotFreshnessSeconds,
    greenThreshold: Number(match?.greenThreshold ?? DEFAULTS.greenThreshold),
    yellowThreshold: Number(match?.yellowThreshold ?? DEFAULTS.yellowThreshold),
    orangeThreshold: Number(match?.orangeThreshold ?? DEFAULTS.orangeThreshold),
    redThreshold: Number(match?.redThreshold ?? DEFAULTS.redThreshold),
    zeroSupplyIntensity: (match?.zeroSupplyIntensity as HeatmapRuntimeConfig['zeroSupplyIntensity']) ??
      DEFAULTS.zeroSupplyIntensity,
    emaAlpha: Number(match?.emaAlpha ?? DEFAULTS.emaAlpha),
    hysteresisMargin: Number(match?.hysteresisMargin ?? DEFAULTS.hysteresisMargin),
    broadcastIntervalMs:
      match?.broadcastIntervalMs ?? env().HEATMAP_BROADCAST_INTERVAL_MS ?? DEFAULTS.broadcastIntervalMs,
    snapshotIntervalSeconds:
      match?.snapshotIntervalSeconds ?? DEFAULTS.snapshotIntervalSeconds,
    enabled: match?.enabled ?? env().HEATMAP_ENABLED !== false,
    maxZeroSupplyPressure: HEATMAP_MAX_ZERO_SUPPLY_PRESSURE,
  };

  cache = { value, at: now, key };
  return value;
}

export function invalidateHeatmapConfigCache(): void {
  cache = null;
}

export function defaultHeatmapConfig(): HeatmapRuntimeConfig {
  return { ...DEFAULTS };
}

import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import {
  HEATMAP_DEFAULT_CITY_ID,
  HEATMAP_DEFAULT_RESOLUTION,
  HEATMAP_KEYS,
  HEATMAP_MAX_ZERO_SUPPLY_PRESSURE,
} from './heatmap.constants';
import {
  HEATMAP_OVERRIDE_FIELDS,
  type HeatmapLayerInput,
  type HeatmapOverrideField,
  mergeHeatmapLayers,
} from './heatmap-config.resolve';
import type { HeatmapConfigScopeName, HeatmapRuntimeConfig } from './heatmap.types';
import { getRedis } from '../../config/redis';
import { cityDisplayName } from '../geo/cities';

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
  configVersion: null,
  scopeKey: null,
  layers: [],
};

const memory = new Map<string, { value: HeatmapRuntimeConfig; at: number; gen: number | null }>();

type ConfigRow = Prisma.HeatmapConfigurationGetPayload<{
  include: { zone: { select: { id: true; name: true; cityId: true } }; category: { select: { id: true; code: true; name: true } } };
}>;

function cacheKey(cityId: string, categoryId?: string | null, zoneId?: string | null): string {
  return `${cityId}:${zoneId ?? ''}:${categoryId ?? ''}`;
}

function decimal(value: Prisma.Decimal | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return value;
  return Number(value);
}

export function codeDefaultValues(enabled = true): Record<HeatmapOverrideField, number | boolean | HeatmapRuntimeConfig['zeroSupplyIntensity']> {
  return {
    resolution: DEFAULTS.resolution,
    demandWindowSeconds: DEFAULTS.demandWindowSeconds,
    pilotFreshnessSeconds: DEFAULTS.pilotFreshnessSeconds,
    greenThreshold: DEFAULTS.greenThreshold,
    yellowThreshold: DEFAULTS.yellowThreshold,
    orangeThreshold: DEFAULTS.orangeThreshold,
    redThreshold: DEFAULTS.redThreshold,
    zeroSupplyIntensity: DEFAULTS.zeroSupplyIntensity,
    emaAlpha: DEFAULTS.emaAlpha,
    hysteresisMargin: DEFAULTS.hysteresisMargin,
    broadcastIntervalMs: DEFAULTS.broadcastIntervalMs,
    snapshotIntervalSeconds: DEFAULTS.snapshotIntervalSeconds,
    enabled,
  };
}

export function rowToLayer(row: ConfigRow): HeatmapLayerInput {
  const scope = row.scope as HeatmapConfigScopeName;
  let label = 'Global Default';
  if (scope === 'CITY') label = row.cityId ? cityDisplayName(row.cityId) : 'City';
  if (scope === 'ZONE') label = row.zone?.name ?? 'Zone';
  if (scope === 'CATEGORY') {
    const category = row.category?.name ?? row.category?.code ?? 'Category';
    label = row.zone?.name ? `${row.zone.name} · ${category}` : category;
  }
  return {
    scope,
    label,
    scopeKey: row.scopeKey,
    version: row.version,
    values: {
      resolution: row.resolution,
      demandWindowSeconds: row.demandWindowSeconds,
      pilotFreshnessSeconds: row.pilotFreshnessSeconds,
      greenThreshold: decimal(row.greenThreshold),
      yellowThreshold: decimal(row.yellowThreshold),
      orangeThreshold: decimal(row.orangeThreshold),
      redThreshold: decimal(row.redThreshold),
      zeroSupplyIntensity: row.zeroSupplyIntensity,
      emaAlpha: decimal(row.emaAlpha),
      hysteresisMargin: decimal(row.hysteresisMargin),
      broadcastIntervalMs: row.broadcastIntervalMs,
      snapshotIntervalSeconds: row.snapshotIntervalSeconds,
      enabled: row.enabled,
    },
  };
}

async function readGeneration(): Promise<number | null> {
  try {
    const raw = await getRedis().get(HEATMAP_KEYS.configGeneration());
    return raw ? Number(raw) : 0;
  } catch (error) {
    logger.warn({ err: error }, 'Heatmap config cache generation unavailable');
    return null;
  }
}

export async function invalidateHeatmapConfigCache(): Promise<void> {
  memory.clear();
  try {
    await getRedis().incr(HEATMAP_KEYS.configGeneration());
  } catch (error) {
    logger.warn({ err: error }, 'Heatmap config cache invalidation skipped because Redis is unavailable');
  }
}

export async function ensureGlobalHeatmapConfig(): Promise<void> {
  const existing = await prisma.heatmapConfiguration.findUnique({ where: { scopeKey: 'global' } });
  if (existing) return;
  const enabled = env().HEATMAP_ENABLED !== false;
  try {
    await prisma.heatmapConfiguration.create({
      data: {
        scope: 'GLOBAL',
        scopeKey: 'global',
        cityId: null,
        zoneId: null,
        categoryId: null,
        resolution: 8,
        demandWindowSeconds: 300,
        pilotFreshnessSeconds: 60,
        greenThreshold: 0.5,
        yellowThreshold: 1.5,
        orangeThreshold: 3,
        redThreshold: 5,
        zeroSupplyIntensity: 'RED',
        emaAlpha: 0.35,
        hysteresisMargin: 0.25,
        broadcastIntervalMs: 5000,
        snapshotIntervalSeconds: 60,
        enabled,
        version: 1,
      },
    });
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002'
    ) {
      return;
    }
    throw error;
  }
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
  const gen = await readGeneration();
  const cached = memory.get(key);
  const now = Date.now();
  if (cached && gen !== null && cached.gen === gen) return cached.value;
  if (cached && gen === null && now - cached.at < 15_000) return cached.value;

  await ensureGlobalHeatmapConfig();

  const keys = ['global', `city:${cityId}`];
  if (zoneId) keys.push(`zone:${zoneId}`);
  if (categoryId) keys.push(`city-category:${cityId}:${categoryId}`);
  if (categoryId && zoneId) keys.push(`zone-category:${zoneId}:${categoryId}`);

  const rows = await prisma.heatmapConfiguration.findMany({
    where: { scopeKey: { in: keys } },
    include: {
      zone: { select: { id: true, name: true, cityId: true } },
      category: { select: { id: true, code: true, name: true } },
    },
  });
  const byKey = new Map(rows.map((row) => [row.scopeKey, row]));
  const layers = keys.map((scopeKey) => byKey.get(scopeKey)).filter((row): row is ConfigRow => Boolean(row)).map(rowToLayer);
  const merged = mergeHeatmapLayers(codeDefaultValues(env().HEATMAP_ENABLED !== false), layers, null);
  const specific = [...layers].reverse()[0];

  const value: HeatmapRuntimeConfig = {
    cityId,
    zoneId,
    categoryId,
    resolution: Number(merged.values.resolution),
    demandWindowSeconds: Number(merged.values.demandWindowSeconds),
    pilotFreshnessSeconds: Number(merged.values.pilotFreshnessSeconds),
    greenThreshold: Number(merged.values.greenThreshold),
    yellowThreshold: Number(merged.values.yellowThreshold),
    orangeThreshold: Number(merged.values.orangeThreshold),
    redThreshold: Number(merged.values.redThreshold),
    zeroSupplyIntensity: merged.values.zeroSupplyIntensity as HeatmapRuntimeConfig['zeroSupplyIntensity'],
    emaAlpha: Number(merged.values.emaAlpha),
    hysteresisMargin: Number(merged.values.hysteresisMargin),
    broadcastIntervalMs: Number(merged.values.broadcastIntervalMs),
    snapshotIntervalSeconds: Number(merged.values.snapshotIntervalSeconds),
    enabled: Boolean(merged.values.enabled),
    maxZeroSupplyPressure: HEATMAP_MAX_ZERO_SUPPLY_PRESSURE,
    configVersion: specific?.version ?? null,
    scopeKey: specific?.scopeKey ?? null,
    layers: merged.layers,
  };

  memory.set(key, { value, at: now, gen });
  return value;
}

/** Widest configured window for a city, so a longer zone or category override is not dropped during rebuild. */
export async function widestHeatmapWindow(cityId: string): Promise<{
  demandWindowSeconds: number;
  pilotFreshnessSeconds: number;
}> {
  const defaults = codeDefaultValues();
  const rows = await prisma.heatmapConfiguration.findMany({
    where: {
      OR: [{ scope: 'GLOBAL' }, { cityId }, { zone: { cityId } }],
    },
    select: { demandWindowSeconds: true, pilotFreshnessSeconds: true },
  });
  let demandWindowSeconds = Number(defaults.demandWindowSeconds);
  let pilotFreshnessSeconds = Number(defaults.pilotFreshnessSeconds);
  for (const row of rows) {
    if (row.demandWindowSeconds != null) {
      demandWindowSeconds = Math.max(demandWindowSeconds, row.demandWindowSeconds);
    }
    if (row.pilotFreshnessSeconds != null) {
      pilotFreshnessSeconds = Math.max(pilotFreshnessSeconds, row.pilotFreshnessSeconds);
    }
  }
  return { demandWindowSeconds, pilotFreshnessSeconds };
}

export function defaultHeatmapConfig(): HeatmapRuntimeConfig {
  return { ...DEFAULTS, layers: [] };
}

export { HEATMAP_OVERRIDE_FIELDS };

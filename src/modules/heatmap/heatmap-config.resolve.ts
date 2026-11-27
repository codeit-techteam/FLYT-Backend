/**
 * Pure heatmap configuration inheritance and validation.
 * PostgreSQL rows store only explicit overrides. Null means inherit.
 *
 * Order: code default → global → city → zone → city category → zone category.
 * A layer replaces a field only when that field is non-null.
 */

import { AppError } from '../../common/errors/AppError';
import {
  HEATMAP_BROADCAST_MAX_MS,
  HEATMAP_BROADCAST_MIN_MS,
  HEATMAP_DEMAND_WINDOW_MAX_SECONDS,
  HEATMAP_DEMAND_WINDOW_MIN_SECONDS,
  HEATMAP_EMA_ALPHA_MAX,
  HEATMAP_EMA_ALPHA_MIN,
  HEATMAP_PILOT_FRESHNESS_MAX_SECONDS,
  HEATMAP_PILOT_FRESHNESS_MIN_SECONDS,
  HEATMAP_RESOLUTION_AREA_KM2,
  HEATMAP_SNAPSHOT_MAX_SECONDS,
  HEATMAP_SNAPSHOT_MIN_SECONDS,
  HEATMAP_SUPPORTED_RESOLUTIONS,
} from './heatmap.constants';
import type { HeatmapConfigScopeName, HeatmapIntensityBand } from './heatmap.types';

export const HEATMAP_OVERRIDE_FIELDS = [
  'resolution',
  'demandWindowSeconds',
  'pilotFreshnessSeconds',
  'greenThreshold',
  'yellowThreshold',
  'orangeThreshold',
  'redThreshold',
  'zeroSupplyIntensity',
  'emaAlpha',
  'hysteresisMargin',
  'broadcastIntervalMs',
  'snapshotIntervalSeconds',
  'enabled',
] as const;

export type HeatmapOverrideField = (typeof HEATMAP_OVERRIDE_FIELDS)[number];

export type HeatmapOverrideValue = number | boolean | HeatmapIntensityBand | null;

export type HeatmapOverridePatch = Partial<Record<HeatmapOverrideField, HeatmapOverrideValue>>;

export interface HeatmapLayerInput {
  scope: HeatmapConfigScopeName;
  label: string;
  scopeKey: string;
  version: number | null;
  values: Partial<Record<HeatmapOverrideField, HeatmapOverrideValue>>;
}

export interface ResolvedHeatmapField {
  value: number | boolean | HeatmapIntensityBand;
  sourceScope: HeatmapConfigScopeName | 'DEFAULT';
  sourceLabel: string;
  overriddenHere: boolean;
  matchesParent: boolean;
}

export interface MergedHeatmapConfig {
  values: Record<HeatmapOverrideField, number | boolean | HeatmapIntensityBand>;
  fields: Record<HeatmapOverrideField, ResolvedHeatmapField>;
  layers: Array<{ scope: HeatmapConfigScopeName | 'DEFAULT'; scopeKey: string | null; version: number | null }>;
}

const DEFAULT_LABEL = 'Built-in default';

export function heatmapScopeKey(input: {
  scope: HeatmapConfigScopeName;
  cityId?: string | null;
  zoneId?: string | null;
  categoryId?: string | null;
}): string {
  if (input.scope === 'GLOBAL') return 'global';
  if (input.scope === 'CITY') {
    if (!input.cityId) throw AppError.badRequest('City configuration requires a city');
    return `city:${input.cityId}`;
  }
  if (input.scope === 'ZONE') {
    if (!input.zoneId) throw AppError.badRequest('Zone configuration requires a zone');
    return `zone:${input.zoneId}`;
  }
  if (!input.categoryId) throw AppError.badRequest('Category configuration requires a ride category');
  if (input.zoneId) return `zone-category:${input.zoneId}:${input.categoryId}`;
  if (!input.cityId) throw AppError.badRequest('Category configuration requires a city');
  return `city-category:${input.cityId}:${input.categoryId}`;
}

export function parentLayerKeys(input: {
  scope: HeatmapConfigScopeName;
  cityId?: string | null;
  zoneId?: string | null;
  categoryId?: string | null;
}): string[] {
  const keys = ['global'];
  if (input.scope === 'GLOBAL') return [];
  if (input.cityId) keys.push(`city:${input.cityId}`);
  if (input.scope === 'CITY') return ['global'];
  if (input.scope === 'ZONE') return keys;
  if (input.zoneId) keys.push(`zone:${input.zoneId}`);
  if (input.categoryId && input.cityId && input.zoneId) {
    keys.push(`city-category:${input.cityId}:${input.categoryId}`);
  }
  return keys;
}

export function chainLayerKeys(input: {
  cityId?: string | null;
  zoneId?: string | null;
  categoryId?: string | null;
}): string[] {
  const keys = ['global'];
  if (input.cityId) keys.push(`city:${input.cityId}`);
  if (input.zoneId) keys.push(`zone:${input.zoneId}`);
  if (input.categoryId && input.cityId) {
    keys.push(`city-category:${input.cityId}:${input.categoryId}`);
  }
  if (input.categoryId && input.zoneId) {
    keys.push(`zone-category:${input.zoneId}:${input.categoryId}`);
  }
  return keys;
}

export function resolutionSummary(resolution: number): { areaKm2: number; description: string } {
  const areaKm2 = HEATMAP_RESOLUTION_AREA_KM2[resolution] ?? 0;
  if (resolution === 8) {
    return {
      areaKm2,
      description:
        'Resolution 8 uses city-scale cells of about 0.74 km². Higher resolution means smaller cells. Lower resolution means larger cells.',
    };
  }
  if (resolution === 9) {
    return {
      areaKm2,
      description:
        'Resolution 9 uses neighbourhood cells of about 0.11 km². Higher resolution means smaller cells. Lower resolution means larger cells.',
    };
  }
  return {
    areaKm2,
    description: `Resolution ${resolution} is outside the supported H3 range (${HEATMAP_SUPPORTED_RESOLUTIONS.join(', ')}).`,
  };
}

export function mergeHeatmapLayers(
  defaults: Record<HeatmapOverrideField, number | boolean | HeatmapIntensityBand>,
  layers: HeatmapLayerInput[],
  activeScope: HeatmapConfigScopeName | null,
): MergedHeatmapConfig {
  const values = { ...defaults };
  const sourceScope: Record<HeatmapOverrideField, HeatmapConfigScopeName | 'DEFAULT'> = {
    resolution: 'DEFAULT',
    demandWindowSeconds: 'DEFAULT',
    pilotFreshnessSeconds: 'DEFAULT',
    greenThreshold: 'DEFAULT',
    yellowThreshold: 'DEFAULT',
    orangeThreshold: 'DEFAULT',
    redThreshold: 'DEFAULT',
    zeroSupplyIntensity: 'DEFAULT',
    emaAlpha: 'DEFAULT',
    hysteresisMargin: 'DEFAULT',
    broadcastIntervalMs: 'DEFAULT',
    snapshotIntervalSeconds: 'DEFAULT',
    enabled: 'DEFAULT',
  };
  const sourceLabel: Record<HeatmapOverrideField, string> = {
    resolution: DEFAULT_LABEL,
    demandWindowSeconds: DEFAULT_LABEL,
    pilotFreshnessSeconds: DEFAULT_LABEL,
    greenThreshold: DEFAULT_LABEL,
    yellowThreshold: DEFAULT_LABEL,
    orangeThreshold: DEFAULT_LABEL,
    redThreshold: DEFAULT_LABEL,
    zeroSupplyIntensity: DEFAULT_LABEL,
    emaAlpha: DEFAULT_LABEL,
    hysteresisMargin: DEFAULT_LABEL,
    broadcastIntervalMs: DEFAULT_LABEL,
    snapshotIntervalSeconds: DEFAULT_LABEL,
    enabled: DEFAULT_LABEL,
  };

  for (const layer of layers) {
    for (const field of HEATMAP_OVERRIDE_FIELDS) {
      const next = layer.values[field];
      if (next === undefined || next === null) continue;
      values[field] = next;
      sourceScope[field] = layer.scope;
      sourceLabel[field] = layer.label;
    }
  }

  const activeLayer = activeScope
    ? ([...layers].reverse().find((layer) => layer.scope === activeScope) ?? null)
    : null;

  const parentValues = { ...defaults };
  const parentScope: Record<HeatmapOverrideField, HeatmapConfigScopeName | 'DEFAULT'> = { ...sourceScope };
  const parentLabel: Record<HeatmapOverrideField, string> = { ...sourceLabel };
  for (const field of HEATMAP_OVERRIDE_FIELDS) {
    parentValues[field] = defaults[field];
    parentScope[field] = 'DEFAULT';
    parentLabel[field] = DEFAULT_LABEL;
  }
  for (const layer of layers) {
    if (activeLayer && layer.scopeKey === activeLayer.scopeKey) continue;
    for (const field of HEATMAP_OVERRIDE_FIELDS) {
      const next = layer.values[field];
      if (next === undefined || next === null) continue;
      parentValues[field] = next;
      parentScope[field] = layer.scope;
      parentLabel[field] = layer.label;
    }
  }

  const fields = {} as Record<HeatmapOverrideField, ResolvedHeatmapField>;
  for (const field of HEATMAP_OVERRIDE_FIELDS) {
    const overriddenHere = Boolean(
      activeLayer && activeLayer.values[field] !== undefined && activeLayer.values[field] !== null,
    );
    fields[field] = {
      value: values[field],
      sourceScope: overriddenHere ? activeLayer!.scope : parentScope[field],
      sourceLabel: overriddenHere ? activeLayer!.label : parentLabel[field],
      overriddenHere,
      matchesParent: overriddenHere && values[field] === parentValues[field],
    };
  }

  return {
    values,
    fields,
    layers: layers.map((layer) => ({
      scope: layer.scope,
      scopeKey: layer.scopeKey,
      version: layer.version,
    })),
  };
}

export function assertOverrideValue(field: HeatmapOverrideField, value: HeatmapOverrideValue): void {
  if (value === null || value === undefined) return;
  switch (field) {
    case 'resolution':
      if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        !(HEATMAP_SUPPORTED_RESOLUTIONS as readonly number[]).includes(value)
      ) {
        throw AppError.badRequest(
          `H3 resolution must be one of ${HEATMAP_SUPPORTED_RESOLUTIONS.join(', ')}`,
        );
      }
      return;
    case 'demandWindowSeconds':
      assertIntRange(
        value,
        HEATMAP_DEMAND_WINDOW_MIN_SECONDS,
        HEATMAP_DEMAND_WINDOW_MAX_SECONDS,
        'Demand window',
      );
      return;
    case 'pilotFreshnessSeconds':
      assertIntRange(
        value,
        HEATMAP_PILOT_FRESHNESS_MIN_SECONDS,
        HEATMAP_PILOT_FRESHNESS_MAX_SECONDS,
        'Pilot GPS freshness',
      );
      return;
    case 'greenThreshold':
    case 'yellowThreshold':
    case 'orangeThreshold':
    case 'redThreshold':
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw AppError.badRequest('Thresholds must be non-negative numbers');
      }
      return;
    case 'emaAlpha':
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        value < HEATMAP_EMA_ALPHA_MIN ||
        value > HEATMAP_EMA_ALPHA_MAX
      ) {
        throw AppError.badRequest(
          `EMA alpha must be between ${HEATMAP_EMA_ALPHA_MIN} and ${HEATMAP_EMA_ALPHA_MAX}`,
        );
      }
      return;
    case 'hysteresisMargin':
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw AppError.badRequest('Hysteresis margin must be a non-negative number');
      }
      return;
    case 'broadcastIntervalMs':
      assertIntRange(value, HEATMAP_BROADCAST_MIN_MS, HEATMAP_BROADCAST_MAX_MS, 'Broadcast interval');
      return;
    case 'snapshotIntervalSeconds':
      assertIntRange(
        value,
        HEATMAP_SNAPSHOT_MIN_SECONDS,
        HEATMAP_SNAPSHOT_MAX_SECONDS,
        'Snapshot interval',
      );
      return;
    case 'enabled':
      if (typeof value !== 'boolean') throw AppError.badRequest('Enabled must be true or false');
      return;
    case 'zeroSupplyIntensity':
      if (!['GREY', 'GREEN', 'YELLOW', 'ORANGE', 'RED'].includes(String(value))) {
        throw AppError.badRequest('Zero-supply intensity is invalid');
      }
      return;
    default:
      return;
  }
}

export function assertThresholdOrder(input: {
  greenThreshold: number;
  yellowThreshold: number;
  orangeThreshold: number;
  redThreshold: number;
}): void {
  const { greenThreshold, yellowThreshold, orangeThreshold, redThreshold } = input;
  if (
    !(
      greenThreshold < yellowThreshold &&
      yellowThreshold < orangeThreshold &&
      orangeThreshold < redThreshold
    )
  ) {
    throw AppError.badRequest(
      'Thresholds must be strictly ordered: green < yellow < orange < red',
    );
  }
}

export function validateOverridePatch(
  patch: HeatmapOverridePatch,
  parent: Record<HeatmapOverrideField, number | boolean | HeatmapIntensityBand>,
): void {
  const keys = Object.keys(patch) as HeatmapOverrideField[];
  if (!keys.length) throw AppError.badRequest('No configuration fields to update');
  for (const field of keys) {
    if (!HEATMAP_OVERRIDE_FIELDS.includes(field)) {
      throw AppError.badRequest(`Unknown configuration field ${field}`);
    }
    assertOverrideValue(field, patch[field] ?? null);
  }
  const merged = { ...parent };
  for (const field of keys) {
    const next = patch[field];
    if (next === undefined || next === null) continue;
    merged[field] = next;
  }
  assertThresholdOrder({
    greenThreshold: Number(merged.greenThreshold),
    yellowThreshold: Number(merged.yellowThreshold),
    orangeThreshold: Number(merged.orangeThreshold),
    redThreshold: Number(merged.redThreshold),
  });
}

export function changedOverrideFields(
  before: Partial<Record<HeatmapOverrideField, HeatmapOverrideValue>>,
  after: Partial<Record<HeatmapOverrideField, HeatmapOverrideValue>>,
): HeatmapOverrideField[] {
  return HEATMAP_OVERRIDE_FIELDS.filter((field) => {
    const left = before[field] ?? null;
    const right = after[field] ?? null;
    return left !== right && (field in before || field in after);
  });
}

function assertIntRange(value: HeatmapOverrideValue, min: number, max: number, label: string): void {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw AppError.badRequest(`${label} must be an integer between ${min} and ${max}`);
  }
}

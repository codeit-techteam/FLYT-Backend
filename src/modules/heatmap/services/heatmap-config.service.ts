import { Prisma, type HeatmapIntensity } from '@prisma/client';
import { prisma } from '../../../config/database';
import { AppError } from '../../../common/errors/AppError';
import { logger } from '../../../config/logger';
import { cityDisplayName, getFlytCity } from '../../geo/cities';
import {
  HEATMAP_CONFIG_WRITE_ROLES,
  HEATMAP_RESOLUTION_AREA_KM2,
} from '../heatmap.constants';
import {
  codeDefaultValues,
  ensureGlobalHeatmapConfig,
  getHeatmapConfig,
  invalidateHeatmapConfigCache,
  rowToLayer,
  widestHeatmapWindow,
} from '../heatmap.config';
import {
  HEATMAP_OVERRIDE_FIELDS,
  type HeatmapOverrideField,
  type HeatmapOverridePatch,
  chainLayerKeys,
  heatmapScopeKey,
  mergeHeatmapLayers,
  parentLayerKeys,
  resolutionSummary,
  validateOverridePatch,
} from '../heatmap-config.resolve';
import type { HeatmapConfigScopeName } from '../heatmap.types';
import { heatmapBroadcastService } from './heatmap-broadcast.service';
import { heatmapAggregationService } from './heatmap-aggregation.service';
import { heatmapDemandService } from './heatmap-demand.service';
import { heatmapSupplyService } from './heatmap-supply.service';

const INCLUDE = {
  zone: { select: { id: true, code: true, name: true, cityId: true } },
  category: { select: { id: true, code: true, name: true } },
} as const;

type ConfigRow = Prisma.HeatmapConfigurationGetPayload<{ include: typeof INCLUDE }>;

export interface HeatmapConfigScopeInput {
  scope: HeatmapConfigScopeName;
  cityId?: string | null;
  zoneId?: string | null;
  categoryId?: string | null;
}

export function heatmapConfigAccess(roles: string[]): 'read' | 'write' {
  if (roles.some((role) => (HEATMAP_CONFIG_WRITE_ROLES as readonly string[]).includes(role))) {
    return 'write';
  }
  return 'read';
}

function plainRow(row: ConfigRow | null): Record<string, unknown> {
  if (!row) return {};
  return {
    id: row.id,
    scope: row.scope,
    scopeKey: row.scopeKey,
    cityId: row.cityId,
    zoneId: row.zoneId,
    categoryId: row.categoryId,
    version: row.version,
    resolution: row.resolution,
    demandWindowSeconds: row.demandWindowSeconds,
    pilotFreshnessSeconds: row.pilotFreshnessSeconds,
    greenThreshold: row.greenThreshold == null ? null : Number(row.greenThreshold),
    yellowThreshold: row.yellowThreshold == null ? null : Number(row.yellowThreshold),
    orangeThreshold: row.orangeThreshold == null ? null : Number(row.orangeThreshold),
    redThreshold: row.redThreshold == null ? null : Number(row.redThreshold),
    zeroSupplyIntensity: row.zeroSupplyIntensity,
    emaAlpha: row.emaAlpha == null ? null : Number(row.emaAlpha),
    hysteresisMargin: row.hysteresisMargin == null ? null : Number(row.hysteresisMargin),
    broadcastIntervalMs: row.broadcastIntervalMs,
    snapshotIntervalSeconds: row.snapshotIntervalSeconds,
    enabled: row.enabled,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function valuesFromRow(row: ConfigRow | null): Partial<Record<HeatmapOverrideField, number | boolean | HeatmapIntensity | null>> {
  if (!row) return {};
  return {
    resolution: row.resolution,
    demandWindowSeconds: row.demandWindowSeconds,
    pilotFreshnessSeconds: row.pilotFreshnessSeconds,
    greenThreshold: row.greenThreshold == null ? null : Number(row.greenThreshold),
    yellowThreshold: row.yellowThreshold == null ? null : Number(row.yellowThreshold),
    orangeThreshold: row.orangeThreshold == null ? null : Number(row.orangeThreshold),
    redThreshold: row.redThreshold == null ? null : Number(row.redThreshold),
    zeroSupplyIntensity: row.zeroSupplyIntensity,
    emaAlpha: row.emaAlpha == null ? null : Number(row.emaAlpha),
    hysteresisMargin: row.hysteresisMargin == null ? null : Number(row.hysteresisMargin),
    broadcastIntervalMs: row.broadcastIntervalMs,
    snapshotIntervalSeconds: row.snapshotIntervalSeconds,
    enabled: row.enabled,
  };
}

async function loadRows(keys: string[]): Promise<ConfigRow[]> {
  if (!keys.length) return [];
  return prisma.heatmapConfiguration.findMany({
    where: { scopeKey: { in: keys } },
    include: INCLUDE,
  });
}

async function adminName(adminId: string | null | undefined): Promise<string | null> {
  if (!adminId) return null;
  const admin = await prisma.admin.findUnique({
    where: { id: adminId },
    select: { firstName: true, lastName: true },
  });
  if (!admin) return null;
  const name = [admin.firstName, admin.lastName].filter(Boolean).join(' ').trim();
  return name || null;
}

async function assertScopeRefs(input: HeatmapConfigScopeInput): Promise<{
  cityId: string | null;
  zoneId: string | null;
  categoryId: string | null;
}> {
  if (input.scope === 'GLOBAL') {
    if (input.cityId || input.zoneId || input.categoryId) {
      throw AppError.badRequest('Global configuration cannot be scoped to a city, zone, or category');
    }
    return { cityId: null, zoneId: null, categoryId: null };
  }

  let cityId = input.cityId ?? null;
  let zoneId = input.zoneId ?? null;
  const categoryId = input.categoryId ?? null;

  if (input.scope === 'ZONE' || zoneId) {
    if (!zoneId) throw AppError.badRequest('Zone configuration requires a zone');
    const zone = await prisma.serviceZone.findUnique({ where: { id: zoneId } });
    if (!zone || !zone.isActive) throw AppError.badRequest('Invalid zone');
    if (cityId && zone.cityId && zone.cityId !== cityId) {
      throw AppError.badRequest('Zone does not belong to the selected city');
    }
    cityId = zone.cityId ?? cityId;
    if (!cityId) throw AppError.badRequest('Zone is not linked to a city');
  }

  if (input.scope === 'CITY' || input.scope === 'CATEGORY' || cityId) {
    if (!cityId) throw AppError.badRequest('A city is required for this configuration scope');
    const known = getFlytCity(cityId) ?? (await prisma.operatingCity.findUnique({ where: { id: cityId } }));
    if (!known) throw AppError.badRequest('Invalid city');
  }

  if (input.scope === 'CATEGORY') {
    if (!categoryId) throw AppError.badRequest('Category configuration requires a ride category');
    const category = await prisma.serviceCategory.findUnique({ where: { id: categoryId } });
    if (!category || !category.isActive) throw AppError.badRequest('Invalid ride category');
  } else if (categoryId) {
    throw AppError.badRequest('Ride category is only valid on a category configuration');
  }

  if (input.scope === 'CITY') zoneId = null;
  if (input.scope !== 'CATEGORY') {
    return {
      cityId,
      zoneId: input.scope === 'ZONE' ? zoneId : null,
      categoryId: null,
    };
  }

  return { cityId, zoneId, categoryId };
}

async function supplyFreshness(cityId: string | null, freshnessSeconds: number) {
  if (!cityId) return null;
  const cutoff = new Date(Date.now() - freshnessSeconds * 1000);
  const [fresh, stale] = await Promise.all([
    prisma.heatmapPilotCell.count({
      where: { cityId, locationTimestamp: { gte: cutoff } },
    }),
    prisma.heatmapPilotCell.count({
      where: { cityId, locationTimestamp: { lt: cutoff } },
    }),
  ]);
  return {
    fresh,
    stale,
    freshnessSeconds,
    sampledAt: new Date().toISOString(),
    source: 'heatmap_pilot_cells' as const,
  };
}

export async function getHeatmapConfigView(roles: string[], input: HeatmapConfigScopeInput) {
  await ensureGlobalHeatmapConfig();
  const ids = await assertScopeRefs(input);
  const scopeKey = heatmapScopeKey({ scope: input.scope, ...ids });
  const parentKeys = parentLayerKeys({ scope: input.scope, ...ids });
  const rows = await loadRows([...parentKeys, scopeKey]);
  const byKey = new Map(rows.map((row) => [row.scopeKey, row]));
  const active = byKey.get(scopeKey) ?? null;
  const layers = [...parentKeys, scopeKey]
    .map((key) => byKey.get(key))
    .filter((row): row is ConfigRow => Boolean(row))
    .map(rowToLayer);
  const defaults = codeDefaultValues();
  const merged = mergeHeatmapLayers(defaults, layers, input.scope);
  const inheritedLayers = layers.filter((layer) => layer.scopeKey !== scopeKey);
  const inherited = mergeHeatmapLayers(defaults, inheritedLayers, null);
  const summary = resolutionSummary(Number(merged.values.resolution));

  const breadcrumb: Array<{ scope: string; label: string }> = [{ scope: 'GLOBAL', label: 'Global Default' }];
  if (ids.cityId) breadcrumb.push({ scope: 'CITY', label: cityDisplayName(ids.cityId) });
  if (ids.zoneId) {
    const named =
      byKey.get(`zone:${ids.zoneId}`)?.zone?.name ??
      active?.zone?.name ??
      (
        await prisma.serviceZone.findUnique({
          where: { id: ids.zoneId },
          select: { name: true },
        })
      )?.name;
    breadcrumb.push({ scope: 'ZONE', label: named ?? 'Zone' });
  }
  if (ids.categoryId) {
    const named =
      active?.category?.name ??
      rows.find((row) => row.categoryId === ids.categoryId)?.category?.name ??
      (
        await prisma.serviceCategory.findUnique({
          where: { id: ids.categoryId },
          select: { name: true },
        })
      )?.name;
    breadcrumb.push({ scope: 'CATEGORY', label: named ?? 'Category' });
  }

  return {
    scope: input.scope,
    scopeKey,
    cityId: ids.cityId,
    zoneId: ids.zoneId,
    categoryId: ids.categoryId,
    recordId: active?.id ?? null,
    version: active?.version ?? null,
    access: heatmapConfigAccess(roles),
    breadcrumb,
    enabled: Boolean(merged.values.enabled),
    fields: merged.fields,
    effective: merged.values,
    inherited: inherited.values,
    resolutionSummary: summary,
    areaKm2: HEATMAP_RESOLUTION_AREA_KM2[Number(merged.values.resolution)] ?? null,
    updatedAt: active?.updatedAt.toISOString() ?? null,
    updatedBy: await adminName(active?.updatedByAdminId),
    supply: await supplyFreshness(ids.cityId, Number(merged.values.pilotFreshnessSeconds)),
    separation:
      'HeatMap configuration controls demand visualization and operational insights. It does not directly change customer fares or surge pricing.',
    disabledBehavior:
      'When the effective configuration is disabled, live heatmap reads for that scope are rejected and new demand or supply indexing for that scope is skipped. Parent values are used only for fields this scope leaves unset.',
  };
}

function scheduleRefresh(cityIds: string[]): void {
  const unique = [...new Set(cityIds.filter(Boolean))];
  if (!unique.length) return;
  void (async () => {
    for (const cityId of unique) {
      try {
        await heatmapDemandService.rebuildActiveDemandFromDb(cityId);
        await heatmapSupplyService.rebuildSupplyFromDb(cityId);
        await heatmapAggregationService.processDirtyCities([cityId]);
      } catch (error) {
        logger.warn({ err: error, cityId }, 'Heatmap refresh after configuration change failed');
      }
    }
  })();
}

async function citiesForScope(ids: {
  cityId: string | null;
  zoneId: string | null;
}): Promise<string[]> {
  if (ids.cityId) return [ids.cityId];
  const rows = await prisma.heatmapConfiguration.findMany({
    where: { cityId: { not: null } },
    distinct: ['cityId'],
    select: { cityId: true },
  });
  const cities = rows.map((row) => row.cityId).filter((id): id is string => Boolean(id));
  if (!cities.length) {
    const { FLYT_CITY_IDS } = await import('../../geo/cities');
    return [...FLYT_CITY_IDS];
  }
  return cities;
}

export async function saveHeatmapConfiguration(
  adminId: string,
  roles: string[],
  input: HeatmapConfigScopeInput & {
    expectedVersion?: number | null;
    patch: HeatmapOverridePatch;
  },
) {
  if (heatmapConfigAccess(roles) !== 'write') throw AppError.forbidden('Missing required role');
  const ids = await assertScopeRefs(input);
  const scopeKey = heatmapScopeKey({ scope: input.scope, ...ids });
  await ensureGlobalHeatmapConfig();

  const parentKeys = parentLayerKeys({ scope: input.scope, ...ids });
  const parentRows = await loadRows(parentKeys);
  const parentLayers = parentKeys
    .map((key) => parentRows.find((row) => row.scopeKey === key))
    .filter((row): row is ConfigRow => Boolean(row))
    .map(rowToLayer);
  const parent = mergeHeatmapLayers(codeDefaultValues(), parentLayers, null);
  validateOverridePatch(input.patch, parent.values);

  const existing = await prisma.heatmapConfiguration.findUnique({
    where: { scopeKey },
    include: INCLUDE,
  });

  if (existing) {
    if (input.expectedVersion == null) {
      throw AppError.badRequest('expectedVersion is required when configuration already exists');
    }
    if (existing.version !== input.expectedVersion) {
      throw new AppError(
        `Configuration was updated by another admin (current version ${existing.version}). Reload the latest version.`,
        409,
        'CONFLICT',
        { currentVersion: existing.version },
      );
    }
  } else if (input.expectedVersion != null && input.expectedVersion !== 0) {
    throw new AppError(
      'Configuration was created by another admin. Reload the latest version.',
      409,
      'CONFLICT',
    );
  }

  const beforeValues = valuesFromRow(existing);
  const nextValues = { ...beforeValues };
  for (const field of Object.keys(input.patch) as HeatmapOverrideField[]) {
    nextValues[field] = input.patch[field] ?? null;
  }
  const anyOverride = HEATMAP_OVERRIDE_FIELDS.some((field) => nextValues[field] != null);
  const changedFields = HEATMAP_OVERRIDE_FIELDS.filter(
    (field) => (beforeValues[field] ?? null) !== (nextValues[field] ?? null),
  );
  if (!changedFields.length) throw AppError.badRequest('No configuration changes to save');

  let savedId = existing?.id ?? null;
  let savedVersion = existing?.version ?? 1;

  if (existing && !anyOverride && input.scope !== 'GLOBAL') {
    const deleted = await prisma.heatmapConfiguration.deleteMany({
      where: { id: existing.id, version: existing.version },
    });
    if (!deleted.count) {
      throw new AppError(
        'Configuration was updated by another admin. Reload the latest version.',
        409,
        'CONFLICT',
      );
    }
    await prisma.heatmapConfigAudit.create({
      data: {
        configId: existing.id,
        adminId,
        scopeKey,
        version: existing.version,
        changedFields,
        beforeJson: plainRow(existing) as Prisma.InputJsonValue,
        afterJson: { reset: true, scopeKey },
      },
    });
    savedVersion = existing.version;
  } else if (existing) {
    const data: Prisma.HeatmapConfigurationUpdateManyMutationInput = {
      version: { increment: 1 },
      updatedByAdminId: adminId,
    };
    for (const field of changedFields) {
      (data as Record<string, unknown>)[field] = nextValues[field];
    }
    const updated = await prisma.heatmapConfiguration.updateMany({
      where: { id: existing.id, version: existing.version },
      data,
    });
    if (!updated.count) {
      throw new AppError(
        'Configuration was updated by another admin. Reload the latest version.',
        409,
        'CONFLICT',
      );
    }
    const after = await prisma.heatmapConfiguration.findUniqueOrThrow({
      where: { id: existing.id },
      include: INCLUDE,
    });
    savedVersion = after.version;
    await prisma.heatmapConfigAudit.create({
      data: {
        configId: after.id,
        adminId,
        scopeKey,
        version: after.version,
        changedFields,
        beforeJson: plainRow(existing) as Prisma.InputJsonValue,
        afterJson: plainRow(after) as Prisma.InputJsonValue,
      },
    });
  } else {
    try {
      const created = await prisma.heatmapConfiguration.create({
      data: {
        scope: input.scope,
        scopeKey,
        cityId: ids.cityId,
        zoneId: ids.zoneId,
        categoryId: ids.categoryId,
        resolution: (nextValues.resolution as number | null) ?? null,
        demandWindowSeconds: (nextValues.demandWindowSeconds as number | null) ?? null,
        pilotFreshnessSeconds: (nextValues.pilotFreshnessSeconds as number | null) ?? null,
        greenThreshold: (nextValues.greenThreshold as number | null) ?? null,
        yellowThreshold: (nextValues.yellowThreshold as number | null) ?? null,
        orangeThreshold: (nextValues.orangeThreshold as number | null) ?? null,
        redThreshold: (nextValues.redThreshold as number | null) ?? null,
        zeroSupplyIntensity: (nextValues.zeroSupplyIntensity as HeatmapIntensity | null) ?? null,
        emaAlpha: (nextValues.emaAlpha as number | null) ?? null,
        hysteresisMargin: (nextValues.hysteresisMargin as number | null) ?? null,
        broadcastIntervalMs: (nextValues.broadcastIntervalMs as number | null) ?? null,
        snapshotIntervalSeconds: (nextValues.snapshotIntervalSeconds as number | null) ?? null,
        enabled: (nextValues.enabled as boolean | null) ?? null,
        version: 1,
        createdByAdminId: adminId,
        updatedByAdminId: adminId,
      },
      include: INCLUDE,
    });
    savedId = created.id;
    savedVersion = created.version;
    await prisma.heatmapConfigAudit.create({
      data: {
        configId: created.id,
        adminId,
        scopeKey,
        version: created.version,
        changedFields,
        beforeJson: {},
        afterJson: plainRow(created) as Prisma.InputJsonValue,
      },
    });
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: string }).code === 'P2002'
      ) {
        throw new AppError(
          'Configuration was created by another admin. Reload the latest version.',
          409,
          'CONFLICT',
        );
      }
      throw error;
    }
  }

  await invalidateHeatmapConfigCache();
  heatmapBroadcastService.emitConfigurationUpdate({
    scope: input.scope,
    scopeKey,
    cityId: ids.cityId,
    zoneId: ids.zoneId,
    categoryId: ids.categoryId,
    version: savedVersion,
    configId: savedId,
  });
  scheduleRefresh(await citiesForScope(ids));

  const view = await getHeatmapConfigView(roles, input);
  return { ...view, refreshScheduled: true };
}

export async function resetHeatmapConfiguration(
  adminId: string,
  roles: string[],
  input: HeatmapConfigScopeInput & { expectedVersion?: number | null },
) {
  const ids = await assertScopeRefs(input);
  const scopeKey = heatmapScopeKey({ scope: input.scope, ...ids });
  const existing = await prisma.heatmapConfiguration.findUnique({ where: { scopeKey } });
  if (!existing) throw AppError.badRequest('This scope has no saved override to reset');

  if (input.scope === 'GLOBAL') {
    const defaults = codeDefaultValues();
    return saveHeatmapConfiguration(adminId, roles, {
      ...input,
      expectedVersion: input.expectedVersion ?? existing.version,
      patch: defaults,
    });
  }

  const patch = {} as HeatmapOverridePatch;
  for (const field of HEATMAP_OVERRIDE_FIELDS) patch[field] = null;
  return saveHeatmapConfiguration(adminId, roles, {
    ...input,
    expectedVersion: input.expectedVersion ?? existing.version,
    patch,
  });
}

export async function listHeatmapConfigHistory(input: HeatmapConfigScopeInput) {
  const ids = await assertScopeRefs(input);
  const scopeKey = heatmapScopeKey({ scope: input.scope, ...ids });
  const audits = await prisma.heatmapConfigAudit.findMany({
    where: { scopeKey },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  const adminIds = [...new Set(audits.map((audit) => audit.adminId))];
  const admins = adminIds.length
    ? await prisma.admin.findMany({
        where: { id: { in: adminIds } },
        select: { id: true, firstName: true, lastName: true },
      })
    : [];
  const names = new Map(
    admins.map((admin) => [
      admin.id,
      [admin.firstName, admin.lastName].filter(Boolean).join(' ').trim() || 'Admin',
    ]),
  );
  return {
    scopeKey,
    items: audits.map((audit) => ({
      id: audit.id,
      configId: audit.configId,
      version: audit.version,
      changedFields: audit.changedFields,
      before: audit.beforeJson,
      after: audit.afterJson,
      createdAt: audit.createdAt.toISOString(),
      updatedBy: names.get(audit.adminId) ?? 'Admin',
      restorable: !isResetAudit(audit.afterJson),
    })),
  };
}

function isResetAudit(value: Prisma.JsonValue): boolean {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && 'reset' in value);
}

export async function rollbackHeatmapConfiguration(
  adminId: string,
  roles: string[],
  input: HeatmapConfigScopeInput & { auditId: string; expectedVersion?: number | null },
) {
  const ids = await assertScopeRefs(input);
  const scopeKey = heatmapScopeKey({ scope: input.scope, ...ids });
  const audit = await prisma.heatmapConfigAudit.findFirst({
    where: { id: input.auditId, scopeKey },
  });
  if (!audit) throw AppError.notFound('Configuration history entry not found');
  if (isResetAudit(audit.afterJson)) {
    throw AppError.badRequest('This history entry removed the override. Restore an earlier saved version.');
  }
  const after = (audit.afterJson ?? {}) as Record<string, unknown>;
  const patch: HeatmapOverridePatch = {};
  for (const field of HEATMAP_OVERRIDE_FIELDS) {
    if (field in after) patch[field] = (after[field] as HeatmapOverridePatch[typeof field]) ?? null;
  }
  if (!Object.keys(patch).length) throw AppError.badRequest('History entry has no configuration values');
  return saveHeatmapConfiguration(adminId, roles, {
    scope: input.scope,
    ...ids,
    expectedVersion: input.expectedVersion,
    patch,
  });
}

export async function previewHeatmapConfiguration(input: {
  cityId?: string | null;
  resolution: number;
  demandWindowSeconds: number;
  pilotFreshnessSeconds: number;
  greenThreshold: number;
  yellowThreshold: number;
  orangeThreshold: number;
  redThreshold: number;
}) {
  validateOverridePatch(
    {
      resolution: input.resolution,
      demandWindowSeconds: input.demandWindowSeconds,
      pilotFreshnessSeconds: input.pilotFreshnessSeconds,
      greenThreshold: input.greenThreshold,
      yellowThreshold: input.yellowThreshold,
      orangeThreshold: input.orangeThreshold,
      redThreshold: input.redThreshold,
    },
    codeDefaultValues(),
  );
  const summary = resolutionSummary(input.resolution);
  const references = [0, input.greenThreshold, input.yellowThreshold, input.orangeThreshold, input.redThreshold];
  return {
    resolutionSummary: summary,
    referenceClassification: references.map((pressure) => ({
      pressure,
      intensity: classifyReference(pressure, input),
      note: 'Reference pressure only. This is not a live demand metric.',
    })),
    supply: await supplyFreshness(input.cityId ?? null, input.pilotFreshnessSeconds),
    separation:
      'Preview uses the proposed thresholds and real Pilot GPS timestamps when a city is selected. It does not change fares.',
  };
}

function classifyReference(
  pressure: number,
  input: {
    greenThreshold: number;
    yellowThreshold: number;
    orangeThreshold: number;
    redThreshold: number;
  },
): 'GREY' | 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' {
  if (pressure <= 0) return 'GREY';
  if (pressure >= input.redThreshold) return 'RED';
  if (pressure >= input.orangeThreshold) return 'ORANGE';
  if (pressure >= input.yellowThreshold) return 'YELLOW';
  return 'GREEN';
}

export async function effectiveHeatmapConfiguration(input: {
  cityId?: string;
  zoneId?: string | null;
  categoryId?: string | null;
}) {
  const config = await getHeatmapConfig(input);
  const window = input.cityId ? await widestHeatmapWindow(input.cityId) : null;
  return {
    ...config,
    widestWindow: window,
    resolutionSummary: resolutionSummary(config.resolution),
  };
}

export function runtimeChainKeys(input: {
  cityId?: string | null;
  zoneId?: string | null;
  categoryId?: string | null;
}): string[] {
  return chainLayerKeys(input);
}

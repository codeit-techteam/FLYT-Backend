import { prisma } from '../../../config/database';
import { env } from '../../../config/env';
import { logger } from '../../../config/logger';
import { getSocketGateway } from '../../../config/socket';
import { HEATMAP_DEFAULT_RESOLUTION } from '../../heatmap/heatmap.constants';
import { getHeatmapConfig } from '../../heatmap/heatmap.config';
import { h3Service } from '../../heatmap/services/h3.service';
import { SURGE_DEFAULT_CITY_ID, SURGE_ROOMS } from '../surge.constants';
import type {
  CachedSurgeCellState,
  SurgeEligibilityResult,
  SurgeResolveInput,
} from '../surge.types';
import { demandSupplyService } from './demand-supply.service';
import { pricingConfigurationService } from './pricing-configuration.service';
import { surgeCacheService } from './surge-cache.service';
import { surgeEligibilityService } from './surge-eligibility.service';

/**
 * Authoritative demand-based surge resolver.
 * HeatMap colour is never used as a fare signal — only Redis demand/supply metrics.
 */
export class SurgePricingService {
  async resolve(input: SurgeResolveInput): Promise<SurgeEligibilityResult> {
    const now = input.now ?? new Date();
    const cityId = input.cityId ?? env().HEATMAP_DEFAULT_CITY_ID ?? SURGE_DEFAULT_CITY_ID;

    if (
      await surgeCacheService.isEmergencyDisabled({
        cityId,
        zoneId: input.zoneId,
      })
    ) {
      const h3CellId = h3Service.latLngToCell(
        input.pickup.lat,
        input.pickup.lng,
        HEATMAP_DEFAULT_RESOLUTION,
      );
      return {
        surgeEligible: false,
        eligibilityStatus: 'DISABLED',
        eligibilityReason: 'Surge emergency disable active for this scope',
        demandLevel: 0,
        supplyLevel: 0,
        demandPressure: 0,
        smoothedPressure: 0,
        proposedMultiplier: 1,
        appliedMultiplier: 1,
        multiplierSource: 'NONE',
        pricingPolicyId: null,
        pricingPolicyVersion: null,
        calculatedAt: now,
        degraded: false,
        unmetDemand: false,
        h3CellId,
        cityId,
        categoryId: input.categoryId,
        zeroSurgeForced: Boolean(input.forceZeroSurge),
      };
    }

    // Manual calendar override (legacy SurgeConfiguration) — optional absolute override.
    const manual = await this.getManualSurge(input.zoneId, now);

    const config = await getHeatmapConfig({ cityId, categoryId: input.categoryId });
    const resolution = config.resolution;

    const provisionalCell = h3Service.latLngToCell(
      input.pickup.lat,
      input.pickup.lng,
      resolution,
    );

    const policy = await pricingConfigurationService.resolvePolicy({
      cityId,
      zoneId: input.zoneId,
      categoryId: input.categoryId,
      h3CellId: provisionalCell,
      now,
    });

    const demand = await demandSupplyService.forPickup({
      lat: input.pickup.lat,
      lng: input.pickup.lng,
      categoryId: input.categoryId,
      cityId,
      zoneId: input.zoneId,
      neighbourRingK: policy?.neighbourRingK ?? 1,
    });

    const cached = await surgeCacheService.getCell(resolution, input.categoryId, demand.h3CellId);

    const result = surgeEligibilityService.evaluate({
      demand,
      policy,
      previousApplied: cached?.appliedMultiplier,
      previousSmoothedPressure: cached?.smoothedPressure,
      manualMultiplier: manual?.multiplier,
      manualOverride: Boolean(manual?.isOverride),
      forceZeroSurge: input.forceZeroSurge,
      now,
    });

    await this.cacheAndBroadcast(resolution, result);

    if (result.degraded) {
      logger.warn(
        {
          h3CellId: result.h3CellId,
          categoryId: result.categoryId,
          reason: result.eligibilityReason,
        },
        'Surge calculation degraded — safe fallback 1.0x applied',
      );
    }

    return result;
  }

  /** Lightweight read of current cached surge for a cell (admin / pilot info). */
  async getCurrent(input: {
    cityId?: string;
    categoryId: string;
    lat?: number;
    lng?: number;
    h3CellId?: string;
  }): Promise<CachedSurgeCellState | null> {
    const cityId = input.cityId ?? env().HEATMAP_DEFAULT_CITY_ID ?? SURGE_DEFAULT_CITY_ID;
    const config = await getHeatmapConfig({ cityId, categoryId: input.categoryId });
    const h3CellId =
      input.h3CellId ??
      (input.lat != null && input.lng != null
        ? h3Service.latLngToCell(input.lat, input.lng, config.resolution)
        : null);
    if (!h3CellId) return null;
    return surgeCacheService.getCell(config.resolution, input.categoryId, h3CellId);
  }

  async listActiveSnapshots(cityId?: string, limit = 50) {
    return prisma.surgePricingSnapshot.findMany({
      where: {
        ...(cityId ? { cityId } : {}),
        calculatedAt: { gte: new Date(Date.now() - 15 * 60 * 1000) },
        appliedMultiplier: { gt: 1 },
      },
      orderBy: { calculatedAt: 'desc' },
      take: Math.min(200, Math.max(1, limit)),
    });
  }

  /** Latest surge cell snapshots for admin live map (includes 1.0x cells with recent activity). */
  async listCells(cityId?: string, limit = 200) {
    const since = new Date(Date.now() - 15 * 60 * 1000);
    const rows = await prisma.surgePricingSnapshot.findMany({
      where: {
        ...(cityId ? { cityId } : {}),
        calculatedAt: { gte: since },
      },
      orderBy: { calculatedAt: 'desc' },
      take: Math.min(500, Math.max(1, limit)),
    });
    // Deduplicate to latest per cell+category.
    const seen = new Set<string>();
    const latest = [];
    for (const row of rows) {
      const key = `${row.h3CellId}:${row.categoryId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      latest.push({
        h3CellId: row.h3CellId,
        cityId: row.cityId,
        zoneId: row.zoneId,
        categoryId: row.categoryId,
        activeDemand: row.activeDemand,
        availableSupply: row.availableSupply,
        demandPressure: Number(row.demandPressure),
        appliedMultiplier: Number(row.appliedMultiplier),
        proposedMultiplier: Number(row.proposedMultiplier),
        eligibilityStatus: row.eligibilityStatus,
        eligibilityReason: row.eligibilityReason,
        policyId: row.policyId,
        policyVersion: row.policyVersion,
        degraded: row.degraded,
        dataFreshnessSeconds: row.dataFreshnessSeconds,
        calculatedAt: row.calculatedAt.toISOString(),
      });
    }
    return latest;
  }

  async getCellDetail(cellId: string, cityId?: string) {
    const row = await prisma.surgePricingSnapshot.findFirst({
      where: {
        h3CellId: cellId,
        ...(cityId ? { cityId } : {}),
      },
      orderBy: { calculatedAt: 'desc' },
    });
    if (!row) return null;
    return {
      h3CellId: row.h3CellId,
      cityId: row.cityId,
      zoneId: row.zoneId,
      categoryId: row.categoryId,
      activeDemand: row.activeDemand,
      availableSupply: row.availableSupply,
      demandPressure: Number(row.demandPressure),
      smoothedPressure: Number(row.smoothedPressure),
      appliedMultiplier: Number(row.appliedMultiplier),
      proposedMultiplier: Number(row.proposedMultiplier),
      eligibilityStatus: row.eligibilityStatus,
      eligibilityReason: row.eligibilityReason,
      policyId: row.policyId,
      policyVersion: row.policyVersion,
      degraded: row.degraded,
      dataFreshnessSeconds: row.dataFreshnessSeconds,
      calculatedAt: row.calculatedAt.toISOString(),
    };
  }

  async persistSnapshot(result: SurgeEligibilityResult): Promise<void> {
    await prisma.surgePricingSnapshot.create({
      data: {
        h3CellId: result.h3CellId,
        cityId: result.cityId,
        categoryId: result.categoryId,
        activeDemand: result.demandLevel,
        availableSupply: result.supplyLevel,
        demandPressure: result.demandPressure,
        smoothedPressure: result.smoothedPressure,
        proposedMultiplier: result.proposedMultiplier,
        appliedMultiplier: result.appliedMultiplier,
        eligibilityStatus: result.eligibilityStatus,
        eligibilityReason: result.eligibilityReason,
        multiplierSource: result.multiplierSource,
        policyId: result.pricingPolicyId,
        policyVersion: result.pricingPolicyVersion,
        degraded: result.degraded,
        calculatedAt: result.calculatedAt,
      },
    });
  }

  async preview(input: {
    activeDemand: number;
    availableSupply: number;
    policyId: string;
    previousApplied?: number;
    previousSmoothedPressure?: number;
  }) {
    const policyRow = await pricingConfigurationService.getById(input.policyId);
    const policy = pricingConfigurationService.toRuntime(policyRow);
    const now = new Date();
    return surgeEligibilityService.evaluate({
      demand: {
        h3CellId: 'preview',
        cityId: policy.cityId,
        categoryId: policy.categoryId ?? 'preview-category',
        zoneId: policy.zoneId,
        activeDemand: input.activeDemand,
        availableSupply: input.availableSupply,
        smoothedActiveDemand: input.activeDemand,
        smoothedAvailableSupply: input.availableSupply,
        dataAgeSeconds: 0,
        calculatedAt: now,
        degraded: false,
      },
      policy,
      previousApplied: input.previousApplied,
      previousSmoothedPressure: input.previousSmoothedPressure,
      now,
    });
  }

  async analytics(cityId?: string) {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [snapshots, quotesWithSurge, activePolicies] = await Promise.all([
      prisma.surgePricingSnapshot.findMany({
        where: {
          calculatedAt: { gte: since },
          ...(cityId ? { cityId } : {}),
        },
        orderBy: { calculatedAt: 'desc' },
        take: 500,
      }),
      prisma.fareBreakdown.count({
        where: {
          surgeMultiplier: { gt: 1 },
          fareQuote: { createdAt: { gte: since } },
        },
      }),
      prisma.surgePricingPolicy.count({
        where: { enabled: true, published: true, emergencyDisabled: false },
      }),
    ]);

    const withSurge = snapshots.filter((s) => Number(s.appliedMultiplier) > 1);
    const avgPressure =
      snapshots.length === 0
        ? 0
        : snapshots.reduce((sum, s) => sum + Number(s.demandPressure), 0) / snapshots.length;

    return {
      cityId: cityId ?? null,
      windowHours: 24,
      snapshotCount: snapshots.length,
      activeSurgeZones: new Set(withSurge.map((s) => s.h3CellId)).size,
      averageDemandPressure: Math.round(avgPressure * 10_000) / 10_000,
      surgeAdjustedQuoteCount: quotesWithSurge,
      activePolicies,
      latest: snapshots.slice(0, 20).map((s) => ({
        h3CellId: s.h3CellId,
        categoryId: s.categoryId,
        appliedMultiplier: Number(s.appliedMultiplier),
        demandPressure: Number(s.demandPressure),
        activeDemand: s.activeDemand,
        availableSupply: s.availableSupply,
        eligibilityStatus: s.eligibilityStatus,
        calculatedAt: s.calculatedAt,
      })),
    };
  }

  private async getManualSurge(
    zoneId: string | null,
    now: Date,
  ): Promise<{ multiplier: number; isOverride: boolean } | null> {
    if (!zoneId) return null;
    const surge = await prisma.surgeConfiguration.findFirst({
      where: {
        zoneId,
        isActive: true,
        startsAt: { lte: now },
        endsAt: { gt: now },
      },
      orderBy: { multiplier: 'desc' },
    });
    if (!surge) return null;
    return {
      multiplier: Number(surge.multiplier),
      isOverride: surge.isManualOverride,
    };
  }

  private async cacheAndBroadcast(
    resolution: number,
    result: SurgeEligibilityResult,
  ): Promise<void> {
    const state: CachedSurgeCellState = {
      h3CellId: result.h3CellId,
      cityId: result.cityId,
      categoryId: result.categoryId,
      activeDemand: result.demandLevel,
      availableSupply: result.supplyLevel,
      demandPressure: result.demandPressure,
      smoothedPressure: result.smoothedPressure,
      proposedMultiplier: result.proposedMultiplier,
      appliedMultiplier: result.appliedMultiplier,
      eligibilityStatus: result.eligibilityStatus,
      eligibilityReason: result.eligibilityReason,
      multiplierSource: result.multiplierSource,
      policyId: result.pricingPolicyId,
      policyVersion: result.pricingPolicyVersion,
      degraded: result.degraded,
      unmetDemand: result.unmetDemand,
      calculatedAt: result.calculatedAt.toISOString(),
      resolution,
    };

    await surgeCacheService.setCell(state);

    const gateway = getSocketGateway();
    if (!gateway) return;

    const payload = {
      h3CellId: result.h3CellId,
      categoryId: result.categoryId,
      cityId: result.cityId,
      appliedMultiplier: result.appliedMultiplier,
      eligibilityStatus: result.eligibilityStatus,
      calculatedAt: result.calculatedAt.toISOString(),
    };

    if (result.eligibilityStatus === 'DISABLED' && result.appliedMultiplier <= 1) {
      gateway.emitToRoom(SURGE_ROOMS.admin(), 'admin:pricing:surge:updated', payload);
      return;
    }

    gateway.emitToRoom(
      SURGE_ROOMS.cityCategory(result.cityId, result.categoryId),
      'pricing:surge:updated',
      payload,
    );
    gateway.emitToRoom(SURGE_ROOMS.admin(), 'admin:pricing:surge:updated', payload);
  }
}

export const surgePricingService = new SurgePricingService();

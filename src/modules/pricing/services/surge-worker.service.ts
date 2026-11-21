import { prisma } from '../../../config/database';
import { env } from '../../../config/env';
import { logger } from '../../../config/logger';
import { heatmapCacheService } from '../../heatmap/services/heatmap-cache.service';
import { getHeatmapConfig } from '../../heatmap/heatmap.config';
import { fareQuoteService } from './fare-quote.service';
import { surgeCacheService } from './surge-cache.service';
import { surgeEligibilityService } from './surge-eligibility.service';
import { pricingConfigurationService } from './pricing-configuration.service';
import { surgePricingService } from './surge-pricing.service';

/**
 * Background surge recalculation — consumes HeatMap cell metrics, never re-aggregates demand.
 */
export class SurgeWorkerService {
  async processDirtyCity(cityId: string): Promise<number> {
    if (!env().SURGE_PRICING_ENABLED) return 0;
    if (await surgeCacheService.isEmergencyDisabled()) return 0;

    const dirty = await surgeCacheService.popDirtyCells(cityId, 100);
    // Also sample recently updated heatmap cells when dirty set is empty.
    const keys =
      dirty.length > 0
        ? dirty
        : [];

    let processed = 0;
    for (const key of keys) {
      // key format: resolution:categoryId:h3CellId
      const [resolutionRaw, categoryId, h3CellId] = key.split(':');
      if (!resolutionRaw || !categoryId || !h3CellId) continue;
      const resolution = Number(resolutionRaw);
      const cell = await heatmapCacheService.getCell(resolution, categoryId, h3CellId);
      if (!cell) continue;

      const policy = await pricingConfigurationService.resolvePolicy({
        cityId,
        categoryId,
        h3CellId,
      });
      if (!policy) continue;

      const cached = await surgeCacheService.getCell(resolution, categoryId, h3CellId);
      const result = surgeEligibilityService.evaluate({
        demand: {
          h3CellId,
          cityId,
          categoryId,
          zoneId: policy.zoneId,
          activeDemand: cell.activeDemand,
          availableSupply: cell.availablePilots,
          smoothedActiveDemand: cell.activeDemand,
          smoothedAvailableSupply: cell.availablePilots,
          dataAgeSeconds: Math.max(
            0,
            Math.floor((Date.now() - new Date(cell.calculatedAt).getTime()) / 1000),
          ),
          calculatedAt: new Date(cell.calculatedAt),
          degraded: false,
        },
        policy,
        previousApplied: cached?.appliedMultiplier,
        previousSmoothedPressure: cached?.smoothedPressure,
      });

      await surgeCacheService.setCell({
        h3CellId,
        cityId,
        categoryId,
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
      });
      processed += 1;
    }

    return processed;
  }

  async persistRecentSnapshots(cityId: string): Promise<number> {
    const categories = await prisma.serviceCategory.findMany({
      where: { isActive: true },
      select: { id: true },
      take: 20,
    });
    const config = await getHeatmapConfig({ cityId });
    let written = 0;

    for (const category of categories) {
      // Pull a few high-pressure cells from recent heatmap snapshots as surge inputs.
      const recent = await prisma.heatmapCellSnapshot.findMany({
        where: {
          cityId,
          categoryId: category.id,
          calculatedAt: { gte: new Date(Date.now() - 5 * 60 * 1000) },
        },
        orderBy: { demandPressure: 'desc' },
        take: 25,
      });

      for (const row of recent) {
        const cached = await surgeCacheService.getCell(
          config.resolution,
          category.id,
          row.h3CellId,
        );
        if (!cached || cached.appliedMultiplier <= 1) continue;
        await surgePricingService.persistSnapshot({
          surgeEligible: cached.appliedMultiplier > 1,
          eligibilityStatus: cached.eligibilityStatus,
          eligibilityReason: cached.eligibilityReason,
          demandLevel: cached.activeDemand,
          supplyLevel: cached.availableSupply,
          demandPressure: cached.demandPressure,
          smoothedPressure: cached.smoothedPressure,
          proposedMultiplier: cached.proposedMultiplier,
          appliedMultiplier: cached.appliedMultiplier,
          multiplierSource: cached.multiplierSource,
          pricingPolicyId: cached.policyId,
          pricingPolicyVersion: cached.policyVersion,
          calculatedAt: new Date(cached.calculatedAt),
          degraded: cached.degraded,
          unmetDemand: cached.unmetDemand,
          h3CellId: cached.h3CellId,
          cityId: cached.cityId,
          categoryId: cached.categoryId,
        });
        written += 1;
      }
    }

    return written;
  }

  async expireQuotes(): Promise<number> {
    const n = await fareQuoteService.expireStaleQuotes();
    if (n > 0) logger.info({ expired: n }, 'Expired stale fare quotes');
    return n;
  }

  async activateScheduledPolicies(): Promise<number> {
    const now = new Date();
    const due = await prisma.surgePricingPolicy.findMany({
      where: {
        published: true,
        enabled: false,
        emergencyDisabled: false,
        effectiveFrom: { lte: now },
        OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: now } }],
      },
      take: 50,
    });

    let activated = 0;
    for (const policy of due) {
      // Policies scheduled for future enablement must be explicitly published+enabled by admin.
      // This job only expires policies past effectiveUntil.
      void policy;
    }

    const expired = await prisma.surgePricingPolicy.updateMany({
      where: {
        enabled: true,
        effectiveUntil: { lte: now },
      },
      data: { enabled: false },
    });
    activated = expired.count;
    return activated;
  }
}

export const surgeWorkerService = new SurgeWorkerService();

import {
  PricingAuditAction,
  type Prisma,
  type SurgePricingPolicy,
} from '@prisma/client';
import { prisma } from '../../../config/database';
import { AppError } from '../../../common/errors/AppError';
import {
  DEFAULT_SURGE_THRESHOLDS,
  DEFAULT_SURGEABLE_COMPONENTS,
} from '../surge.constants';
import { parseThresholds } from '../algorithms/surge-multiplier';
import type { SurgePolicyRuntime, SurgeThresholdBand } from '../surge.types';
import { surgeCacheService } from './surge-cache.service';

export interface CreateSurgePolicyInput {
  name: string;
  cityId: string;
  zoneId?: string | null;
  categoryId?: string | null;
  h3CellId?: string | null;
  enabled?: boolean;
  priority?: number;
  demandWindowSeconds?: number;
  minimumDemand?: number;
  minimumSupply?: number;
  maximumMultiplier?: number;
  entryPressure?: number;
  exitPressure?: number;
  smoothingAlpha?: number;
  neighbourRingK?: number;
  maxDataAgeSeconds?: number;
  unmetDemandMultiplier?: number;
  thresholds?: SurgeThresholdBand[];
  surgeableComponents?: string[];
  daysOfWeek?: number[];
  activeFromMinute?: number | null;
  activeToMinute?: number | null;
  effectiveFrom?: Date;
  effectiveUntil?: Date | null;
  published?: boolean;
}

export class PricingConfigurationService {
  toRuntime(policy: SurgePricingPolicy): SurgePolicyRuntime {
    return {
      id: policy.id,
      name: policy.name,
      cityId: policy.cityId,
      zoneId: policy.zoneId,
      categoryId: policy.categoryId,
      h3CellId: policy.h3CellId,
      enabled: policy.enabled,
      priority: policy.priority,
      demandWindowSeconds: policy.demandWindowSeconds,
      minimumDemand: policy.minimumDemand,
      minimumSupply: policy.minimumSupply,
      maximumMultiplier: Number(policy.maximumMultiplier),
      entryPressure: Number(policy.entryPressure),
      exitPressure: Number(policy.exitPressure),
      smoothingAlpha: Number(policy.smoothingAlpha),
      neighbourRingK: policy.neighbourRingK,
      maxDataAgeSeconds: policy.maxDataAgeSeconds,
      unmetDemandMultiplier: Number(policy.unmetDemandMultiplier),
      thresholds: parseThresholds(policy.thresholds),
      surgeableComponents: Array.isArray(policy.surgeableComponents)
        ? (policy.surgeableComponents as SurgePolicyRuntime['surgeableComponents'])
        : [...DEFAULT_SURGEABLE_COMPONENTS],
      daysOfWeek: policy.daysOfWeek ?? [],
      activeFromMinute: policy.activeFromMinute,
      activeToMinute: policy.activeToMinute,
      effectiveFrom: policy.effectiveFrom,
      effectiveUntil: policy.effectiveUntil,
      version: policy.version,
      published: policy.published,
      emergencyDisabled: policy.emergencyDisabled,
    };
  }

  /**
   * Precedence: highest priority among matching published policies.
   * Specificity tie-break: h3 > category > zone > city-wide.
   */
  async resolvePolicy(input: {
    cityId: string;
    zoneId?: string | null;
    categoryId?: string | null;
    h3CellId?: string | null;
    now?: Date;
  }): Promise<SurgePolicyRuntime | null> {
    const now = input.now ?? new Date();
    const policies = await prisma.surgePricingPolicy.findMany({
      where: {
        cityId: input.cityId,
        published: true,
        enabled: true,
        emergencyDisabled: false,
        effectiveFrom: { lte: now },
        OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: now } }],
        AND: [
          { OR: [{ zoneId: null }, ...(input.zoneId ? [{ zoneId: input.zoneId }] : [])] },
          {
            OR: [
              { categoryId: null },
              ...(input.categoryId ? [{ categoryId: input.categoryId }] : []),
            ],
          },
          {
            OR: [
              { h3CellId: null },
              ...(input.h3CellId ? [{ h3CellId: input.h3CellId }] : []),
            ],
          },
        ],
      },
      orderBy: [{ priority: 'desc' }, { version: 'desc' }],
    });

    if (!policies.length) return null;

    const scored = policies
      .map((p) => ({
        policy: p,
        specificity:
          (p.h3CellId ? 8 : 0) +
          (p.categoryId ? 4 : 0) +
          (p.zoneId ? 2 : 0) +
          1,
      }))
      .sort((a, b) => {
        if (b.policy.priority !== a.policy.priority) {
          return b.policy.priority - a.policy.priority;
        }
        return b.specificity - a.specificity;
      });

    return this.toRuntime(scored[0]!.policy);
  }

  async list(filters?: { cityId?: string; enabled?: boolean }): Promise<SurgePricingPolicy[]> {
    return prisma.surgePricingPolicy.findMany({
      where: {
        ...(filters?.cityId ? { cityId: filters.cityId } : {}),
        ...(filters?.enabled !== undefined ? { enabled: filters.enabled } : {}),
      },
      orderBy: [{ cityId: 'asc' }, { priority: 'desc' }, { updatedAt: 'desc' }],
    });
  }

  async getById(id: string): Promise<SurgePricingPolicy> {
    const policy = await prisma.surgePricingPolicy.findUnique({ where: { id } });
    if (!policy) throw AppError.notFound('Surge pricing policy not found');
    return policy;
  }

  async create(adminId: string, input: CreateSurgePolicyInput): Promise<SurgePricingPolicy> {
    this.assertThresholds(input.thresholds ?? [...DEFAULT_SURGE_THRESHOLDS]);
    if (
      input.entryPressure != null &&
      input.exitPressure != null &&
      input.exitPressure >= input.entryPressure
    ) {
      throw AppError.badRequest('exitPressure must be less than entryPressure');
    }

    const policy = await prisma.surgePricingPolicy.create({
      data: {
        name: input.name,
        cityId: input.cityId,
        zoneId: input.zoneId ?? null,
        categoryId: input.categoryId ?? null,
        h3CellId: input.h3CellId ?? null,
        enabled: input.enabled ?? false,
        priority: input.priority ?? 100,
        demandWindowSeconds: input.demandWindowSeconds ?? 300,
        minimumDemand: input.minimumDemand ?? 2,
        minimumSupply: input.minimumSupply ?? 0,
        maximumMultiplier: input.maximumMultiplier ?? 1.5,
        entryPressure: input.entryPressure ?? 0.5,
        exitPressure: input.exitPressure ?? 0.35,
        smoothingAlpha: input.smoothingAlpha ?? 0.35,
        neighbourRingK: input.neighbourRingK ?? 1,
        maxDataAgeSeconds: input.maxDataAgeSeconds ?? 90,
        unmetDemandMultiplier: input.unmetDemandMultiplier ?? 1.25,
        thresholds: (input.thresholds ?? [...DEFAULT_SURGE_THRESHOLDS]) as Prisma.InputJsonValue,
        surgeableComponents: (input.surgeableComponents ?? [
          ...DEFAULT_SURGEABLE_COMPONENTS,
        ]) as Prisma.InputJsonValue,
        daysOfWeek: input.daysOfWeek ?? [],
        activeFromMinute: input.activeFromMinute ?? null,
        activeToMinute: input.activeToMinute ?? null,
        effectiveFrom: input.effectiveFrom ?? new Date(),
        effectiveUntil: input.effectiveUntil ?? null,
        published: input.published ?? false,
        createdByAdminId: adminId,
      },
    });

    await this.audit(adminId, policy.id, 'CREATED', null, policy);
    await surgeCacheService.bumpPolicyVersion(policy.cityId);
    return policy;
  }

  async update(
    adminId: string,
    policyId: string,
    patch: Partial<CreateSurgePolicyInput> & { emergencyDisabled?: boolean },
  ): Promise<SurgePricingPolicy> {
    const before = await this.getById(policyId);
    if (patch.thresholds) this.assertThresholds(patch.thresholds);
    if (
      (patch.entryPressure ?? Number(before.entryPressure)) <=
      (patch.exitPressure ?? Number(before.exitPressure))
    ) {
      // only validate when either side changes into invalid range
      const entry = patch.entryPressure ?? Number(before.entryPressure);
      const exit = patch.exitPressure ?? Number(before.exitPressure);
      if (exit >= entry) {
        throw AppError.badRequest('exitPressure must be less than entryPressure');
      }
    }

    const policy = await prisma.surgePricingPolicy.update({
      where: { id: policyId },
      data: {
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.cityId !== undefined ? { cityId: patch.cityId } : {}),
        ...(patch.zoneId !== undefined ? { zoneId: patch.zoneId } : {}),
        ...(patch.categoryId !== undefined ? { categoryId: patch.categoryId } : {}),
        ...(patch.h3CellId !== undefined ? { h3CellId: patch.h3CellId } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
        ...(patch.demandWindowSeconds !== undefined
          ? { demandWindowSeconds: patch.demandWindowSeconds }
          : {}),
        ...(patch.minimumDemand !== undefined ? { minimumDemand: patch.minimumDemand } : {}),
        ...(patch.minimumSupply !== undefined ? { minimumSupply: patch.minimumSupply } : {}),
        ...(patch.maximumMultiplier !== undefined
          ? { maximumMultiplier: patch.maximumMultiplier }
          : {}),
        ...(patch.entryPressure !== undefined ? { entryPressure: patch.entryPressure } : {}),
        ...(patch.exitPressure !== undefined ? { exitPressure: patch.exitPressure } : {}),
        ...(patch.smoothingAlpha !== undefined ? { smoothingAlpha: patch.smoothingAlpha } : {}),
        ...(patch.neighbourRingK !== undefined ? { neighbourRingK: patch.neighbourRingK } : {}),
        ...(patch.maxDataAgeSeconds !== undefined
          ? { maxDataAgeSeconds: patch.maxDataAgeSeconds }
          : {}),
        ...(patch.unmetDemandMultiplier !== undefined
          ? { unmetDemandMultiplier: patch.unmetDemandMultiplier }
          : {}),
        ...(patch.thresholds !== undefined
          ? { thresholds: patch.thresholds as unknown as Prisma.InputJsonValue }
          : {}),
        ...(patch.surgeableComponents !== undefined
          ? { surgeableComponents: patch.surgeableComponents as unknown as Prisma.InputJsonValue }
          : {}),
        ...(patch.daysOfWeek !== undefined ? { daysOfWeek: patch.daysOfWeek } : {}),
        ...(patch.activeFromMinute !== undefined
          ? { activeFromMinute: patch.activeFromMinute }
          : {}),
        ...(patch.activeToMinute !== undefined ? { activeToMinute: patch.activeToMinute } : {}),
        ...(patch.effectiveFrom !== undefined ? { effectiveFrom: patch.effectiveFrom } : {}),
        ...(patch.effectiveUntil !== undefined ? { effectiveUntil: patch.effectiveUntil } : {}),
        ...(patch.published !== undefined ? { published: patch.published } : {}),
        ...(patch.emergencyDisabled !== undefined
          ? { emergencyDisabled: patch.emergencyDisabled }
          : {}),
        version: { increment: 1 },
      },
    });

    await this.audit(adminId, policy.id, 'UPDATED', before, policy);
    await surgeCacheService.bumpPolicyVersion(policy.cityId);
    return policy;
  }

  async setEnabled(adminId: string, policyId: string, enabled: boolean): Promise<SurgePricingPolicy> {
    const before = await this.getById(policyId);
    const policy = await prisma.surgePricingPolicy.update({
      where: { id: policyId },
      data: { enabled, version: { increment: 1 } },
    });
    await this.audit(adminId, policyId, enabled ? 'ENABLED' : 'DISABLED', before, policy);
    await surgeCacheService.bumpPolicyVersion(policy.cityId);
    return policy;
  }

  async publish(adminId: string, policyId: string): Promise<SurgePricingPolicy> {
    const before = await this.getById(policyId);
    const policy = await prisma.surgePricingPolicy.update({
      where: { id: policyId },
      data: {
        published: true,
        enabled: true,
        approvedByAdminId: adminId,
        version: { increment: 1 },
      },
    });
    await this.audit(adminId, policyId, 'PUBLISHED', before, policy);
    await this.audit(adminId, policyId, 'APPROVED', before, policy);
    await surgeCacheService.bumpPolicyVersion(policy.cityId);
    return policy;
  }

  async emergencyDisable(
    adminId: string,
    reason?: string,
    scope?: { cityId?: string | null; zoneId?: string | null },
  ): Promise<{ scope: 'global' | 'city' | 'zone'; cityId?: string; zoneId?: string }> {
    const where = scope?.zoneId
      ? { zoneId: scope.zoneId }
      : scope?.cityId
        ? { cityId: scope.cityId }
        : {};
    await prisma.surgePricingPolicy.updateMany({
      where,
      data: { emergencyDisabled: true },
    });
    await surgeCacheService.setEmergencyDisabled(true, scope);
    const resolved = {
      scope: (scope?.zoneId ? 'zone' : scope?.cityId ? 'city' : 'global') as
        | 'global'
        | 'city'
        | 'zone',
      cityId: scope?.cityId ?? undefined,
      zoneId: scope?.zoneId ?? undefined,
    };
    await this.audit(adminId, null, 'EMERGENCY_DISABLED', null, {
      reason: reason ?? 'emergency',
      ...resolved,
    });
    return resolved;
  }

  async emergencyEnable(
    adminId: string,
    scope?: { cityId?: string | null; zoneId?: string | null },
  ): Promise<{ scope: 'global' | 'city' | 'zone'; cityId?: string; zoneId?: string }> {
    const where = scope?.zoneId
      ? { zoneId: scope.zoneId }
      : scope?.cityId
        ? { cityId: scope.cityId }
        : {};
    await prisma.surgePricingPolicy.updateMany({
      where,
      data: { emergencyDisabled: false },
    });
    await surgeCacheService.setEmergencyDisabled(false, scope);
    const resolved = {
      scope: (scope?.zoneId ? 'zone' : scope?.cityId ? 'city' : 'global') as
        | 'global'
        | 'city'
        | 'zone',
      cityId: scope?.cityId ?? undefined,
      zoneId: scope?.zoneId ?? undefined,
    };
    await this.audit(adminId, null, 'ENABLED', { emergencyDisabled: true, ...resolved }, {
      emergencyDisabled: false,
      ...resolved,
    });
    return resolved;
  }

  async listAudits(policyId?: string, limit = 50) {
    return prisma.pricingAuditLog.findMany({
      where: policyId ? { policyId } : undefined,
      orderBy: { createdAt: 'desc' },
      take: Math.min(200, Math.max(1, limit)),
    });
  }

  async recordPreview(adminId: string, policyId: string, preview: unknown): Promise<void> {
    await this.audit(adminId, policyId, 'PREVIEWED', null, preview);
  }

  private assertThresholds(thresholds: SurgeThresholdBand[]): void {
    if (!thresholds.length) throw AppError.badRequest('At least one threshold band required');
    for (const band of thresholds) {
      if (band.multiplier < 1) {
        throw AppError.badRequest('Multiplier must be >= 1.0');
      }
      if (band.maxPressure !== null && band.maxPressure <= band.minPressure) {
        throw AppError.badRequest('maxPressure must be greater than minPressure');
      }
    }
  }

  private async audit(
    actorId: string,
    policyId: string | null,
    action: PricingAuditAction,
    previousValue: unknown,
    newValue: unknown,
    reason?: string,
  ): Promise<void> {
    await prisma.pricingAuditLog.create({
      data: {
        actorId,
        policyId: policyId ?? undefined,
        action,
        previousValue: previousValue as Prisma.InputJsonValue,
        newValue: newValue as Prisma.InputJsonValue,
        reason,
      },
    });
  }
}

export const pricingConfigurationService = new PricingConfigurationService();

import type { SurgeEligibilityStatus } from '@prisma/client';
import type { DemandSupplyInput, SurgeEligibilityResult, SurgePolicyRuntime } from '../surge.types';
import {
  applyEma,
  applyHysteresis,
  calculateDemandPressure,
  clampMultiplier,
  isPolicyEffective,
  isWithinActiveHours,
  mapPressureToMultiplier,
  round4,
} from '../algorithms/surge-multiplier';

export class SurgeEligibilityService {
  evaluate(input: {
    demand: DemandSupplyInput;
    policy: SurgePolicyRuntime | null;
    previousApplied?: number;
    previousSmoothedPressure?: number;
    manualMultiplier?: number;
    manualOverride?: boolean;
    forceZeroSurge?: boolean;
    now?: Date;
  }): SurgeEligibilityResult {
    const now = input.now ?? new Date();
    const base = {
      demandLevel: input.demand.activeDemand,
      supplyLevel: input.demand.availableSupply,
      h3CellId: input.demand.h3CellId,
      cityId: input.demand.cityId,
      categoryId: input.demand.categoryId,
      calculatedAt: now,
      zeroSurgeForced: Boolean(input.forceZeroSurge),
    };

    if (input.forceZeroSurge) {
      return {
        ...base,
        surgeEligible: false,
        eligibilityStatus: 'EXCLUDED',
        eligibilityReason: 'She Mode zero-surge guarantee',
        demandPressure: 0,
        smoothedPressure: 0,
        proposedMultiplier: 1,
        appliedMultiplier: 1,
        multiplierSource: 'NONE',
        pricingPolicyId: input.policy?.id ?? null,
        pricingPolicyVersion: input.policy?.version ?? null,
        degraded: false,
        unmetDemand: false,
      };
    }

    if (input.manualOverride && input.manualMultiplier && input.manualMultiplier > 1) {
      const applied = clampMultiplier(input.manualMultiplier, input.manualMultiplier);
      return {
        ...base,
        surgeEligible: true,
        eligibilityStatus: 'ELIGIBLE',
        eligibilityReason: 'Manual zone surge override active',
        demandPressure: 0,
        smoothedPressure: 0,
        proposedMultiplier: applied,
        appliedMultiplier: applied,
        multiplierSource: 'MANUAL',
        pricingPolicyId: null,
        pricingPolicyVersion: null,
        degraded: false,
        unmetDemand: false,
      };
    }

    if (!input.policy) {
      return this.ineligible(base, 'DISABLED', 'No published surge pricing policy matched', 1, 'NONE');
    }

    const policy = input.policy;

    if (policy.emergencyDisabled || !policy.enabled || !policy.published) {
      return this.ineligible(
        base,
        'DISABLED',
        policy.emergencyDisabled
          ? 'Surge emergency-disabled'
          : !policy.published
            ? 'Surge policy not published'
            : 'Surge policy disabled',
        1,
        'NONE',
        policy,
      );
    }

    if (!isPolicyEffective(now, policy.effectiveFrom, policy.effectiveUntil)) {
      return this.ineligible(base, 'DISABLED', 'Surge policy outside effective period', 1, 'NONE', policy);
    }

    if (
      !isWithinActiveHours(now, policy.daysOfWeek, policy.activeFromMinute, policy.activeToMinute)
    ) {
      return this.ineligible(base, 'DISABLED', 'Outside allowed surge pricing hours', 1, 'NONE', policy);
    }

    if (input.demand.degraded || input.demand.dataAgeSeconds > policy.maxDataAgeSeconds) {
      return {
        ...base,
        surgeEligible: false,
        eligibilityStatus: 'DEGRADED',
        eligibilityReason:
          input.demand.degradeReason ??
          `Demand/supply data stale (${input.demand.dataAgeSeconds}s > ${policy.maxDataAgeSeconds}s)`,
        demandPressure: 0,
        smoothedPressure: 0,
        proposedMultiplier: 1,
        appliedMultiplier: 1,
        multiplierSource: 'FALLBACK',
        pricingPolicyId: policy.id,
        pricingPolicyVersion: policy.version,
        degraded: true,
        unmetDemand: false,
      };
    }

    const demandForPressure = input.demand.smoothedActiveDemand;
    const supplyForPressure = input.demand.smoothedAvailableSupply;
    const unmetDemand = demandForPressure > 0 && supplyForPressure === 0;
    const rawPressure = calculateDemandPressure(demandForPressure, supplyForPressure);
    const smoothedPressure = round4(
      applyEma(rawPressure, input.previousSmoothedPressure, policy.smoothingAlpha),
    );

    if (input.demand.activeDemand < policy.minimumDemand && !unmetDemand) {
      return this.ineligible(
        {
          ...base,
          demandPressure: round4(rawPressure),
          smoothedPressure,
        },
        'INELIGIBLE',
        `Active demand ${input.demand.activeDemand} below minimum ${policy.minimumDemand}`,
        1,
        'NONE',
        policy,
      );
    }

    let proposed = mapPressureToMultiplier(
      smoothedPressure,
      policy.thresholds,
      Number(policy.maximumMultiplier),
    );

    if (unmetDemand) {
      proposed = clampMultiplier(
        Number(policy.unmetDemandMultiplier),
        Number(policy.maximumMultiplier),
      );
    }

    const applied = applyHysteresis({
      proposedMultiplier: proposed,
      previousApplied: input.previousApplied,
      smoothedPressure,
      entryPressure: Number(policy.entryPressure),
      exitPressure: Number(policy.exitPressure),
    });

    const eligibilityStatus: SurgeEligibilityStatus = unmetDemand
      ? 'UNMET_DEMAND'
      : applied > 1
        ? 'ELIGIBLE'
        : 'INELIGIBLE';

    return {
      ...base,
      surgeEligible: applied > 1,
      eligibilityStatus,
      eligibilityReason: unmetDemand
        ? 'Unmet demand — capped multiplier applied'
        : applied > 1
          ? 'Demand pressure exceeds surge entry threshold'
          : 'Demand pressure below surge entry threshold',
      demandPressure: round4(rawPressure),
      smoothedPressure,
      proposedMultiplier: proposed,
      appliedMultiplier: applied,
      multiplierSource: applied > 1 ? 'DEMAND' : 'NONE',
      pricingPolicyId: policy.id,
      pricingPolicyVersion: policy.version,
      degraded: false,
      unmetDemand,
    };
  }

  private ineligible(
    base: Pick<
      SurgeEligibilityResult,
      | 'demandLevel'
      | 'supplyLevel'
      | 'h3CellId'
      | 'cityId'
      | 'categoryId'
      | 'calculatedAt'
      | 'zeroSurgeForced'
    > &
      Partial<Pick<SurgeEligibilityResult, 'demandPressure' | 'smoothedPressure'>>,
    status: SurgeEligibilityStatus,
    reason: string,
    multiplier: number,
    source: SurgeEligibilityResult['multiplierSource'],
    policy?: SurgePolicyRuntime,
  ): SurgeEligibilityResult {
    return {
      demandLevel: base.demandLevel,
      supplyLevel: base.supplyLevel,
      h3CellId: base.h3CellId,
      cityId: base.cityId,
      categoryId: base.categoryId,
      calculatedAt: base.calculatedAt,
      zeroSurgeForced: base.zeroSurgeForced,
      surgeEligible: false,
      eligibilityStatus: status,
      eligibilityReason: reason,
      demandPressure: base.demandPressure ?? 0,
      smoothedPressure: base.smoothedPressure ?? 0,
      proposedMultiplier: multiplier,
      appliedMultiplier: multiplier,
      multiplierSource: source,
      pricingPolicyId: policy?.id ?? null,
      pricingPolicyVersion: policy?.version ?? null,
      degraded: status === 'DEGRADED',
      unmetDemand: false,
    };
  }
}

export const surgeEligibilityService = new SurgeEligibilityService();

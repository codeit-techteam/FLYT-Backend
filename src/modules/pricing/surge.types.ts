import type {
  SurgeEligibilityStatus,
  SurgeMultiplierSource,
} from '@prisma/client';

export interface SurgeThresholdBand {
  minPressure: number;
  /** null = open-ended upper bound */
  maxPressure: number | null;
  multiplier: number;
}

export type SurgeableComponent =
  | 'baseFare'
  | 'distanceCharge'
  | 'timeCharge'
  | 'waitingCharge'
  | 'extras';

export interface SurgePolicyRuntime {
  id: string;
  name: string;
  cityId: string;
  zoneId: string | null;
  categoryId: string | null;
  h3CellId: string | null;
  enabled: boolean;
  priority: number;
  demandWindowSeconds: number;
  minimumDemand: number;
  minimumSupply: number;
  maximumMultiplier: number;
  entryPressure: number;
  exitPressure: number;
  smoothingAlpha: number;
  neighbourRingK: number;
  maxDataAgeSeconds: number;
  unmetDemandMultiplier: number;
  thresholds: SurgeThresholdBand[];
  surgeableComponents: SurgeableComponent[];
  daysOfWeek: number[];
  activeFromMinute: number | null;
  activeToMinute: number | null;
  effectiveFrom: Date;
  effectiveUntil: Date | null;
  version: number;
  published: boolean;
  emergencyDisabled: boolean;
}

export interface DemandSupplyInput {
  h3CellId: string;
  cityId: string;
  categoryId: string;
  zoneId: string | null;
  activeDemand: number;
  availableSupply: number;
  /** Neighbour-smoothed demand/supply when spatial smoothing is enabled. */
  smoothedActiveDemand: number;
  smoothedAvailableSupply: number;
  dataAgeSeconds: number;
  calculatedAt: Date;
  degraded: boolean;
  degradeReason?: string;
}

export interface SurgeEligibilityResult {
  surgeEligible: boolean;
  eligibilityStatus: SurgeEligibilityStatus;
  eligibilityReason: string;
  demandLevel: number;
  supplyLevel: number;
  demandPressure: number;
  smoothedPressure: number;
  proposedMultiplier: number;
  appliedMultiplier: number;
  multiplierSource: SurgeMultiplierSource;
  pricingPolicyId: string | null;
  pricingPolicyVersion: number | null;
  calculatedAt: Date;
  degraded: boolean;
  unmetDemand: boolean;
  h3CellId: string;
  cityId: string;
  categoryId: string;
  zeroSurgeForced?: boolean;
}

export interface SurgeResolveInput {
  pickup: { lat: number; lng: number };
  categoryId: string;
  zoneId: string | null;
  cityId?: string;
  /** She Mode forces multiplier 1.0 after resolution. */
  forceZeroSurge?: boolean;
  now?: Date;
}

export interface CachedSurgeCellState {
  h3CellId: string;
  cityId: string;
  categoryId: string;
  activeDemand: number;
  availableSupply: number;
  demandPressure: number;
  smoothedPressure: number;
  proposedMultiplier: number;
  appliedMultiplier: number;
  eligibilityStatus: SurgeEligibilityStatus;
  eligibilityReason: string;
  multiplierSource: SurgeMultiplierSource;
  policyId: string | null;
  policyVersion: number | null;
  degraded: boolean;
  unmetDemand: boolean;
  calculatedAt: string;
  resolution: number;
}

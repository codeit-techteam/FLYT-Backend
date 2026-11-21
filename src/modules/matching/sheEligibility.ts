import type { AvailabilityStatus, DocumentStatus, ExperienceMode, Gender, PilotStatus } from '@prisma/client';

/** Structured reasons a Pilot was excluded from She Mode matching/acceptance. */
export type SheExclusionReason =
  | 'GENDER_INELIGIBLE'
  | 'MODE_INELIGIBLE'
  | 'PILOT_NOT_VERIFIED'
  | 'PILOT_NOT_APPROVED'
  | 'PILOT_SUSPENDED'
  | 'PILOT_INACTIVE'
  | 'PILOT_OFFLINE'
  | 'SHE_FLAG_MISSING'
  | 'ACTIVE_RIDE'
  | 'ACTIVE_OFFER'
  | 'STALE_LOCATION'
  | 'WRONG_CATEGORY'
  | 'OUTSIDE_SERVICE_AREA';

export interface SheEligibilityInput {
  gender: Gender;
  /** Backend-authoritative admin/verification flag — never trust client gender alone. */
  sheEligible: boolean;
  status: PilotStatus;
  verificationStatus?: DocumentStatus | null;
  availabilityStatus?: AvailabilityStatus | null;
  hasActiveRide?: boolean;
  hasPendingOffer?: boolean;
}

export interface SheEligibilityResult {
  eligible: boolean;
  reason: SheExclusionReason | null;
}

/**
 * Hard eligibility for She Mode rides.
 * Gender self-declaration alone is insufficient — `sheEligible` must be set by
 * admin/verification workflow (or a development seed that mirrors that workflow).
 */
export function evaluateShePilotEligibility(input: SheEligibilityInput): SheEligibilityResult {
  if (input.status === 'SUSPENDED') {
    return { eligible: false, reason: 'PILOT_SUSPENDED' };
  }
  if (input.status === 'REJECTED' || input.status === 'INACTIVE') {
    return { eligible: false, reason: 'PILOT_INACTIVE' };
  }
  if (input.status !== 'ACTIVE') {
    return { eligible: false, reason: 'PILOT_NOT_APPROVED' };
  }
  if (input.verificationStatus !== 'APPROVED') {
    return { eligible: false, reason: 'PILOT_NOT_VERIFIED' };
  }
  if (input.gender !== 'FEMALE') {
    return { eligible: false, reason: 'GENDER_INELIGIBLE' };
  }
  if (!input.sheEligible) {
    return { eligible: false, reason: 'SHE_FLAG_MISSING' };
  }
  if (input.availabilityStatus != null && input.availabilityStatus !== 'ONLINE') {
    return { eligible: false, reason: 'PILOT_OFFLINE' };
  }
  if (input.hasActiveRide) {
    return { eligible: false, reason: 'ACTIVE_RIDE' };
  }
  if (input.hasPendingOffer) {
    return { eligible: false, reason: 'ACTIVE_OFFER' };
  }
  return { eligible: true, reason: null };
}

/** Whether a ride's persisted mode requires She Mode hard filters. */
export function rideRequiresSheEligiblePilot(mode: ExperienceMode | string): boolean {
  return String(mode).toUpperCase() === 'SHE';
}

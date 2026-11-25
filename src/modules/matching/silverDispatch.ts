import type { ExperienceMode } from '@prisma/client';
import { env } from '../../config/env';

/** Whether the persisted ride mode is Silver (senior rider). */
export function rideIsSilverMode(mode: ExperienceMode | string): boolean {
  return String(mode).toUpperCase() === 'SILVER';
}

export interface MatchingWeights {
  eta: number;
  distance: number;
  eligibility: number;
  availability: number;
  quality: number;
  freshness: number;
}

/**
 * Standard / She use the global matching weights.
 * Silver uses ETA-first weights for senior pickup priority.
 * Hard eligibility filters are applied before these scores.
 */
export function matchingWeightsForMode(mode: ExperienceMode | string): MatchingWeights {
  const e = env();
  if (rideIsSilverMode(mode)) {
    return {
      eta: e.SILVER_MATCHING_WEIGHT_ETA,
      distance: e.SILVER_MATCHING_WEIGHT_DISTANCE,
      eligibility: 0,
      availability: e.SILVER_MATCHING_WEIGHT_AVAILABILITY,
      quality: e.SILVER_MATCHING_WEIGHT_QUALITY,
      freshness: e.SILVER_MATCHING_WEIGHT_FRESHNESS,
    };
  }
  return {
    eta: e.MATCHING_WEIGHT_ETA,
    distance: e.MATCHING_WEIGHT_DISTANCE,
    eligibility: e.MATCHING_WEIGHT_ELIGIBILITY,
    availability: e.MATCHING_WEIGHT_AVAILABILITY,
    quality: e.MATCHING_WEIGHT_QUALITY,
    freshness: e.MATCHING_WEIGHT_FRESHNESS,
  };
}

export function matchingRadiusMetersForMode(mode: ExperienceMode | string): number {
  const base = env().MATCHING_RADIUS_METERS;
  if (!rideIsSilverMode(mode)) return base;
  return Math.round(base * env().SILVER_MATCHING_RADIUS_MULTIPLIER);
}

export function dispatchMaxRetriesForMode(mode: ExperienceMode | string): number {
  const base = env().DISPATCH_MAX_RETRIES;
  if (!rideIsSilverMode(mode)) return base;
  return base + env().SILVER_DISPATCH_RETRY_BONUS;
}

export function searchTimeoutSecondsForMode(mode: ExperienceMode | string): number {
  const base = env().DISPATCH_SEARCH_TIMEOUT_SECONDS;
  if (!rideIsSilverMode(mode)) return base;
  return base + env().SILVER_SEARCH_TIMEOUT_BONUS_SECONDS;
}

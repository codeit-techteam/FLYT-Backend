export interface EtaRanked {
  etaSeconds: number;
  distanceM: number;
  ratingAvg: number;
}

/** How many nearby pilots receive a traffic-aware ETA before dispatch. */
export const ETA_SHORTLIST = 8;

/**
 * Dispatch order is pickup ETA, then distance, then reliability.
 * Eligibility is a hard filter applied before this ranking.
 */
export function rankByPickupEta<T extends EtaRanked>(candidates: readonly T[]): T[] {
  return [...candidates].sort((a, b) => {
    if (a.etaSeconds !== b.etaSeconds) return a.etaSeconds - b.etaSeconds;
    if (a.distanceM !== b.distanceM) return a.distanceM - b.distanceM;
    return b.ratingAvg - a.ratingAvg;
  });
}

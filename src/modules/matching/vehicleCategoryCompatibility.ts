/**
 * Maps a requested service vehicle category to pilot vehicle categories that may fulfill it.
 *
 * Product rule (aligned with Pilot onboarding "FLYT Cab" = mini/sedan/SUV umbrella):
 * - Exact match always eligible
 * - Generic CAB can fulfill MINI / SEDAN / SUV / CAB requests
 * - Specific car types (MINI/SEDAN/SUV) can also fulfill generic CAB_STANDARD
 * - BIKE and AUTO stay exact-only
 */
const REQUEST_TO_PILOT_CODES: Record<string, readonly string[]> = {
  BIKE: ['BIKE'],
  AUTO: ['AUTO'],
  MINI: ['MINI', 'CAB'],
  SEDAN: ['SEDAN', 'CAB'],
  SUV: ['SUV', 'CAB'],
  CAB: ['CAB', 'MINI', 'SEDAN', 'SUV'],
};

/** Codes a pilot vehicle of `pilotCode` may serve when a customer requests that code. */
export function compatiblePilotCodesForRequest(requestCode: string): string[] {
  const key = requestCode.trim().toUpperCase();
  const mapped = REQUEST_TO_PILOT_CODES[key];
  if (mapped) return [...mapped];
  return [key];
}

export function isPilotCategoryCompatible(requestCode: string, pilotCode: string): boolean {
  const allowed = compatiblePilotCodesForRequest(requestCode);
  return allowed.includes(pilotCode.trim().toUpperCase());
}

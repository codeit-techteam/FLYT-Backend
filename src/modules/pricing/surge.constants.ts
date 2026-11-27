/** Redis key prefix for surge pricing cache (separate from heatmap keys). */
export const SURGE_REDIS_PREFIX = 'pricing:surge';

export const SURGE_KEYS = {
  cell: (resolution: number, categoryId: string, h3CellId: string) =>
    `${SURGE_REDIS_PREFIX}:cell:${resolution}:${categoryId}:${h3CellId}`,
  policyVersion: (cityId: string) => `${SURGE_REDIS_PREFIX}:policy_version:${cityId}`,
  emergencyDisable: () => `${SURGE_REDIS_PREFIX}:emergency_disabled`,
  emergencyDisableCity: (cityId: string) =>
    `${SURGE_REDIS_PREFIX}:emergency_disabled:city:${cityId}`,
  emergencyDisableZone: (zoneId: string) =>
    `${SURGE_REDIS_PREFIX}:emergency_disabled:zone:${zoneId}`,
  cityDirty: (cityId: string) => `${SURGE_REDIS_PREFIX}:city:${cityId}:dirty`,
} as const;

export const SURGE_ROOMS = {
  city: (cityId: string) => `pricing:surge:city:${cityId}`,
  cityCategory: (cityId: string, categoryId: string) =>
    `pricing:surge:city:${cityId}:category:${categoryId}`,
  admin: () => 'admin:pricing:surge',
} as const;

/** Illustrative default bands — stored in DB; never hard-coded for production decisions. */
export const DEFAULT_SURGE_THRESHOLDS = [
  { minPressure: 0, maxPressure: 0.5, multiplier: 1.0 },
  { minPressure: 0.5, maxPressure: 1.0, multiplier: 1.05 },
  { minPressure: 1.0, maxPressure: 1.5, multiplier: 1.1 },
  { minPressure: 1.5, maxPressure: 2.0, multiplier: 1.25 },
  { minPressure: 2.0, maxPressure: 3.0, multiplier: 1.4 },
  { minPressure: 3.0, maxPressure: null, multiplier: 1.5 },
] as const;

export const DEFAULT_SURGEABLE_COMPONENTS = [
  'baseFare',
  'distanceCharge',
  'timeCharge',
  'waitingCharge',
  'extras',
] as const;

export const SURGE_DEFAULT_CITY_ID = 'hyderabad';

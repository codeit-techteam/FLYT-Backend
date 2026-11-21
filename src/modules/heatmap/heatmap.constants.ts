/** Default production H3 resolution for FLYT city heatmaps (~0.74 km² cells). */
export const HEATMAP_DEFAULT_RESOLUTION = 8;

/** Supported resolutions — 8 for city ops, 9 for finer neighbourhood detail. */
export const HEATMAP_SUPPORTED_RESOLUTIONS = [8, 9] as const;

export const HEATMAP_DEFAULT_CITY_ID = 'hyderabad';

export const HEATMAP_REDIS_PREFIX = 'heatmap';

export const HEATMAP_KEYS = {
  cell: (resolution: number, categoryId: string, h3CellId: string) =>
    `${HEATMAP_REDIS_PREFIX}:cell:${resolution}:${categoryId}:${h3CellId}`,
  demandSet: (resolution: number, categoryId: string, h3CellId: string) =>
    `${HEATMAP_REDIS_PREFIX}:demand:${resolution}:${categoryId}:${h3CellId}`,
  supplySet: (resolution: number, categoryId: string, h3CellId: string) =>
    `${HEATMAP_REDIS_PREFIX}:supply:${resolution}:${categoryId}:${h3CellId}`,
  pilotCell: (pilotId: string) => `${HEATMAP_REDIS_PREFIX}:pilot:${pilotId}:cell`,
  rideCell: (rideId: string) => `${HEATMAP_REDIS_PREFIX}:ride:${rideId}:cell`,
  cityUpdatedAt: (cityId: string) => `${HEATMAP_REDIS_PREFIX}:city:${cityId}:updated_at`,
  cityDirty: (cityId: string) => `${HEATMAP_REDIS_PREFIX}:city:${cityId}:dirty`,
  zoneCells: (zoneId: string) => `${HEATMAP_REDIS_PREFIX}:zone:${zoneId}:cells`,
  smoothed: (resolution: number, categoryId: string, h3CellId: string) =>
    `${HEATMAP_REDIS_PREFIX}:smoothed:${resolution}:${categoryId}:${h3CellId}`,
  metrics: () => `${HEATMAP_REDIS_PREFIX}:metrics`,
} as const;

export const HEATMAP_ROOMS = {
  cityCategory: (cityId: string, categoryId: string) =>
    `heatmap:city:${cityId}:category:${categoryId}`,
  city: (cityId: string) => `heatmap:city:${cityId}`,
  admin: () => 'admin:heatmap',
  zone: (zoneId: string) => `heatmap:zone:${zoneId}`,
} as const;

export const HEATMAP_COLOR_LABELS: Record<string, string> = {
  GREY: 'Insufficient data',
  GREEN: 'Low demand',
  YELLOW: 'Moderate demand',
  ORANGE: 'High demand',
  RED: 'Very high demand',
};

/** Cap for unmet demand (zero pilots, demand > 0) so we never emit Infinity/NaN. */
export const HEATMAP_MAX_ZERO_SUPPLY_PRESSURE = 10;

/** Soft stale signal for clients after this many seconds without updates. */
export const HEATMAP_CLIENT_STALE_SECONDS = 90;

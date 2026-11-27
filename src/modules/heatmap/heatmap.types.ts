export type HeatmapColor = 'GREY' | 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED';

export type HeatmapIntensityBand = HeatmapColor;

export interface HeatmapLatLng {
  latitude: number;
  longitude: number;
}

export interface HeatmapBounds {
  northEast: HeatmapLatLng;
  southWest: HeatmapLatLng;
}

export interface HeatmapCellMetrics {
  h3CellId: string;
  activeDemand: number;
  availablePilots: number;
  demandPressure: number;
  smoothedPressure: number;
  intensity: HeatmapIntensityBand;
  color: HeatmapColor;
  unmetDemand: boolean;
  calculatedAt: string;
  dataFreshnessSeconds: number;
}

export interface HeatmapCellPayload extends HeatmapCellMetrics {
  center: HeatmapLatLng;
  /** Closed WGS84 ring for polygon overlay. */
  vertices: HeatmapLatLng[];
  categoryId: string;
  resolution: number;
}

export interface HeatmapAppliedConfig {
  resolution: number;
  demandWindowSeconds: number;
  pilotFreshnessSeconds: number;
  configVersion: number | null;
  scopeKey: string | null;
  enabled: boolean;
  generatedAt: string;
  layers: HeatmapConfigLayerRef[];
}

export interface HeatmapInitialPayload {
  type: 'heatmap:initial';
  cityId: string;
  categoryId: string | null;
  zoneId: string | null;
  resolution: number;
  /** True when the caller asked for a resolution other than the saved configuration. */
  resolutionMismatch: boolean;
  updatedAt: string;
  staleAfterSeconds: number;
  isDemo: false;
  cells: HeatmapCellPayload[];
  legend: Array<{ color: HeatmapColor; label: string; minPressure: number; maxPressure: number | null }>;
  appliedConfig: HeatmapAppliedConfig;
}

export interface HeatmapUpdatePayload {
  type: 'heatmap:update';
  cityId: string;
  categoryId: string | null;
  resolution: number;
  updatedAt: string;
  cells: Array<
    Pick<
      HeatmapCellMetrics,
      | 'h3CellId'
      | 'activeDemand'
      | 'availablePilots'
      | 'demandPressure'
      | 'intensity'
      | 'color'
    > & { smoothedPressure?: number }
  >;
}

export type HeatmapConfigScopeName = 'GLOBAL' | 'CITY' | 'ZONE' | 'CATEGORY';

export interface HeatmapConfigLayerRef {
  scope: HeatmapConfigScopeName | 'DEFAULT';
  scopeKey: string | null;
  version: number | null;
}

export interface HeatmapRuntimeConfig {
  cityId: string;
  zoneId: string | null;
  categoryId: string | null;
  resolution: number;
  demandWindowSeconds: number;
  pilotFreshnessSeconds: number;
  greenThreshold: number;
  yellowThreshold: number;
  orangeThreshold: number;
  redThreshold: number;
  zeroSupplyIntensity: HeatmapIntensityBand;
  emaAlpha: number;
  hysteresisMargin: number;
  broadcastIntervalMs: number;
  snapshotIntervalSeconds: number;
  enabled: boolean;
  maxZeroSupplyPressure: number;
  /** Version of the most specific stored layer. Null when only code defaults apply. */
  configVersion: number | null;
  scopeKey: string | null;
  layers: HeatmapConfigLayerRef[];
}

export interface CellCalculationInput {
  activeDemand: number;
  availablePilots: number;
  previousSmoothedPressure?: number;
  previousIntensity?: HeatmapIntensityBand;
  config: HeatmapRuntimeConfig;
  calculatedAt?: Date;
}

export interface CellCalculationResult {
  activeDemand: number;
  availablePilots: number;
  demandPressure: number;
  smoothedPressure: number;
  intensity: HeatmapIntensityBand;
  color: HeatmapColor;
  unmetDemand: boolean;
  calculatedAt: Date;
  dataFreshnessSeconds: number;
}

export const ACTIVE_DEMAND_RIDE_STATUSES = [
  'REQUESTED',
  'SEARCHING',
  'OFFERED',
] as const;

export const TERMINAL_DEMAND_EVENT_TYPES = [
  'RIDE_ACCEPTED',
  'RIDE_CANCELLED',
  'RIDE_EXPIRED',
  'RIDE_NO_PILOT',
  'RIDE_COMPLETED',
] as const;

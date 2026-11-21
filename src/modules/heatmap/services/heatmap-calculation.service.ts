import {
  HEATMAP_MAX_ZERO_SUPPLY_PRESSURE,
} from '../heatmap.constants';
import type {
  CellCalculationInput,
  CellCalculationResult,
  HeatmapColor,
  HeatmapIntensityBand,
  HeatmapRuntimeConfig,
} from '../heatmap.types';

/**
 * Pure demand/supply calculation — independently unit-testable.
 *
 * DemandPressure = ActiveDemand / max(1, AvailablePilots)
 * Unmet demand (demand > 0, pilots = 0) uses a capped synthetic pressure.
 * Temporal smoothing: EMA on pressure + hysteresis between colour bands.
 */
export class HeatmapCalculationService {
  calculatePressure(activeDemand: number, availablePilots: number): number {
    const demand = Math.max(0, activeDemand);
    const supply = Math.max(0, availablePilots);
    if (demand === 0 && supply === 0) return 0;
    if (supply === 0 && demand > 0) {
      return Math.min(
        HEATMAP_MAX_ZERO_SUPPLY_PRESSURE,
        HEATMAP_MAX_ZERO_SUPPLY_PRESSURE * Math.min(1, demand / 5),
      );
    }
    return demand / Math.max(1, supply);
  }

  applyEma(rawPressure: number, previous: number | undefined, alpha: number): number {
    const a = Math.min(1, Math.max(0.05, alpha));
    if (previous === undefined || Number.isNaN(previous)) return rawPressure;
    return a * rawPressure + (1 - a) * previous;
  }

  classifyIntensity(
    smoothedPressure: number,
    config: HeatmapRuntimeConfig,
    previous?: HeatmapIntensityBand,
    unmetDemand = false,
  ): HeatmapIntensityBand {
    if (unmetDemand && config.zeroSupplyIntensity) {
      return config.zeroSupplyIntensity;
    }

    if (smoothedPressure <= 0) {
      return 'GREY';
    }

    const bands: Array<{ color: HeatmapIntensityBand; threshold: number }> = [
      { color: 'GREEN', threshold: config.greenThreshold },
      { color: 'YELLOW', threshold: config.yellowThreshold },
      { color: 'ORANGE', threshold: config.orangeThreshold },
      { color: 'RED', threshold: config.redThreshold },
    ];

    let next: HeatmapIntensityBand = 'GREEN';
    for (const band of bands) {
      if (smoothedPressure >= band.threshold) next = band.color;
    }

    if (!previous || previous === 'GREY' || previous === next) {
      return next;
    }

    // Hysteresis: require crossing threshold ± margin before changing band.
    const margin = Math.max(0, config.hysteresisMargin);
    const order: HeatmapIntensityBand[] = ['GREY', 'GREEN', 'YELLOW', 'ORANGE', 'RED'];
    const prevIdx = order.indexOf(previous);
    const nextIdx = order.indexOf(next);
    if (prevIdx < 0 || nextIdx < 0) return next;

    if (nextIdx > prevIdx) {
      // upgrading — must exceed next band threshold + margin
      const upgradeThreshold =
        next === 'YELLOW'
          ? config.yellowThreshold
          : next === 'ORANGE'
            ? config.orangeThreshold
            : next === 'RED'
              ? config.redThreshold
              : config.greenThreshold;
      return smoothedPressure >= upgradeThreshold + margin ? next : previous;
    }

    // downgrading — must fall below previous band threshold − margin
    const stayThreshold =
      previous === 'RED'
        ? config.redThreshold
        : previous === 'ORANGE'
          ? config.orangeThreshold
          : previous === 'YELLOW'
            ? config.yellowThreshold
            : config.greenThreshold;
    return smoothedPressure <= stayThreshold - margin ? next : previous;
  }

  normalizeIntensity(pressure: number, config: HeatmapRuntimeConfig): number {
    // Map pressure into 0–1 using red threshold as soft cap (not used as colour directly).
    const cap = Math.max(config.redThreshold, 1e-6);
    return Math.min(1, Math.max(0, pressure / cap));
  }

  calculate(input: CellCalculationInput): CellCalculationResult {
    const { activeDemand, availablePilots, config } = input;
    const calculatedAt = input.calculatedAt ?? new Date();
    const unmetDemand = activeDemand > 0 && availablePilots === 0;
    const bothZero = activeDemand === 0 && availablePilots === 0;

    const demandPressure = bothZero
      ? 0
      : this.calculatePressure(activeDemand, availablePilots);

    const smoothedPressure = this.applyEma(
      demandPressure,
      input.previousSmoothedPressure,
      config.emaAlpha,
    );

    const intensity = bothZero
      ? 'GREY'
      : this.classifyIntensity(
          smoothedPressure,
          config,
          input.previousIntensity,
          unmetDemand,
        );

    const color: HeatmapColor = intensity;

    return {
      activeDemand,
      availablePilots,
      demandPressure: round4(demandPressure),
      smoothedPressure: round4(smoothedPressure),
      intensity,
      color,
      unmetDemand,
      calculatedAt,
      dataFreshnessSeconds: 0,
    };
  }

  legend(config: HeatmapRuntimeConfig) {
    return [
      {
        color: 'GREY' as const,
        label: 'Insufficient data',
        minPressure: 0,
        maxPressure: 0,
      },
      {
        color: 'GREEN' as const,
        label: 'Low demand',
        minPressure: config.greenThreshold,
        maxPressure: config.yellowThreshold,
      },
      {
        color: 'YELLOW' as const,
        label: 'Moderate demand',
        minPressure: config.yellowThreshold,
        maxPressure: config.orangeThreshold,
      },
      {
        color: 'ORANGE' as const,
        label: 'High demand',
        minPressure: config.orangeThreshold,
        maxPressure: config.redThreshold,
      },
      {
        color: 'RED' as const,
        label: 'Very high demand',
        minPressure: config.redThreshold,
        maxPressure: null,
      },
    ];
  }
}

function round4(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10_000) / 10_000;
}

export const heatmapCalculationService = new HeatmapCalculationService();

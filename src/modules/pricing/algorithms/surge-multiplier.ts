import type { SurgeThresholdBand } from '../surge.types';

/**
 * Pure, deterministic surge multiplier math.
 * Same inputs + policy version → same outputs (unit-tested).
 */

export function calculateDemandPressure(activeDemand: number, availableSupply: number): number {
  const demand = Math.max(0, activeDemand);
  const supply = Math.max(0, availableSupply);
  if (demand === 0 && supply === 0) return 0;
  if (supply === 0 && demand > 0) {
    // Unmet demand: finite synthetic pressure — never Infinity.
    return Math.min(10, 10 * Math.min(1, demand / 5));
  }
  return demand / Math.max(1, supply);
}

export function applyEma(raw: number, previous: number | undefined, alpha: number): number {
  const a = Math.min(1, Math.max(0.05, alpha));
  if (previous === undefined || Number.isNaN(previous)) return raw;
  return a * raw + (1 - a) * previous;
}

/**
 * Map smoothed demand pressure → proposed multiplier using ordered threshold bands.
 * Bands must be sorted by minPressure ascending; overlapping bands are resolved by first match.
 */
export function mapPressureToMultiplier(
  smoothedPressure: number,
  thresholds: SurgeThresholdBand[],
  maximumMultiplier: number,
): number {
  if (!thresholds.length) return 1;
  const sorted = [...thresholds].sort((a, b) => a.minPressure - b.minPressure);
  let multiplier = 1;
  for (const band of sorted) {
    const withinLower = smoothedPressure >= band.minPressure;
    const withinUpper =
      band.maxPressure === null || band.maxPressure === undefined
        ? true
        : smoothedPressure < band.maxPressure;
    if (withinLower && withinUpper) {
      multiplier = band.multiplier;
    }
  }
  return clampMultiplier(multiplier, maximumMultiplier);
}

export function clampMultiplier(multiplier: number, maximumMultiplier: number): number {
  if (!Number.isFinite(multiplier) || multiplier < 1) return 1;
  const cap = Math.max(1, maximumMultiplier);
  return Math.min(cap, round2(multiplier));
}

/**
 * Hysteresis: require entryPressure to raise above 1.0x; allow drop only below exitPressure.
 * Prevents flicker between surge levels on small request fluctuations.
 */
export function applyHysteresis(input: {
  proposedMultiplier: number;
  previousApplied: number | undefined;
  smoothedPressure: number;
  entryPressure: number;
  exitPressure: number;
}): number {
  const previous = input.previousApplied ?? 1;
  const proposed = input.proposedMultiplier;

  // Entering / raising surge
  if (proposed > previous) {
    if (input.smoothedPressure < input.entryPressure && previous <= 1) {
      return 1;
    }
    return proposed;
  }

  // Exiting / lowering surge
  if (proposed < previous) {
    if (previous > 1 && input.smoothedPressure > input.exitPressure) {
      return previous;
    }
    return proposed;
  }

  return proposed;
}

export function isWithinActiveHours(
  now: Date,
  daysOfWeek: number[],
  activeFromMinute: number | null,
  activeToMinute: number | null,
): boolean {
  if (daysOfWeek.length > 0 && !daysOfWeek.includes(now.getUTCDay())) {
    return false;
  }
  if (activeFromMinute == null && activeToMinute == null) return true;
  const minute = now.getUTCHours() * 60 + now.getUTCMinutes();
  const from = activeFromMinute ?? 0;
  const to = activeToMinute ?? 24 * 60;
  if (from <= to) return minute >= from && minute < to;
  // Overnight window (e.g. 22:00–06:00)
  return minute >= from || minute < to;
}

export function isPolicyEffective(
  now: Date,
  effectiveFrom: Date,
  effectiveUntil: Date | null,
): boolean {
  if (now < effectiveFrom) return false;
  if (effectiveUntil && now >= effectiveUntil) return false;
  return true;
}

export function parseThresholds(raw: unknown): SurgeThresholdBand[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      const row = item as Record<string, unknown>;
      const minPressure = Number(row.minPressure);
      const maxPressure =
        row.maxPressure === null || row.maxPressure === undefined
          ? null
          : Number(row.maxPressure);
      const multiplier = Number(row.multiplier);
      if (!Number.isFinite(minPressure) || !Number.isFinite(multiplier)) return null;
      return {
        minPressure,
        maxPressure: maxPressure !== null && Number.isFinite(maxPressure) ? maxPressure : null,
        multiplier,
      } satisfies SurgeThresholdBand;
    })
    .filter((b): b is SurgeThresholdBand => b !== null)
    .sort((a, b) => a.minPressure - b.minPressure);
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

/** Shared analytics metric helpers (pure, unit-tested). */

export type DemandLevel = 'low' | 'moderate' | 'high';

export const COMPLETED_RIDE_STATUSES = [
  'COMPLETED',
  'PAYMENT_PENDING',
  'PAID',
  'SETTLED',
] as const;

export const ACTIVE_RIDE_STATUSES = [
  'REQUESTED',
  'SEARCHING',
  'OFFERED',
  'ACCEPTED',
  'ARRIVED',
  'IN_PROGRESS',
] as const;

export const SEARCHING_RIDE_STATUSES = ['REQUESTED', 'SEARCHING', 'OFFERED'] as const;

/** Percentage rounded to one decimal; null when denominator is 0. */
export function ratePct(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 1000) / 10;
}

/**
 * Gross Booking Value prefers captured/authorized payment totals when present;
 * otherwise falls back to completed-ride fare (final_fare, else estimated_fare).
 * Never mixes platform commission / net revenue into GBV.
 */
export function resolveGrossBookingValue(input: {
  paymentsTotal: number;
  completedFareTotal: number;
}): number {
  const payments = Number.isFinite(input.paymentsTotal) ? input.paymentsTotal : 0;
  const fares = Number.isFinite(input.completedFareTotal)
    ? input.completedFareTotal
    : 0;
  if (payments > 0) return Math.round(payments * 100) / 100;
  return Math.round(fares * 100) / 100;
}

/**
 * Completion rate = completed / (completed + cancelled) when outcomes > 0 else null.
 * Cancellation rate uses the same denominator.
 */
export function rideOutcomeRates(completed: number, cancelled: number): {
  completionRatePct: number | null;
  cancellationRatePct: number | null;
} {
  const outcomes = completed + cancelled;
  return {
    completionRatePct: ratePct(completed, outcomes),
    cancellationRatePct: ratePct(cancelled, outcomes),
  };
}

/**
 * Demand level from active ride requests vs online pilots.
 * ≥0.45 high, ≥0.25 moderate, else low; if online=0 and active>0 → high.
 */
export function computeDemandLevel(
  activeRideRequests: number,
  onlinePilots: number,
): DemandLevel {
  if (onlinePilots <= 0) return activeRideRequests > 0 ? 'high' : 'low';
  const ratio = activeRideRequests / onlinePilots;
  if (ratio >= 0.45) return 'high';
  if (ratio >= 0.25) return 'moderate';
  return 'low';
}

export function demandSupplyRatio(
  activeRideRequests: number,
  onlinePilots: number,
): number | null {
  if (onlinePilots <= 0) return null;
  return Math.round((activeRideRequests / onlinePilots) * 100) / 100;
}

/** Map UTC hour (0–23) to 2-hour bucket label: 00, 02, …, 22. */
export function twoHourBucketLabel(hour: number): string {
  const bucket = Math.floor(hour / 2) * 2;
  return String(bucket).padStart(2, '0');
}

/** Merge per-hour ride counts into fixed 2-hour buckets. */
export function buildTwoHourActivityBuckets(
  hourCounts: Array<{ hour: number; count: number }>,
): Array<{ hour: string; rides: number }> {
  const map = new Map<string, number>();
  for (let h = 0; h < 24; h += 2) {
    map.set(String(h).padStart(2, '0'), 0);
  }
  for (const { hour, count } of hourCounts) {
    const label = twoHourBucketLabel(hour);
    map.set(label, (map.get(label) ?? 0) + count);
  }
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([hour, rides]) => ({ hour, rides }));
}

/** Top N bucket labels by ride volume (e.g. peak hours). */
export function peakHourLabels(
  hourCounts: Array<{ hour: number; count: number }>,
  limit = 3,
): string[] {
  const bucketTotals = new Map<string, number>();
  for (const { hour, count } of hourCounts) {
    const label = twoHourBucketLabel(hour);
    bucketTotals.set(label, (bucketTotals.get(label) ?? 0) + count);
  }
  return [...bucketTotals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([h]) => h);
}

/** Map ServiceCategory.code to admin vehicle bucket (case-insensitive substring). */
export function mapServiceCategoryToVehicleBucket(
  code: string,
): 'bike' | 'auto' | 'mini' | 'sedan' | 'suv' | null {
  const u = code.toUpperCase();
  if (u.includes('BIKE')) return 'bike';
  if (u.includes('AUTO')) return 'auto';
  if (u.includes('MINI')) return 'mini';
  if (u.includes('SEDAN')) return 'sedan';
  if (u.includes('SUV')) return 'suv';
  return null;
}

export function parseAnalyticsZoneSelection(zoneId?: string | null): string {
  const raw = zoneId?.trim();
  if (!raw || raw.toLowerCase() === 'all') return 'all';
  return raw;
}

/** Operations timezone for analytics calendar days (India). */
export const ANALYTICS_TZ = 'Asia/Kolkata';
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const MAX_ANALYTICS_RANGE_DAYS = 366;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Start of calendar day in Asia/Kolkata as a UTC Date. */
export function startOfIstDay(isoDate: string): Date {
  const parts = isoDate.split('-').map(Number);
  const y = parts[0] ?? 0;
  const m = parts[1] ?? 1;
  const d = parts[2] ?? 1;
  return new Date(Date.UTC(y, m - 1, d) - IST_OFFSET_MS);
}

/** End of calendar day in Asia/Kolkata as a UTC Date (inclusive ms). */
export function endOfIstDay(isoDate: string): Date {
  return new Date(startOfIstDay(isoDate).getTime() + 24 * 60 * 60 * 1000 - 1);
}

/** Today's YYYY-MM-DD in Asia/Kolkata. */
export function todayIstIsoDate(now = new Date()): string {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Resolve admin analytics from/to into an inclusive IST day range.
 * Accepts YYYY-MM-DD (calendar day in Asia/Kolkata) or full ISO timestamps.
 */
export function resolveAnalyticsDateRange(
  from?: string,
  to?: string,
): { from: Date; to: Date } {
  if (!from || !to) {
    const today = todayIstIsoDate();
    return { from: startOfIstDay(today), to: endOfIstDay(today) };
  }

  const fromDate = DATE_ONLY.test(from) ? startOfIstDay(from) : new Date(from);
  const toDate = DATE_ONLY.test(to) ? endOfIstDay(to) : new Date(to);

  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
    throw new Error('Invalid from/to date range');
  }
  if (fromDate.getTime() > toDate.getTime()) {
    throw new Error('Start date cannot be after end date');
  }
  const spanDays =
    (toDate.getTime() - fromDate.getTime()) / (24 * 60 * 60 * 1000) + 1;
  if (spanDays > MAX_ANALYTICS_RANGE_DAYS) {
    throw new Error(`Date range cannot exceed ${MAX_ANALYTICS_RANGE_DAYS} days`);
  }
  return { from: fromDate, to: toDate };
}

export function auditLogEventCategory(
  action: string,
  entityType: string,
): 'onboarding' | 'ops' | 'rides' | 'verification' {
  const a = action.toUpperCase();
  const e = entityType.toUpperCase();
  if (/VERIFY|DOCUMENT/.test(a) || e.includes('VERIFICATION')) return 'verification';
  if (
    /APPROVE|REGISTER|CREATE|ONBOARD|VERIFY_DOB/.test(a) &&
    (e.includes('PILOT') || e.includes('CUSTOMER') || e.includes('USER'))
  ) {
    return 'onboarding';
  }
  if (e.includes('RIDE') || /RIDE_/.test(a)) return 'rides';
  return 'ops';
}
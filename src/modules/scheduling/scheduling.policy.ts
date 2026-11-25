import { env } from '../../config/env';
import { AppError } from '../../common/errors/AppError';
import type { ScheduleSettings } from './schedule-settings.service';

export type ScheduleTimeError =
  | 'invalid'
  | 'past'
  | 'too_soon'
  | 'too_far'
  | 'arrival_infeasible'
  | 'disabled';

export type TimingPreferenceInput = 'DEPART' | 'ARRIVE';

/** Sync env defaults — prefer getScheduleSettings() for Admin-overridable values. */
export function schedulePolicy() {
  const e = env();
  return {
    enabled: e.SCHEDULE_ENABLED,
    minLeadMinutes: e.SCHEDULE_MIN_LEAD_MINUTES,
    maxHoursAhead: e.SCHEDULE_MAX_HOURS_AHEAD,
    dispatchLeadMinutes: e.SCHEDULE_DISPATCH_LEAD_MINUTES,
    offerTimeoutSeconds: e.SCHEDULE_OFFER_TIMEOUT_SECONDS,
    arrivalBufferMinutes: e.SCHEDULE_ARRIVAL_BUFFER_MINUTES,
    freeCancelMinutes: e.SCHEDULE_FREE_CANCEL_MINUTES,
    pilotPrepMinutes: e.SCHEDULE_PILOT_PREP_MINUTES,
    quoteTtlSeconds: e.SCHEDULE_FARE_QUOTE_TTL_SECONDS,
    reminderMinutes: e.SCHEDULE_REMINDER_MINUTES.length
      ? e.SCHEDULE_REMINDER_MINUTES
      : [60, 30, 15],
    maxReschedules: e.SCHEDULE_MAX_RESCHEDULES,
    rescheduleCutoffMinutes: e.SCHEDULE_RESCHEDULE_CUTOFF_MINUTES,
    lateCancelFee: e.SCHEDULE_LATE_CANCEL_FEE,
  };
}

export function schedulePolicyFromSettings(settings: ScheduleSettings) {
  return {
    enabled: settings.enabled,
    minLeadMinutes: settings.minLeadMinutes,
    maxHoursAhead: settings.maxHoursAhead,
    dispatchLeadMinutes: settings.dispatchLeadMinutes,
    offerTimeoutSeconds: settings.offerTimeoutSeconds,
    arrivalBufferMinutes: settings.arrivalBufferMinutes,
    freeCancelMinutes: settings.freeCancelMinutes,
    pilotPrepMinutes: settings.pilotPrepMinutes,
    quoteTtlSeconds: settings.quoteTtlSeconds,
    reminderMinutes: settings.reminderMinutes,
    maxReschedules: settings.maxReschedules,
    rescheduleCutoffMinutes: settings.rescheduleCutoffMinutes,
    lateCancelFee: settings.lateCancelFee,
  };
}

export function assertSchedulingEnabled(settings?: { enabled: boolean }): void {
  const enabled = settings?.enabled ?? schedulePolicy().enabled;
  if (!enabled) {
    throw AppError.badRequest('Scheduled rides are temporarily unavailable', {
      code: 'SCHEDULE_DISABLED',
    });
  }
}

export function latestPickup(now: Date): Date {
  const { maxHoursAhead } = schedulePolicy();
  return new Date(now.getTime() + maxHoursAhead * 60 * 60 * 1000);
}

export function validatePickupTime(
  pickup: Date,
  now: Date = new Date(),
): { ok: true } | { ok: false; error: ScheduleTimeError } {
  if (Number.isNaN(pickup.getTime())) return { ok: false, error: 'invalid' };
  const { minLeadMinutes, maxHoursAhead } = schedulePolicy();
  if (pickup.getTime() <= now.getTime()) return { ok: false, error: 'past' };
  if (pickup.getTime() < now.getTime() + minLeadMinutes * 60_000) {
    return { ok: false, error: 'too_soon' };
  }
  if (pickup.getTime() > now.getTime() + maxHoursAhead * 60 * 60 * 1000) {
    return { ok: false, error: 'too_far' };
  }
  return { ok: true };
}

export function assertValidPickupTime(pickup: Date, now: Date = new Date()): void {
  const check = validatePickupTime(pickup, now);
  if (check.ok) return;
  const { minLeadMinutes, maxHoursAhead } = schedulePolicy();
  const messages: Record<ScheduleTimeError, string> = {
    invalid: 'Invalid pickup time',
    past: 'Pickup time must be in the future',
    too_soon: `Book at least ${minLeadMinutes} minutes ahead`,
    too_far: `Book at most ${maxHoursAhead} hours ahead`,
    arrival_infeasible: 'That arrival time is not feasible for this route',
    disabled: 'Scheduled rides are temporarily unavailable',
  };
  throw AppError.badRequest(messages[check.error], { code: `SCHEDULE_${check.error.toUpperCase()}` });
}

export function computeScheduledDispatchAt(
  pickupAt: Date,
  dispatchLeadMinutes?: number,
): Date {
  const lead = dispatchLeadMinutes ?? schedulePolicy().dispatchLeadMinutes;
  return new Date(pickupAt.getTime() - lead * 60_000);
}

export function resolveScheduleTiming(input: {
  preference: TimingPreferenceInput;
  /** DEPART: desired pickup. ARRIVE: desired drop-off. */
  selectedAt: Date;
  durationMinutes: number;
  arrivalBufferMinutes?: number;
}): {
  pickupAt: Date;
  dropoffAt: Date;
  durationMinutes: number;
  arrivalBufferMinutes: number;
} {
  const buffer =
    input.arrivalBufferMinutes ?? schedulePolicy().arrivalBufferMinutes;
  const durationMs = Math.max(0, input.durationMinutes) * 60_000;
  if (input.preference === 'DEPART') {
    return {
      pickupAt: input.selectedAt,
      dropoffAt: new Date(input.selectedAt.getTime() + durationMs),
      durationMinutes: input.durationMinutes,
      arrivalBufferMinutes: buffer,
    };
  }
  const totalMs = durationMs + buffer * 60_000;
  return {
    pickupAt: new Date(input.selectedAt.getTime() - totalMs),
    dropoffAt: input.selectedAt,
    durationMinutes: input.durationMinutes,
    arrivalBufferMinutes: buffer,
  };
}

export function assertResolvedScheduleTiming(
  input: {
    preference: TimingPreferenceInput;
    selectedAt: Date;
    durationMinutes: number;
    arrivalBufferMinutes?: number;
  },
  now: Date = new Date(),
): ReturnType<typeof resolveScheduleTiming> {
  if (!Number.isFinite(input.durationMinutes) || input.durationMinutes <= 0) {
    if (input.preference === 'ARRIVE') {
      throw AppError.badRequest('That arrival time is not feasible for this route', {
        code: 'SCHEDULE_ARRIVAL_INFEASIBLE',
      });
    }
  }
  const resolved = resolveScheduleTiming(input);
  const check = validatePickupTime(resolved.pickupAt, now);
  if (!check.ok) {
    if (
      input.preference === 'ARRIVE' &&
      (check.error === 'past' || check.error === 'too_soon' || check.error === 'invalid')
    ) {
      throw AppError.badRequest('That arrival time is not feasible for this route', {
        code: 'SCHEDULE_ARRIVAL_INFEASIBLE',
      });
    }
    assertValidPickupTime(resolved.pickupAt, now);
  }
  return resolved;
}

export function canCancelScheduledFree(
  scheduledPickupAt: Date,
  now: Date = new Date(),
  freeCancelMinutes?: number,
): boolean {
  const free = freeCancelMinutes ?? schedulePolicy().freeCancelMinutes;
  return now.getTime() <= scheduledPickupAt.getTime() - free * 60_000;
}

/** Overlap window for a commitment: prep before pickup through trip end. */
export function commitmentWindow(input: {
  pickupAt: Date;
  durationMinutes: number;
  prepMinutes?: number;
}): { start: Date; end: Date } {
  const prep = input.prepMinutes ?? schedulePolicy().pilotPrepMinutes;
  const start = new Date(input.pickupAt.getTime() - prep * 60_000);
  const end = new Date(input.pickupAt.getTime() + Math.max(1, input.durationMinutes) * 60_000);
  return { start, end };
}

export function windowsOverlap(
  a: { start: Date; end: Date },
  b: { start: Date; end: Date },
): boolean {
  return a.start.getTime() < b.end.getTime() && b.start.getTime() < a.end.getTime();
}

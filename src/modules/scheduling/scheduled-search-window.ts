import { RideType } from '@prisma/client';
import { schedulePolicy } from './scheduling.policy';

/**
 * Scheduled rides must keep searching from dispatch start through pickup (+ prep grace).
 * Immediate rides use the short DISPATCH_SEARCH_TIMEOUT_SECONDS wall clock instead.
 */
export function scheduledSearchDeadline(input: {
  scheduledPickupAt: Date | null | undefined;
  prepMinutes?: number;
}): Date | null {
  if (!input.scheduledPickupAt) return null;
  const prep = input.prepMinutes ?? schedulePolicy().pilotPrepMinutes;
  return new Date(input.scheduledPickupAt.getTime() + Math.max(0, prep) * 60_000);
}

export function isWithinScheduledSearchWindow(input: {
  rideType: RideType | string;
  scheduledPickupAt: Date | null | undefined;
  now?: Date;
  prepMinutes?: number;
}): boolean {
  if (input.rideType !== RideType.SCHEDULED && input.rideType !== 'SCHEDULED') {
    return false;
  }
  const deadline = scheduledSearchDeadline(input);
  if (!deadline) return false;
  const now = input.now ?? new Date();
  return now.getTime() < deadline.getTime();
}

/**
 * Clock used to decide whether a scheduled search has been "stale" too long
 * for recovery purposes — never booking-time requestedAt.
 */
export function scheduledSearchClockStart(input: {
  dispatchStartedAt?: Date | null;
  scheduledDispatchAt?: Date | null;
}): Date | null {
  return input.dispatchStartedAt ?? input.scheduledDispatchAt ?? null;
}

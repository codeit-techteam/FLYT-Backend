import { RideStatus } from '@prisma/client';

/**
 * Backend-authoritative ride lifecycle transitions.
 * ARRIVED = pilot arrived (spec PILOT_ARRIVED). OTP is a gate, not a status.
 * SCHEDULED = future booking; dispatch starts later via BullMQ.
 */
export const RIDE_TRANSITIONS: Record<RideStatus, RideStatus[]> = {
  SCHEDULED: [RideStatus.SEARCHING, RideStatus.CANCELLED, RideStatus.EXPIRED],
  REQUESTED: [RideStatus.SEARCHING, RideStatus.CANCELLED, RideStatus.EXPIRED],
  SEARCHING: [
    RideStatus.OFFERED,
    RideStatus.ACCEPTED,
    RideStatus.NO_PILOT_FOUND,
    RideStatus.CANCELLED,
    RideStatus.EXPIRED,
  ],
  OFFERED: [
    RideStatus.ACCEPTED,
    RideStatus.SEARCHING,
    RideStatus.NO_PILOT_FOUND,
    RideStatus.CANCELLED,
    RideStatus.EXPIRED,
  ],
  ACCEPTED: [RideStatus.ARRIVED, RideStatus.CANCELLED],
  ARRIVED: [RideStatus.IN_PROGRESS, RideStatus.CANCELLED],
  IN_PROGRESS: [RideStatus.COMPLETED, RideStatus.CANCELLED],
  COMPLETED: [RideStatus.PAYMENT_PENDING, RideStatus.PAID],
  PAYMENT_PENDING: [RideStatus.PAID, RideStatus.COMPLETED],
  PAID: [RideStatus.SETTLED],
  SETTLED: [],
  CANCELLED: [],
  REJECTED: [],
  EXPIRED: [],
  NO_PILOT_FOUND: [RideStatus.CANCELLED, RideStatus.SEARCHING, RideStatus.EXPIRED],
};

/** Live / in-progress statuses — excludes SCHEDULED (future bookings). */
export const ACTIVE_RIDE_STATUSES: RideStatus[] = [
  RideStatus.REQUESTED,
  RideStatus.SEARCHING,
  RideStatus.OFFERED,
  RideStatus.ACCEPTED,
  RideStatus.ARRIVED,
  RideStatus.IN_PROGRESS,
];

/** Statuses that block a pilot from overlapping another commitment. */
export const PILOT_BUSY_STATUSES: RideStatus[] = [
  RideStatus.ACCEPTED,
  RideStatus.ARRIVED,
  RideStatus.IN_PROGRESS,
];

/** Upcoming scheduled bookings still waiting for dispatch. */
export const SCHEDULED_PENDING_STATUSES: RideStatus[] = [RideStatus.SCHEDULED];

/** Statuses from which a customer may cancel. */
export const CUSTOMER_CANCELLABLE: RideStatus[] = [
  RideStatus.SCHEDULED,
  RideStatus.REQUESTED,
  RideStatus.SEARCHING,
  RideStatus.OFFERED,
  RideStatus.ACCEPTED,
  RideStatus.ARRIVED,
  RideStatus.NO_PILOT_FOUND,
];

/** Statuses from which an assigned pilot may cancel. */
export const PILOT_CANCELLABLE: RideStatus[] = [
  RideStatus.ACCEPTED,
  RideStatus.ARRIVED,
];

export function canTransition(from: RideStatus, to: RideStatus): boolean {
  return RIDE_TRANSITIONS[from]?.includes(to) ?? false;
}

export function isActiveRideStatus(status: RideStatus): boolean {
  return ACTIVE_RIDE_STATUSES.includes(status);
}

import {
  AvailabilityStatus,
  DocumentStatus,
  PilotStatus,
  RideStatus,
  SosAssignmentStatus,
  SosCooldownStatus,
  SosOfferStatus,
} from '@prisma/client';
import { getSosConfig } from './sos.config';

/** Backend-authoritative operational status for SOS responders. */
export type SosResponderOpsStatus =
  | 'AVAILABLE'
  | 'RESPONDING'
  | 'BUSY'
  | 'OFFLINE'
  | 'LOCATION_STALE'
  | 'INELIGIBLE'
  | 'OPTED_OUT'
  | 'PAUSED';

export type SosResponderEligibilityInput = {
  optedIn: boolean;
  pausedByPilot: boolean;
  adminDisabled: boolean;
  pilotStatus: PilotStatus | string;
  availabilityStatus: AvailabilityStatus | string | null | undefined;
  locationUpdatedAt: Date | null | undefined;
  locationAccuracyM?: number | null;
  verificationStatus?: DocumentStatus | string | null;
  hasActiveSosAssignment: boolean;
  hasConflictingRide: boolean;
  hasActiveCooldown: boolean;
  staleLocationSeconds: number;
  now?: Date;
};

export type SosResponderEligibilityResult = {
  status: SosResponderOpsStatus;
  assignable: boolean;
  reason: string | null;
  locationFresh: boolean;
  online: boolean;
};

export function maskPhoneForAdmin(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return '****';
  const last4 = digits.slice(-4);
  if (digits.length >= 10) {
    const cc = digits.length > 10 ? `+${digits.slice(0, digits.length - 10)}` : '+91';
    return `${cc}******${last4}`;
  }
  return `****${last4}`;
}

export function computeResponderEligibility(
  input: SosResponderEligibilityInput,
): SosResponderEligibilityResult {
  const now = input.now ?? new Date();
  const availability = String(input.availabilityStatus ?? 'OFFLINE').toUpperCase();
  const online = availability === AvailabilityStatus.ONLINE || availability === 'ONLINE';
  const busyAvailability = availability === AvailabilityStatus.BUSY || availability === 'BUSY';

  const locationFresh =
    !!input.locationUpdatedAt &&
    now.getTime() - input.locationUpdatedAt.getTime() <= input.staleLocationSeconds * 1000 &&
    (input.locationAccuracyM == null || input.locationAccuracyM <= 100);

  if (!input.optedIn) {
    return {
      status: 'OPTED_OUT',
      assignable: false,
      reason: 'Pilot has not opted into the SOS responder programme',
      locationFresh,
      online,
    };
  }

  if (input.adminDisabled) {
    return {
      status: 'INELIGIBLE',
      assignable: false,
      reason: 'Responder participation administratively disabled',
      locationFresh,
      online,
    };
  }

  if (input.pausedByPilot) {
    return {
      status: 'PAUSED',
      assignable: false,
      reason: 'Pilot paused SOS responder participation',
      locationFresh,
      online,
    };
  }

  if (input.pilotStatus !== PilotStatus.ACTIVE && input.pilotStatus !== 'ACTIVE') {
    return {
      status: 'INELIGIBLE',
      assignable: false,
      reason: `Pilot account status is ${input.pilotStatus}`,
      locationFresh,
      online,
    };
  }

  if (
    input.verificationStatus &&
    input.verificationStatus !== DocumentStatus.APPROVED &&
    input.verificationStatus !== 'APPROVED'
  ) {
    return {
      status: 'INELIGIBLE',
      assignable: false,
      reason: `KYC/verification status is ${input.verificationStatus}`,
      locationFresh,
      online,
    };
  }

  if (input.hasActiveSosAssignment) {
    return {
      status: 'RESPONDING',
      assignable: false,
      reason: 'Already assigned to an active SOS incident',
      locationFresh,
      online,
    };
  }

  if (input.hasConflictingRide || input.hasActiveCooldown || busyAvailability) {
    const reason = input.hasActiveCooldown
      ? 'Responder cooldown active after compensated response'
      : input.hasConflictingRide
        ? 'Pilot has a conflicting active ride'
        : 'Pilot availability is BUSY';
    return {
      status: 'BUSY',
      assignable: false,
      reason,
      locationFresh,
      online: online || busyAvailability,
    };
  }

  if (!online) {
    return {
      status: 'OFFLINE',
      assignable: false,
      reason: 'Pilot is offline',
      locationFresh,
      online: false,
    };
  }

  if (!locationFresh) {
    return {
      status: 'LOCATION_STALE',
      assignable: false,
      reason: input.locationUpdatedAt
        ? 'GPS location is stale'
        : 'No recent GPS location available',
      locationFresh: false,
      online: true,
    };
  }

  return {
    status: 'AVAILABLE',
    assignable: true,
    reason: null,
    locationFresh: true,
    online: true,
  };
}

export async function getStaleLocationSeconds(): Promise<number> {
  const cfg = await getSosConfig();
  return cfg.staleLocationSeconds;
}

export const ACTIVE_SOS_ASSIGNMENT_STATUSES: SosAssignmentStatus[] = [
  SosAssignmentStatus.ASSIGNED,
  SosAssignmentStatus.EN_ROUTE,
  SosAssignmentStatus.ARRIVED,
  SosAssignmentStatus.ASSISTANCE_ACTIVE,
];

export const CONFLICTING_RIDE_STATUSES: RideStatus[] = [
  RideStatus.ACCEPTED,
  RideStatus.ARRIVED,
  RideStatus.IN_PROGRESS,
];

export { SosAssignmentStatus, SosCooldownStatus, SosOfferStatus, AvailabilityStatus };

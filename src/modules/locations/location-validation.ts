/**
 * Pure GPS acceptance rules for Pilot location updates.
 * Rejects impossible data. Keeps legitimate drift, poor-accuracy fixes, and city driving.
 */

export type PilotMotionStatus = 'MOVING' | 'STATIONARY' | 'WEAK';

export interface LocationFixInput {
  latitude: number;
  longitude: number;
  heading?: number | null;
  speedMps?: number | null;
  accuracyM?: number | null;
  recordedAt?: string | null;
}

export interface PreviousPilotFix {
  lat: number;
  lng: number;
  heading?: number | null;
  recordedAt: string;
}

export type AcceptedLocation = {
  accept: true;
  duplicate: boolean;
  latitude: number;
  longitude: number;
  heading: number | null;
  speedMps: number | null;
  accuracyM: number | null;
  recordedAt: string;
  status: PilotMotionStatus;
};

export type LocationDecision = AcceptedLocation | { accept: false; reason: string };

const WEAK_ACCURACY_M = 80;
const MAX_ACCURACY_M = 1_000;
const MAX_AGE_MS = 120_000;
const FUTURE_SKEW_MS = 45_000;
/** ~198 km/h. Highway driving stays under this; GPS teleports do not. */
const MAX_SPEED_MPS = 55;
const JUMP_MIN_METERS = 150;
const DUPLICATE_MS = 1_500;
const DUPLICATE_METERS = 4;

export interface LocationValidationLimits {
  maxAccuracyM?: number;
  maxSpeedMps?: number;
  maxFixAgeMs?: number;
}

function metersBetween(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6_371_000;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLng = ((bLng - aLng) * Math.PI) / 180;
  const lat1 = (aLat * Math.PI) / 180;
  const lat2 = (bLat * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Expo reports -1 when heading is unknown. Keep the last valid bearing instead. */
export function normalizeHeading(heading: number | null | undefined, previous?: number | null): number | null {
  const value = finiteOrNull(heading);
  if (value == null || value < 0 || value > 360) {
    const prior = finiteOrNull(previous);
    if (prior == null || prior < 0 || prior > 360) return null;
    return prior % 360;
  }
  return value % 360;
}

export function evaluateLocationUpdate(
  input: LocationFixInput,
  previous: PreviousPilotFix | null,
  now = Date.now(),
  limits: LocationValidationLimits = {},
): LocationDecision {
  const maxAccuracyM = limits.maxAccuracyM ?? MAX_ACCURACY_M;
  const maxSpeedMps = limits.maxSpeedMps ?? MAX_SPEED_MPS;
  const maxFixAgeMs = limits.maxFixAgeMs ?? MAX_AGE_MS;

  const latitude = input.latitude;
  const longitude = input.longitude;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return { accept: false, reason: 'Coordinates must be numbers' };
  }
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    return { accept: false, reason: 'Invalid coordinates' };
  }
  if (latitude === 0 && longitude === 0) {
    return { accept: false, reason: 'Invalid coordinates' };
  }

  let recordedMs = now;
  if (input.recordedAt) {
    const parsed = Date.parse(input.recordedAt);
    if (!Number.isFinite(parsed)) {
      return { accept: false, reason: 'Invalid GPS timestamp' };
    }
    if (parsed - now > FUTURE_SKEW_MS) {
      return { accept: false, reason: 'GPS timestamp is in the future' };
    }
    if (now - parsed > maxFixAgeMs) {
      return { accept: false, reason: 'GPS fix is too old' };
    }
    recordedMs = parsed;
  }

  const accuracy = finiteOrNull(input.accuracyM);
  if (accuracy != null && (accuracy < 0 || accuracy > maxAccuracyM)) {
    return { accept: false, reason: 'GPS accuracy is not usable' };
  }

  const speed = finiteOrNull(input.speedMps);
  const speedMps = speed != null && speed >= 0 && speed < 100 ? speed : null;
  const heading = normalizeHeading(input.heading, previous?.heading);

  if (previous) {
    const previousMs = Date.parse(previous.recordedAt);
    const distance = metersBetween(previous.lat, previous.lng, latitude, longitude);
    const dtMs = Number.isFinite(previousMs) ? Math.max(0, recordedMs - previousMs) : 0;

    // Out-of-order device clocks: never accept a fix older than the last stored fix.
    if (Number.isFinite(previousMs) && recordedMs + 250 < previousMs) {
      return { accept: false, reason: 'GPS timestamp is older than the last accepted fix' };
    }

    if (dtMs <= DUPLICATE_MS && distance <= DUPLICATE_METERS) {
      return {
        accept: true,
        duplicate: true,
        latitude,
        longitude,
        heading,
        speedMps,
        accuracyM: accuracy,
        recordedAt: new Date(recordedMs).toISOString(),
        status: accuracy != null && accuracy > WEAK_ACCURACY_M ? 'WEAK' : 'STATIONARY',
      };
    }

    const weak = accuracy != null && accuracy > WEAK_ACCURACY_M;
    const driftAllowance = weak ? Math.max(accuracy * 3, 120) : 0;
    const elapsedSec = Math.max(dtMs / 1000, 0.5);
    const implied = distance / elapsedSec;
    if (!weak && distance > JUMP_MIN_METERS && implied > maxSpeedMps && distance > driftAllowance) {
      return { accept: false, reason: 'GPS jump is not physically possible' };
    }
  }

  const moved =
    previous != null &&
    metersBetween(previous.lat, previous.lng, latitude, longitude) > 12;
  const moving = (speedMps != null && speedMps > 1.2) || moved;
  const status: PilotMotionStatus =
    accuracy != null && accuracy > WEAK_ACCURACY_M ? 'WEAK' : moving ? 'MOVING' : 'STATIONARY';

  return {
    accept: true,
    duplicate: false,
    latitude,
    longitude,
    heading,
    speedMps,
    accuracyM: accuracy,
    recordedAt: new Date(recordedMs).toISOString(),
    status,
  };
}

import type { Prisma } from '@prisma/client';
import { AppError } from '../../common/errors/AppError';
import {
  findCityForLatLng,
  FLYT_CITY_IDS,
  requireFlytCity,
  type FlytCityId,
} from '../geo/cities';

export type ResolvedRideCity = {
  cityId: string;
  city: string;
  state: string;
};

/** Coerce DB decimals/strings to a number only when finite (avoids NaN → bogus city matches). */
export function toFiniteCoord(value: unknown): number | null {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Resolve operating city from pickup coordinates — never defaults to a launch city. */
export function resolveRideCityFromLatLng(
  lat: number,
  lng: number,
): ResolvedRideCity | null {
  const found = findCityForLatLng(lat, lng);
  if (!found) return null;
  return { cityId: found.id, city: found.name, state: found.state };
}

export function resolveCityFromLatLngPair(
  lat: unknown,
  lng: unknown,
): ResolvedRideCity | null {
  const latN = toFiniteCoord(lat);
  const lngN = toFiniteCoord(lng);
  if (latN == null || lngN == null) return null;
  return resolveRideCityFromLatLng(latN, lngN);
}

/** SOS city from last known fix, else trigger coordinates. */
export function resolveSosCityFromIncident(incident: {
  lastLatitude: unknown;
  lastLongitude: unknown;
  triggerLatitude: unknown;
  triggerLongitude: unknown;
}): ResolvedRideCity | null {
  return (
    resolveCityFromLatLngPair(incident.lastLatitude, incident.lastLongitude) ??
    resolveCityFromLatLngPair(incident.triggerLatitude, incident.triggerLongitude)
  );
}

export function parseAdminCityIdParam(cityId?: string | null): FlytCityId | null {
  if (!cityId?.trim()) return null;
  const id = cityId.trim().toLowerCase();
  if (id === 'all') return null;
  if (!FLYT_CITY_IDS.includes(id as FlytCityId)) {
    throw AppError.validation(
      `Unknown cityId "${cityId}". Valid values: ${FLYT_CITY_IDS.join(', ')}`,
    );
  }
  return id as FlytCityId;
}

/** Prisma filter: pickup lat/lng inside configured city bounds (bounding box). */
export function ridePickupWithinCityWhere(
  cityId: FlytCityId | null | undefined,
): Prisma.RideWhereInput {
  if (!cityId) return {};
  const b = requireFlytCity(cityId).bounds;
  return {
    pickupLat: { gte: b.southWest.latitude, lte: b.northEast.latitude },
    pickupLng: { gte: b.southWest.longitude, lte: b.northEast.longitude },
  };
}

export function mergeRideWhere(
  base: Prisma.RideWhereInput,
  cityId: FlytCityId | null | undefined,
): Prisma.RideWhereInput {
  const city = ridePickupWithinCityWhere(cityId);
  if (!cityId) return base;
  return { AND: [base, city] };
}

/** Best-effort: online/busy pilots whose last GPS fix is inside city bounds. */
export function pilotWithinCityWhere(
  cityId: FlytCityId | null | undefined,
): Prisma.PilotWhereInput {
  if (!cityId) return {};
  const b = requireFlytCity(cityId).bounds;
  return {
    location: {
      is: {
        latitude: { gte: b.southWest.latitude, lte: b.northEast.latitude },
        longitude: { gte: b.southWest.longitude, lte: b.northEast.longitude },
      },
    },
  };
}

/** Open SOS incidents with last or trigger coordinates inside city bounds. */
export function sosWithinCityWhere(
  cityId: FlytCityId | null | undefined,
): Prisma.SOSIncidentWhereInput {
  if (!cityId) return {};
  const b = requireFlytCity(cityId).bounds;
  const inLast = {
    lastLatitude: { gte: b.southWest.latitude, lte: b.northEast.latitude },
    lastLongitude: { gte: b.southWest.longitude, lte: b.northEast.longitude },
  };
  const inTrigger = {
    triggerLatitude: { gte: b.southWest.latitude, lte: b.northEast.latitude },
    triggerLongitude: { gte: b.southWest.longitude, lte: b.northEast.longitude },
  };
  return {
    OR: [
      { AND: [{ lastLatitude: { not: null } }, { lastLongitude: { not: null } }, inLast] },
      {
        AND: [
          { OR: [{ lastLatitude: null }, { lastLongitude: null }] },
          { triggerLatitude: { not: null } },
          { triggerLongitude: { not: null } },
          inTrigger,
        ],
      },
    ],
  };
}

export type CityPickupBounds = {
  swLat: number;
  neLat: number;
  swLng: number;
  neLng: number;
};

export function cityPickupBounds(cityId: FlytCityId): CityPickupBounds {
  const b = requireFlytCity(cityId).bounds;
  return {
    swLat: b.southWest.latitude,
    neLat: b.northEast.latitude,
    swLng: b.southWest.longitude,
    neLng: b.northEast.longitude,
  };
}
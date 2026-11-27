import { AppError } from '../../../common/errors/AppError';
import { getMapsProvider, type LatLng } from '../../../infrastructure/maps';
import { prisma } from '../../../config/database';
import { routeCacheService } from './route-cache.service';

import {
  assertServiceableAsync,
  checkServiceabilityAsync,
  serviceAreaPolicy,
} from './serviceability.service';

function assertLatLng(point: LatLng, label: string): void {
  if (
    !Number.isFinite(point.lat) ||
    !Number.isFinite(point.lng) ||
    point.lat < -90 ||
    point.lat > 90 ||
    point.lng < -180 ||
    point.lng > 180
  ) {
    throw AppError.badRequest(`Invalid ${label} coordinates`);
  }
}

export class MapsService {
  async computeRoute(origin: LatLng, destination: LatLng) {
    assertLatLng(origin, 'origin');
    assertLatLng(destination, 'destination');

    const cached = await routeCacheService.getRoute(origin, destination);
    if (cached) {
      return {
        ...cached,
        distanceKm: Number((cached.distanceMeters / 1000).toFixed(3)),
        durationMinutes: Math.max(1, Math.round(cached.durationSeconds / 60)),
        cached: true,
      };
    }

    const route = await getMapsProvider().getRoute(origin, destination);
    await routeCacheService.setRoute(origin, destination, route);

    return {
      ...route,
      distanceKm: Number((route.distanceMeters / 1000).toFixed(3)),
      durationMinutes: Math.max(1, Math.round(route.durationSeconds / 60)),
      cached: false,
    };
  }

  async computeRouteMatrix(origins: LatLng[], destinations: LatLng[]) {
    if (origins.length === 0 || destinations.length === 0) {
      throw AppError.badRequest('origins and destinations are required');
    }
    if (origins.length > 25 || destinations.length > 25) {
      throw AppError.badRequest('Maximum 25 origins and 25 destinations');
    }
    origins.forEach((o, i) => assertLatLng(o, `origins[${i}]`));
    destinations.forEach((d, i) => assertLatLng(d, `destinations[${i}]`));

    const elements = await getMapsProvider().computeRouteMatrix(origins, destinations);
    return { elements, provider: getMapsProvider().name };
  }

  async autocomplete(input: {
    query: string;
    sessionToken?: string;
    lat?: number;
    lng?: number;
    radiusMeters?: number;
  }) {
    const query = input.query.trim();
    if (query.length < 2) return { suggestions: [], sessionToken: input.sessionToken ?? null };
    if (query.length > 120) throw AppError.badRequest('Query too long');

    // Bias toward the rider when we have GPS. Never restrict results to Hyderabad.
    const bias =
      input.lat != null && input.lng != null ? { lat: input.lat, lng: input.lng } : undefined;

    const suggestions = await getMapsProvider().autocompletePlaces({
      query,
      sessionToken: input.sessionToken,
      locationBias: bias,
      radiusMeters: input.radiusMeters ?? 50_000,
    });

    return {
      suggestions,
      sessionToken: input.sessionToken ?? null,
      provider: getMapsProvider().name,
    };
  }

  async placeDetails(placeId: string, sessionToken?: string) {
    if (!placeId.trim()) throw AppError.badRequest('placeId is required');

    const cached = await routeCacheService.getPlaceDetails(placeId);
    if (cached) return { ...cached, cached: true };

    const details = await getMapsProvider().getPlaceDetails({ placeId, sessionToken });
    if (!details) throw AppError.notFound('Place not found');
    await routeCacheService.setPlaceDetails(placeId, details);
    return { ...details, cached: false };
  }

  async geocode(address: string) {
    const trimmed = address.trim();
    if (trimmed.length < 3) throw AppError.badRequest('address is required');

    const cached = await routeCacheService.getGeocode(trimmed);
    if (cached) return { location: cached, address: trimmed, cached: true };

    const location = await getMapsProvider().geocode(trimmed);
    if (!location) throw AppError.notFound('Address could not be geocoded');
    await routeCacheService.setGeocode(trimmed, location);
    return { location, address: trimmed, cached: false };
  }

  async reverseGeocode(lat: number, lng: number) {
    assertLatLng({ lat, lng }, 'point');

    const cached = await routeCacheService.getReverseGeocode({ lat, lng });
    if (cached) return { ...cached, cached: true };

    const result = await getMapsProvider().reverseGeocode({ lat, lng });
    if (!result) throw AppError.notFound('No address found for coordinates');
    await routeCacheService.setReverseGeocode({ lat, lng }, result);
    return { ...result, cached: false };
  }

  async estimateEta(origin: LatLng, destination: LatLng) {
    const route = await this.computeRoute(origin, destination);
    return {
      distanceMeters: route.distanceMeters,
      distanceKm: route.distanceKm,
      durationSeconds: route.durationSeconds,
      durationMinutes: route.durationMinutes,
      durationInTrafficSeconds: route.durationInTrafficSeconds ?? route.durationSeconds,
      provider: route.provider,
      cached: route.cached,
    };
  }

  serviceArea() {
    return serviceAreaPolicy();
  }

  async serviceability(lat: number, lng: number) {
    assertLatLng({ lat, lng }, 'point');
    return checkServiceabilityAsync(lat, lng);
  }

  async assertPickup(lat: number, lng: number) {
    assertLatLng({ lat, lng }, 'pickup');
    return assertServiceableAsync(lat, lng, 'Pickup');
  }

  async rideRoute(rideId: string, requester: { customerId?: string; pilotId?: string; adminId?: string }) {
    const ride = await prisma.ride.findUnique({
      where: { id: rideId },
      select: {
        id: true,
        customerId: true,
        pilotId: true,
        pickupLat: true,
        pickupLng: true,
        dropLat: true,
        dropLng: true,
        status: true,
      },
    });
    if (!ride) throw AppError.notFound('Ride not found');

    const allowed =
      Boolean(requester.adminId) ||
      (requester.customerId && requester.customerId === ride.customerId) ||
      (requester.pilotId && requester.pilotId === ride.pilotId);
    if (!allowed) throw AppError.forbidden();

    const origin = { lat: Number(ride.pickupLat), lng: Number(ride.pickupLng) };
    const destination = { lat: Number(ride.dropLat), lng: Number(ride.dropLng) };
    const route = await this.computeRoute(origin, destination);

    return {
      rideId: ride.id,
      status: ride.status,
      pickup: origin,
      drop: destination,
      ...route,
    };
  }
}

export const mapsService = new MapsService();

import { googleMapsServerApiKey } from '../../config/env';
import { logger } from '../../config/logger';
import { AppError } from '../../common/errors/AppError';
import { partsFromGoogleComponents } from './addressParts';
import { DevelopmentMapsProvider } from './development.maps';
import type {
  GeocodeResult,
  LatLng,
  MapsProvider,
  PlaceDetails,
  PlaceSuggestion,
  RouteMatrixElement,
  RouteResult,
} from './types';

const ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const MATRIX_URL = 'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix';
const PLACES_AUTOCOMPLETE_URL = 'https://places.googleapis.com/v1/places:autocomplete';
const GEOCODE_URL = 'https://maps.googleapis.com/maps/api/geocode/json';

export class GoogleMapsProvider implements MapsProvider {
  readonly name = 'google';
  private fallback = new DevelopmentMapsProvider();

  private get key(): string {
    return googleMapsServerApiKey();
  }

  async getRoute(
    origin: LatLng,
    destination: LatLng,
    options?: { departureTime?: Date },
  ): Promise<RouteResult> {
    if (!this.key) {
      throw AppError.badRequest('Google Maps server key is not configured', { code: 'MAPS_UNAVAILABLE' });
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);

    try {
      const departure = options?.departureTime;
      const useFutureDeparture =
        departure instanceof Date &&
        !Number.isNaN(departure.getTime()) &&
        departure.getTime() > Date.now() + 60_000;

      const response = await fetch(ROUTES_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': this.key,
          'X-Goog-FieldMask':
            'routes.duration,routes.staticDuration,routes.distanceMeters,routes.polyline.encodedPolyline',
        },
        body: JSON.stringify({
          origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } },
          destination: {
            location: { latLng: { latitude: destination.lat, longitude: destination.lng } },
          },
          travelMode: 'DRIVE',
          routingPreference: 'TRAFFIC_AWARE',
          polylineQuality: 'OVERVIEW',
          languageCode: 'en',
          regionCode: 'IN',
          ...(useFutureDeparture
            ? { departureTime: departure.toISOString() }
            : {}),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = await safeText(response);
        logger.warn({ status: response.status, body: body.slice(0, 300) }, 'Google Routes API failed');
        throw new AppError(
          'Route calculation is unavailable. Enable the Routes API on the server Maps key.',
          503,
          'MAPS_UNAVAILABLE',
        );
      }

      const data = (await response.json()) as {
        routes?: Array<{
          distanceMeters?: number;
          duration?: string;
          staticDuration?: string;
          polyline?: { encodedPolyline?: string };
        }>;
      };

      const route = data.routes?.[0];
      if (!route?.distanceMeters || !route.duration) {
        throw new AppError('No driving route between these locations.', 404, 'NOT_FOUND');
      }

      const durationSeconds = parseDurationSeconds(route.duration);
      const staticSeconds = route.staticDuration
        ? parseDurationSeconds(route.staticDuration)
        : durationSeconds;

      return {
        distanceMeters: route.distanceMeters,
        durationSeconds,
        durationInTrafficSeconds: durationSeconds,
        polyline: route.polyline?.encodedPolyline,
        provider: 'google',
        // Prefer traffic-aware duration as primary ETA; keep static for diagnostics via durationSeconds vs static.
        ...(staticSeconds !== durationSeconds ? {} : {}),
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      logger.warn({ err: error }, 'Google Routes API error');
      throw new AppError('Route calculation failed. Try again.', 503, 'MAPS_UNAVAILABLE');
    } finally {
      clearTimeout(timeout);
    }
  }

  async getDistanceMatrix(
    origins: LatLng[],
    destinations: LatLng[],
  ): Promise<Array<{ distanceMeters: number; durationSeconds: number }>> {
    const matrix = await this.computeRouteMatrix(origins, destinations);
    return matrix.map((el) => ({
      distanceMeters: el.distanceMeters,
      durationSeconds: el.durationSeconds,
    }));
  }

  async computeRouteMatrix(
    origins: LatLng[],
    destinations: LatLng[],
  ): Promise<RouteMatrixElement[]> {
    if (!this.key || origins.length === 0 || destinations.length === 0) {
      return this.fallback.computeRouteMatrix(origins, destinations);
    }
    if (origins.length * destinations.length > 100) {
      throw AppError.badRequest('Route matrix limited to 100 origin×destination elements');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);

    try {
      const response = await fetch(MATRIX_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': this.key,
          'X-Goog-FieldMask':
            'originIndex,destinationIndex,duration,distanceMeters,status,condition',
        },
        body: JSON.stringify({
          origins: origins.map((o) => ({
            waypoint: { location: { latLng: { latitude: o.lat, longitude: o.lng } } },
          })),
          destinations: destinations.map((d) => ({
            waypoint: { location: { latLng: { latitude: d.lat, longitude: d.lng } } },
          })),
          travelMode: 'DRIVE',
          routingPreference: 'TRAFFIC_AWARE',
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        logger.warn({ status: response.status }, 'Google Route Matrix failed; using fallback');
        return this.fallback.computeRouteMatrix(origins, destinations);
      }

      // Route Matrix streams NDJSON elements.
      const text = await response.text();
      const lines = text
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);

      const elements: RouteMatrixElement[] = [];
      for (const line of lines) {
        try {
          const row = JSON.parse(line) as {
            originIndex?: number;
            destinationIndex?: number;
            distanceMeters?: number;
            duration?: string;
            status?: string;
            condition?: string;
          };
          const ok =
            row.condition === 'ROUTE_EXISTS' ||
            (!row.status && row.distanceMeters != null && row.duration != null);
          elements.push({
            originIndex: row.originIndex ?? 0,
            destinationIndex: row.destinationIndex ?? 0,
            distanceMeters: row.distanceMeters ?? 0,
            durationSeconds: row.duration ? parseDurationSeconds(row.duration) : 0,
            status: ok ? 'OK' : 'ZERO_RESULTS',
          });
        } catch {
          // skip malformed line
        }
      }

      if (elements.length === 0) {
        return this.fallback.computeRouteMatrix(origins, destinations);
      }
      return elements;
    } catch (error) {
      logger.warn({ err: error }, 'Google Route Matrix error; using fallback');
      return this.fallback.computeRouteMatrix(origins, destinations);
    } finally {
      clearTimeout(timeout);
    }
  }

  async geocode(address: string): Promise<LatLng | null> {
    const result = await this.geocodeFull(address);
    return result?.location ?? null;
  }

  async reverseGeocode(point: LatLng): Promise<GeocodeResult | null> {
    if (!this.key) return this.fallback.reverseGeocode(point);

    const url = new URL(GEOCODE_URL);
    url.searchParams.set('latlng', `${point.lat},${point.lng}`);
    url.searchParams.set('key', this.key);
    url.searchParams.set('language', 'en');
    url.searchParams.set('region', 'in');

    try {
      const response = await fetch(url);
      if (!response.ok) {
        logger.warn({ status: response.status }, 'Google reverse geocode failed');
        return this.fallback.reverseGeocode(point);
      }
      const data = (await response.json()) as {
        status?: string;
        results?: Array<{
          formatted_address?: string;
          place_id?: string;
          address_components?: Array<{ long_name?: string; types?: string[] }>;
          geometry?: { location?: { lat: number; lng: number } };
        }>;
      };
      const first = data.results?.[0];
      if (!first?.formatted_address || !first.geometry?.location) {
        return this.fallback.reverseGeocode(point);
      }
      return {
        formattedAddress: first.formatted_address,
        location: { lat: first.geometry.location.lat, lng: first.geometry.location.lng },
        placeId: first.place_id,
        ...partsFromGoogleComponents(first.address_components),
      };
    } catch (error) {
      logger.warn({ err: error }, 'Google reverse geocode error');
      return this.fallback.reverseGeocode(point);
    }
  }

  async autocompletePlaces(input: {
    query: string;
    sessionToken?: string;
    locationBias?: LatLng;
    radiusMeters?: number;
  }): Promise<PlaceSuggestion[]> {
    const query = input.query.trim();
    if (!query) return [];
    if (!this.key) {
      throw new AppError('Google Maps server key is not configured', 503, 'MAPS_UNAVAILABLE');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8_000);

    try {
      const body: Record<string, unknown> = {
        input: query,
        languageCode: 'en',
        regionCode: 'IN',
        includedRegionCodes: ['in'],
      };
      if (input.sessionToken) body.sessionToken = input.sessionToken;
      if (input.locationBias) {
        body.locationBias = {
          circle: {
            center: {
              latitude: input.locationBias.lat,
              longitude: input.locationBias.lng,
            },
            radius: input.radiusMeters ?? 40_000,
          },
        };
      }

      const response = await fetch(PLACES_AUTOCOMPLETE_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': this.key,
          'X-Goog-FieldMask':
            'suggestions.placePrediction.placeId,suggestions.placePrediction.text,suggestions.placePrediction.structuredFormat',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errBody = await safeText(response);
        logger.warn({ status: response.status, body: errBody.slice(0, 300) }, 'Places Autocomplete failed');
        throw new AppError(
          response.status === 403
            ? 'Place search is unavailable. Enable Places API (New) on the server Maps key.'
            : 'Place search failed. Try again.',
          503,
          'MAPS_UNAVAILABLE',
        );
      }

      const data = (await response.json()) as {
        suggestions?: Array<{
          placePrediction?: {
            placeId?: string;
            text?: { text?: string };
            structuredFormat?: {
              mainText?: { text?: string };
              secondaryText?: { text?: string };
            };
          };
        }>;
      };

      return (data.suggestions ?? [])
        .map((s) => s.placePrediction)
        .filter((p): p is NonNullable<typeof p> => Boolean(p?.placeId))
        .map((p) => ({
          placeId: p.placeId!,
          primaryText: p.structuredFormat?.mainText?.text ?? p.text?.text ?? '',
          secondaryText: p.structuredFormat?.secondaryText?.text ?? '',
          fullText: p.text?.text ?? p.structuredFormat?.mainText?.text ?? '',
        }))
        .filter((p) => p.primaryText);
    } catch (error) {
      if (error instanceof AppError) throw error;
      logger.warn({ err: error }, 'Places Autocomplete error');
      throw new AppError('Place search failed. Try again.', 503, 'MAPS_UNAVAILABLE');
    } finally {
      clearTimeout(timeout);
    }
  }

  async getPlaceDetails(input: {
    placeId: string;
    sessionToken?: string;
  }): Promise<PlaceDetails | null> {
    if (!this.key) return this.fallback.getPlaceDetails(input);
    if (!input.placeId) return null;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8_000);

    try {
      const placeName = input.placeId.startsWith('places/')
        ? input.placeId
        : `places/${input.placeId}`;
      const url = new URL(`https://places.googleapis.com/v1/${placeName}`);
      if (input.sessionToken) url.searchParams.set('sessionToken', input.sessionToken);

      const response = await fetch(url, {
        method: 'GET',
        headers: {
          'X-Goog-Api-Key': this.key,
          'X-Goog-FieldMask': 'id,displayName,formattedAddress,location',
        },
        signal: controller.signal,
      });

      if (!response.ok) {
        logger.warn({ status: response.status }, 'Place Details failed');
        return this.fallback.getPlaceDetails(input);
      }

      const data = (await response.json()) as {
        id?: string;
        displayName?: { text?: string };
        formattedAddress?: string;
        location?: { latitude?: number; longitude?: number };
      };

      if (
        data.location?.latitude == null ||
        data.location?.longitude == null ||
        !data.formattedAddress
      ) {
        return null;
      }

      return {
        placeId: (data.id ?? input.placeId).replace(/^places\//, ''),
        name: data.displayName?.text ?? data.formattedAddress,
        formattedAddress: data.formattedAddress,
        location: { lat: data.location.latitude, lng: data.location.longitude },
      };
    } catch (error) {
      logger.warn({ err: error }, 'Place Details error');
      return this.fallback.getPlaceDetails(input);
    } finally {
      clearTimeout(timeout);
    }
  }

  private async geocodeFull(address: string): Promise<GeocodeResult | null> {
    if (!this.key) return null;
    const url = new URL(GEOCODE_URL);
    url.searchParams.set('address', address);
    url.searchParams.set('key', this.key);
    url.searchParams.set('language', 'en');
    url.searchParams.set('region', 'in');

    const response = await fetch(url);
    if (!response.ok) {
      throw new AppError('Geocoding failed', 502, 'INTERNAL_ERROR');
    }

    const data = (await response.json()) as {
      results?: Array<{
        formatted_address?: string;
        place_id?: string;
        geometry: { location: { lat: number; lng: number } };
      }>;
    };
    const first = data.results?.[0];
    if (!first) return null;
    return {
      formattedAddress: first.formatted_address ?? address,
      location: { lat: first.geometry.location.lat, lng: first.geometry.location.lng },
      placeId: first.place_id,
    };
  }
}

function parseDurationSeconds(raw: string): number {
  return Number(raw.replace(/s$/i, ''));
}

async function safeText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return '';
  }
}

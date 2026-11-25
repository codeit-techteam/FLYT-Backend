import type {
  GeocodeResult,
  LatLng,
  MapsProvider,
  PlaceDetails,
  PlaceSuggestion,
  RouteMatrixElement,
  RouteResult,
} from './types';

/** Haversine-based development maps provider — no external API calls. */
export class DevelopmentMapsProvider implements MapsProvider {
  readonly name = 'development';

  async getRoute(
    origin: LatLng,
    destination: LatLng,
    _options?: { departureTime?: Date },
  ): Promise<RouteResult> {
    const distanceMeters = haversineMeters(origin, destination);
    // Assume average urban speed ~25 km/h
    const durationSeconds = Math.max(60, Math.round((distanceMeters / 1000 / 25) * 3600));
    return {
      distanceMeters,
      durationSeconds,
      durationInTrafficSeconds: durationSeconds,
      provider: 'development',
      // Straight-line encoded polyline so clients can still draw something offline.
      polyline: encodePolyline([origin, destination]),
    };
  }

  async getDistanceMatrix(
    origins: LatLng[],
    destinations: LatLng[],
  ): Promise<Array<{ distanceMeters: number; durationSeconds: number }>> {
    const results: Array<{ distanceMeters: number; durationSeconds: number }> = [];
    for (const origin of origins) {
      for (const destination of destinations) {
        const route = await this.getRoute(origin, destination);
        results.push({
          distanceMeters: route.distanceMeters,
          durationSeconds: route.durationSeconds,
        });
      }
    }
    return results;
  }

  async computeRouteMatrix(
    origins: LatLng[],
    destinations: LatLng[],
  ): Promise<RouteMatrixElement[]> {
    const elements: RouteMatrixElement[] = [];
    for (let oi = 0; oi < origins.length; oi++) {
      for (let di = 0; di < destinations.length; di++) {
        const route = await this.getRoute(origins[oi]!, destinations[di]!);
        elements.push({
          originIndex: oi,
          destinationIndex: di,
          distanceMeters: route.distanceMeters,
          durationSeconds: route.durationSeconds,
          status: 'OK',
        });
      }
    }
    return elements;
  }

  async geocode(_address: string): Promise<LatLng | null> {
    return null;
  }

  async reverseGeocode(point: LatLng): Promise<GeocodeResult | null> {
    return {
      formattedAddress: `${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`,
      location: point,
    };
  }

  async autocompletePlaces(input: {
    query: string;
  }): Promise<PlaceSuggestion[]> {
    const q = input.query.trim().toLowerCase();
    if (!q) return [];
    return DEVELOPMENT_PLACES.filter(
      (p) =>
        p.primaryText.toLowerCase().includes(q) ||
        p.secondaryText.toLowerCase().includes(q),
    );
  }

  async getPlaceDetails(input: { placeId: string }): Promise<PlaceDetails | null> {
    return DEVELOPMENT_PLACE_DETAILS[input.placeId] ?? null;
  }
}

function haversineMeters(a: LatLng, b: LatLng): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Minimal polyline encoder for two-point fallback geometry. */
function encodePolyline(points: LatLng[]): string {
  let lastLat = 0;
  let lastLng = 0;
  let result = '';
  for (const point of points) {
    const lat = Math.round(point.lat * 1e5);
    const lng = Math.round(point.lng * 1e5);
    result += encodeSigned(lat - lastLat);
    result += encodeSigned(lng - lastLng);
    lastLat = lat;
    lastLng = lng;
  }
  return result;
}

function encodeSigned(value: number): string {
  let s = value < 0 ? ~(value << 1) : value << 1;
  let out = '';
  while (s >= 0x20) {
    out += String.fromCharCode((0x20 | (s & 0x1f)) + 63);
    s >>= 5;
  }
  out += String.fromCharCode(s + 63);
  return out;
}

const DEVELOPMENT_PLACES: PlaceSuggestion[] = [
  {
    placeId: 'dev_hitech',
    primaryText: 'HITEC City',
    secondaryText: 'Madhapur, Hyderabad',
    fullText: 'HITEC City, Madhapur, Hyderabad',
  },
  {
    placeId: 'dev_gachibowli',
    primaryText: 'Gachibowli',
    secondaryText: 'Hyderabad, Telangana',
    fullText: 'Gachibowli, Hyderabad, Telangana',
  },
  {
    placeId: 'dev_airport',
    primaryText: 'Rajiv Gandhi International Airport',
    secondaryText: 'Shamshabad, Hyderabad',
    fullText: 'Rajiv Gandhi International Airport, Shamshabad, Hyderabad',
  },
];

const DEVELOPMENT_PLACE_DETAILS: Record<string, PlaceDetails> = {
  dev_hitech: {
    placeId: 'dev_hitech',
    name: 'HITEC City',
    formattedAddress: 'HITEC City, Madhapur, Hyderabad, Telangana',
    location: { lat: 17.4435, lng: 78.3772 },
  },
  dev_gachibowli: {
    placeId: 'dev_gachibowli',
    name: 'Gachibowli',
    formattedAddress: 'Gachibowli, Hyderabad, Telangana',
    location: { lat: 17.4401, lng: 78.3489 },
  },
  dev_airport: {
    placeId: 'dev_airport',
    name: 'Rajiv Gandhi International Airport',
    formattedAddress: 'Shamshabad, Hyderabad, Telangana 500409',
    location: { lat: 17.2403, lng: 78.4294 },
  },
};

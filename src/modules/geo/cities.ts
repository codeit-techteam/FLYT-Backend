/** Operating cities for heatmap, surge, and service-area checks. */

export type FlytCityId = 'hyderabad' | 'kolkata';

export type FlytCity = {
  id: FlytCityId;
  name: string;
  state: string;
  latitude: number;
  longitude: number;
  /** Inclusive operating radius used for GPS → city matching. */
  radiusKm: number;
  bounds: {
    northEast: { latitude: number; longitude: number };
    southWest: { latitude: number; longitude: number };
  };
  /** GeoJSON ring [lng, lat][] including the closing vertex. */
  polygonRing: Array<[number, number]>;
};

export const FLYT_CITIES: Record<FlytCityId, FlytCity> = {
  hyderabad: {
    id: 'hyderabad',
    name: 'Hyderabad',
    state: 'Telangana',
    latitude: 17.385,
    longitude: 78.4867,
    radiusKm: 60,
    bounds: {
      northEast: { latitude: 17.55, longitude: 78.55 },
      southWest: { latitude: 17.3, longitude: 78.3 },
    },
    polygonRing: [
      [78.3, 17.3],
      [78.55, 17.3],
      [78.55, 17.55],
      [78.3, 17.55],
      [78.3, 17.3],
    ],
  },
  kolkata: {
    id: 'kolkata',
    name: 'Kolkata',
    state: 'West Bengal',
    latitude: 22.5726,
    longitude: 88.3639,
    // Covers Howrah, Hooghly, Bandel, and Keota as well as the core city.
    radiusKm: 70,
    bounds: {
      northEast: { latitude: 23.05, longitude: 88.55 },
      southWest: { latitude: 22.25, longitude: 88.15 },
    },
    polygonRing: [
      [88.15, 22.25],
      [88.55, 22.25],
      [88.55, 23.05],
      [88.15, 23.05],
      [88.15, 22.25],
    ],
  },
};

export const FLYT_CITY_IDS = Object.keys(FLYT_CITIES) as FlytCityId[];

export function cityDisplayName(cityId: string): string {
  const city = FLYT_CITIES[cityId as FlytCityId];
  return city?.name ?? cityId;
}

export function servedCityNames(): string {
  return FLYT_CITY_IDS.map((id) => FLYT_CITIES[id].name).join(' and ');
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** Nearest configured city whose radius contains the point, or null. */
export function findCityForLatLng(lat: number, lng: number): FlytCity | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  let best: { city: FlytCity; km: number } | null = null;
  for (const city of Object.values(FLYT_CITIES)) {
    const km = haversineKm(lat, lng, city.latitude, city.longitude);
    if (km > city.radiusKm) continue;
    if (!best || km < best.km) best = { city, km };
  }
  return best?.city ?? null;
}

export function resolveCityIdFromLatLng(lat: number, lng: number): FlytCityId | null {
  return findCityForLatLng(lat, lng)?.id ?? null;
}

export function resolveCityIdFromBounds(bounds: {
  northEast: { latitude: number; longitude: number };
  southWest: { latitude: number; longitude: number };
}): FlytCityId | null {
  const lat = (bounds.northEast.latitude + bounds.southWest.latitude) / 2;
  const lng = (bounds.northEast.longitude + bounds.southWest.longitude) / 2;
  return resolveCityIdFromLatLng(lat, lng);
}

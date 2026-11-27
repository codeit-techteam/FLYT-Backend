/** Operating cities for heatmap, surge, and service-area checks. */

export type FlytCityId = string;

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

/** Compile-time / seed defaults. Prefer DB OperatingCity via findCityForLatLngAsync. */
export const FLYT_CITIES: Record<string, FlytCity> = {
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

export function getFlytCity(cityId: string): FlytCity | undefined {
  return (runtimeCities ?? FLYT_CITIES)[cityId] ?? FLYT_CITIES[cityId];
}

/** Throws when the city slug is unknown (admin filters / analytics). */
export function requireFlytCity(cityId: string): FlytCity {
  const city = getFlytCity(cityId);
  if (!city) {
    throw new Error(`Unknown cityId "${cityId}"`);
  }
  return city;
}

let runtimeCities: Record<string, FlytCity> | null = null;
let runtimeCitiesLoadedAt = 0;
const RUNTIME_TTL_MS = 60_000;

export function cityDisplayName(cityId: string): string {
  const map = runtimeCities ?? (FLYT_CITIES as Record<string, FlytCity>);
  return map[cityId]?.name ?? cityId;
}

export function servedCityNames(): string {
  const cities = Object.values(runtimeCities ?? FLYT_CITIES);
  if (cities.length === 0) return Object.values(FLYT_CITIES).map((c) => c.name).join(' and ');
  return cities.map((c) => c.name).join(' and ');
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

function matchCityFromMap(
  map: Record<string, FlytCity>,
  lat: number,
  lng: number,
): FlytCity | null {
  let best: { city: FlytCity; km: number } | null = null;
  for (const city of Object.values(map)) {
    const km = haversineKm(lat, lng, city.latitude, city.longitude);
    if (km > city.radiusKm) continue;
    if (!best || km < best.km) best = { city, km };
  }
  return best?.city ?? null;
}

/** Synchronous lookup against cached/runtime cities (falls back to seed constants). */
export function findCityForLatLng(lat: number, lng: number): FlytCity | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return matchCityFromMap(runtimeCities ?? FLYT_CITIES, lat, lng);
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

/** Refresh runtime city map from OperatingCity table (best-effort). */
export async function refreshRuntimeCities(): Promise<Record<string, FlytCity>> {
  try {
    const { serviceAreasService } = await import('../service-areas/service-areas.service');
    const map = await serviceAreasService.loadFlytCities();
    runtimeCities = map;
    runtimeCitiesLoadedAt = Date.now();
    return map;
  } catch {
    runtimeCities = { ...FLYT_CITIES };
    runtimeCitiesLoadedAt = Date.now();
    return runtimeCities;
  }
}

/** Async city lookup that prefers DB-backed operating cities. */
export async function findCityForLatLngAsync(lat: number, lng: number): Promise<FlytCity | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (!runtimeCities || Date.now() - runtimeCitiesLoadedAt > RUNTIME_TTL_MS) {
    await refreshRuntimeCities();
  }
  return matchCityFromMap(runtimeCities ?? FLYT_CITIES, lat, lng);
}

export function getRuntimeCities(): Record<string, FlytCity> {
  return runtimeCities ?? FLYT_CITIES;
}

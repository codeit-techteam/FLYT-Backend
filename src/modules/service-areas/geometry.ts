import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';

export type LngLat = [number, number];

export type GeoJsonPolygon = {
  type: 'Polygon';
  coordinates: LngLat[][];
};

export type GeometryValidationResult = {
  valid: boolean;
  errors: string[];
  warnings: string[];
  areaSqKm: number | null;
  center: { lat: number; lng: number } | null;
  ringPointCount: number;
  overlaps: Array<{ zoneId: string; code: string; name: string }>;
};

function isFiniteNumber(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

function closeRing(ring: LngLat[]): LngLat[] {
  if (ring.length === 0) return ring;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (!first || !last) return ring;
  if (first[0] === last[0] && first[1] === last[1]) return ring;
  return [...ring, [first[0], first[1]]];
}

/** Normalize and validate a GeoJSON Polygon object or string. */
export function parsePolygonInput(input: unknown): GeoJsonPolygon {
  let value = input;
  if (typeof input === 'string') {
    try {
      value = JSON.parse(input);
    } catch {
      throw AppError.validation('boundaryGeoJson must be valid JSON');
    }
  }

  if (!value || typeof value !== 'object') {
    throw AppError.validation('boundaryGeoJson must be a GeoJSON Polygon object');
  }

  const obj = value as { type?: string; coordinates?: unknown };
  if (obj.type !== 'Polygon' || !Array.isArray(obj.coordinates) || obj.coordinates.length === 0) {
    throw AppError.validation('boundaryGeoJson must be a GeoJSON Polygon with coordinates');
  }

  const outer = obj.coordinates[0];
  if (!Array.isArray(outer) || outer.length < 3) {
    throw AppError.validation('Polygon outer ring must have at least 3 positions');
  }

  const ring: LngLat[] = [];
  for (const pos of outer) {
    if (!Array.isArray(pos) || pos.length < 2 || !isFiniteNumber(pos[0]) || !isFiniteNumber(pos[1])) {
      throw AppError.validation('Polygon coordinates must be [lng, lat] number pairs');
    }
    const lng = pos[0];
    const lat = pos[1];
    if (lng < -180 || lng > 180 || lat < -90 || lat > 90) {
      throw AppError.validation('Polygon coordinates are out of valid WGS84 range');
    }
    ring.push([lng, lat]);
  }

  const closed = closeRing(ring);
  if (closed.length < 4) {
    throw AppError.validation('Polygon must have at least 3 distinct vertices (closed ring)');
  }

  return {
    type: 'Polygon',
    coordinates: [closed, ...obj.coordinates.slice(1).map((r) => {
      if (!Array.isArray(r)) return [] as LngLat[];
      const hole: LngLat[] = [];
      for (const pos of r) {
        if (!Array.isArray(pos) || pos.length < 2) continue;
        if (!isFiniteNumber(pos[0]) || !isFiniteNumber(pos[1])) continue;
        hole.push([pos[0], pos[1]]);
      }
      return closeRing(hole);
    }).filter((r) => r.length >= 4)],
  };
}

export function stringifyPolygon(polygon: GeoJsonPolygon): string {
  return JSON.stringify(polygon);
}

/** Shoelace area in km² (spherical approximation via projected meters is preferred via PostGIS). */
export function approximateAreaSqKm(ring: LngLat[]): number {
  if (ring.length < 4) return 0;
  const R = 6371;
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i += 1) {
    const a = ring[i];
    const b = ring[i + 1];
    if (!a || !b) continue;
    const [lng1, lat1] = a;
    const [lng2, lat2] = b;
    sum += ((lng2 * Math.PI) / 180 - (lng1 * Math.PI) / 180) *
      (2 + Math.sin((lat1 * Math.PI) / 180) + Math.sin((lat2 * Math.PI) / 180));
  }
  return Math.abs((sum * R * R) / 2);
}

export function ringCentroid(ring: LngLat[]): { lat: number; lng: number } {
  const pts = ring.slice(0, -1);
  if (pts.length === 0) return { lat: 0, lng: 0 };
  let lat = 0;
  let lng = 0;
  for (const [x, y] of pts) {
    lng += x;
    lat += y;
  }
  return { lat: lat / pts.length, lng: lng / pts.length };
}

/**
 * Validate polygon with PostGIS when available; fall back to local checks.
 * Also detects overlapping active zones in the same city.
 */
export async function validateZoneGeometry(params: {
  boundaryGeoJson: unknown;
  cityId?: string | null;
  excludeZoneId?: string;
}): Promise<GeometryValidationResult> {
  const errors: string[] = [];
  const warnings: string[] = [];
  let polygon: GeoJsonPolygon;
  try {
    polygon = parsePolygonInput(params.boundaryGeoJson);
  } catch (err) {
    return {
      valid: false,
      errors: [err instanceof Error ? err.message : 'Invalid polygon'],
      warnings: [],
      areaSqKm: null,
      center: null,
      ringPointCount: 0,
      overlaps: [],
    };
  }

  const ring = polygon.coordinates[0] ?? [];
  const ringPointCount = Math.max(0, ring.length - 1);
  let areaSqKm: number | null = approximateAreaSqKm(ring);
  let center: { lat: number; lng: number } | null = ringCentroid(ring);
  const geoJson = stringifyPolygon(polygon);

  try {
    const rows = await prisma.$queryRaw<
      Array<{
        is_valid: boolean;
        is_simple: boolean;
        area_sq_km: number | null;
        center_lat: number | null;
        center_lng: number | null;
      }>
    >`
      SELECT
        ST_IsValid(g) AS is_valid,
        ST_IsSimple(g) AS is_simple,
        ST_Area(g::geography) / 1000000.0 AS area_sq_km,
        ST_Y(ST_Centroid(g)) AS center_lat,
        ST_X(ST_Centroid(g)) AS center_lng
      FROM (
        SELECT ST_SetSRID(ST_GeomFromGeoJSON(${geoJson}::text), 4326) AS g
      ) s
    `;
    const row = rows[0];
    if (row) {
      if (!row.is_valid) errors.push('Polygon geometry is invalid (self-intersection or corrupt ring)');
      if (!row.is_simple) warnings.push('Polygon is not simple; simplify before enabling dispatch');
      if (row.area_sq_km != null) areaSqKm = Number(row.area_sq_km);
      if (row.center_lat != null && row.center_lng != null) {
        center = { lat: Number(row.center_lat), lng: Number(row.center_lng) };
      }
    }
  } catch {
    warnings.push('PostGIS validation unavailable; used approximate local checks only');
  }

  if (areaSqKm != null && areaSqKm <= 0.01) {
    errors.push('Polygon area is too small to be an operational zone');
  }
  if (areaSqKm != null && areaSqKm > 25000) {
    warnings.push('Polygon area is unusually large for a single operational zone');
  }

  const overlaps: Array<{ zoneId: string; code: string; name: string }> = [];
  if (params.cityId) {
    try {
      const overlapRows = params.excludeZoneId
        ? await prisma.$queryRaw<Array<{ id: string; code: string; name: string }>>`
            SELECT z.id, z.code, z.name
            FROM service_zones z
            WHERE z.city_id = ${params.cityId}
              AND z.geom IS NOT NULL
              AND z.id <> ${params.excludeZoneId}::uuid
              AND z.status <> 'INACTIVE'
              AND ST_Intersects(
                z.geom,
                ST_SetSRID(ST_GeomFromGeoJSON(${geoJson}::text), 4326)::geography
              )
            LIMIT 20
          `
        : await prisma.$queryRaw<Array<{ id: string; code: string; name: string }>>`
            SELECT z.id, z.code, z.name
            FROM service_zones z
            WHERE z.city_id = ${params.cityId}
              AND z.geom IS NOT NULL
              AND z.status <> 'INACTIVE'
              AND ST_Intersects(
                z.geom,
                ST_SetSRID(ST_GeomFromGeoJSON(${geoJson}::text), 4326)::geography
              )
            LIMIT 20
          `;
      for (const row of overlapRows) {
        overlaps.push({ zoneId: row.id, code: row.code, name: row.name });
      }
      if (overlaps.length > 0) {
        warnings.push(
          `Polygon overlaps ${overlaps.length} existing zone(s): ${overlaps.map((o) => o.code).join(', ')}`,
        );
      }
    } catch {
      // Overlap check optional when geom column missing
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    areaSqKm,
    center,
    ringPointCount,
    overlaps,
  };
}

/** Persist GeoJSON text and sync PostGIS geom + derived metrics. */
export async function syncZoneGeometry(zoneId: string, polygon: GeoJsonPolygon): Promise<{
  areaSqKm: number | null;
  centerLat: number | null;
  centerLng: number | null;
}> {
  const geoJson = stringifyPolygon(polygon);
  try {
    const rows = await prisma.$queryRaw<
      Array<{ area_sq_km: number | null; center_lat: number | null; center_lng: number | null }>
    >`
      UPDATE service_zones
      SET
        boundary_geojson = ${geoJson},
        geom = ST_SetSRID(ST_GeomFromGeoJSON(${geoJson}::text), 4326)::geography,
        center_lat = ST_Y(ST_Centroid(ST_SetSRID(ST_GeomFromGeoJSON(${geoJson}::text), 4326))),
        center_lng = ST_X(ST_Centroid(ST_SetSRID(ST_GeomFromGeoJSON(${geoJson}::text), 4326))),
        area_sq_km = ST_Area(ST_SetSRID(ST_GeomFromGeoJSON(${geoJson}::text), 4326)::geography) / 1000000.0,
        updated_at = NOW()
      WHERE id = ${zoneId}::uuid
      RETURNING area_sq_km, center_lat, center_lng
    `;
    const row = rows[0];
    return {
      areaSqKm: row?.area_sq_km != null ? Number(row.area_sq_km) : null,
      centerLat: row?.center_lat != null ? Number(row.center_lat) : null,
      centerLng: row?.center_lng != null ? Number(row.center_lng) : null,
    };
  } catch {
    const fallbackRing = polygon.coordinates[0] ?? [];
    const center = ringCentroid(fallbackRing);
    const areaSqKm = approximateAreaSqKm(fallbackRing);
    await prisma.serviceZone.update({
      where: { id: zoneId },
      data: {
        boundaryGeoJson: geoJson,
        centerLat: center.lat,
        centerLng: center.lng,
        areaSqKm,
      },
    });
    return { areaSqKm, centerLat: center.lat, centerLng: center.lng };
  }
}

/** Find the best matching active zone containing a point (PostGIS). */
export async function findZoneContainingPoint(params: {
  lat: number;
  lng: number;
  cityId?: string | null;
}): Promise<{ id: string; code: string; name: string; city: string; cityId: string | null } | null> {
  try {
    const rows = params.cityId
      ? await prisma.$queryRaw<
          Array<{ id: string; code: string; name: string; city: string; city_id: string | null }>
        >`
          SELECT z.id, z.code, z.name, z.city, z.city_id
          FROM service_zones z
          WHERE z.geom IS NOT NULL
            AND z.is_active = true
            AND z.status = 'ACTIVE'
            AND z.accepting_bookings = true
            AND z.city_id = ${params.cityId}
            AND ST_Covers(
              z.geom,
              ST_SetSRID(ST_MakePoint(${params.lng}, ${params.lat}), 4326)::geography
            )
          ORDER BY z.priority DESC, z.created_at ASC
          LIMIT 1
        `
      : await prisma.$queryRaw<
          Array<{ id: string; code: string; name: string; city: string; city_id: string | null }>
        >`
          SELECT z.id, z.code, z.name, z.city, z.city_id
          FROM service_zones z
          WHERE z.geom IS NOT NULL
            AND z.is_active = true
            AND z.status = 'ACTIVE'
            AND z.accepting_bookings = true
            AND ST_Covers(
              z.geom,
              ST_SetSRID(ST_MakePoint(${params.lng}, ${params.lat}), 4326)::geography
            )
          ORDER BY z.priority DESC, z.created_at ASC
          LIMIT 1
        `;
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      city: row.city,
      cityId: row.city_id,
    };
  } catch {
    return null;
  }
}

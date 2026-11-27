import { prisma } from '../../config/database';
import { logger } from '../../config/logger';
import { cityDisplayName } from '../geo/cities';

interface CachedZone {
  id: string;
  priority: number;
  ring: number[][] | null;
}

const cache = new Map<string, { at: number; zones: CachedZone[] }>();
const TTL_MS = 60_000;

function pointInRing(lat: number, lng: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0]!;
    const yi = ring[i]![1]!;
    const xj = ring[j]![0]!;
    const yj = ring[j]![1]!;
    const intersect =
      yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + Number.EPSILON) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

async function zonesForCity(cityId: string): Promise<CachedZone[]> {
  const hit = cache.get(cityId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.zones;
  const rows = await prisma.serviceZone.findMany({
    where: {
      isActive: true,
      OR: [
        { cityId },
        { city: { equals: cityDisplayName(cityId), mode: 'insensitive' } },
      ],
    },
    select: { id: true, priority: true, boundaryGeoJson: true, city: true },
  });
  const zones = rows.map((row) => {
    let ring: number[][] | null = null;
    if (row.boundaryGeoJson) {
      try {
        const geo = JSON.parse(row.boundaryGeoJson) as { coordinates?: number[][][] };
        ring = geo.coordinates?.[0] ?? null;
      } catch (error) {
        logger.warn({ err: error, zoneId: row.id }, 'Heatmap zone boundary could not be parsed');
      }
    }
    return { id: row.id, priority: row.priority, ring };
  });
  cache.set(cityId, { at: Date.now(), zones });
  return zones;
}

/** Highest-priority active zone whose boundary contains the point. */
export async function resolveZoneIdForPoint(
  cityId: string,
  latitude: number,
  longitude: number,
): Promise<string | null> {
  try {
    const zones = await zonesForCity(cityId);
    const matches = zones.filter((zone) => zone.ring && pointInRing(latitude, longitude, zone.ring));
    matches.sort((a, b) => b.priority - a.priority);
    return matches[0]?.id ?? null;
  } catch (error) {
    logger.warn({ err: error, cityId }, 'Heatmap zone lookup failed');
    return null;
  }
}

export function clearHeatmapZoneCache(): void {
  cache.clear();
}

import { prisma } from '../../config/database';
import { logger } from '../../config/logger';
import { FLYT_CITIES, FLYT_CITY_IDS, type FlytCityId } from '../geo/cities';

const CITY_HEATMAP_DEFAULTS = {
  resolution: 8,
  demandWindowSeconds: 300,
  pilotFreshnessSeconds: 60,
  greenThreshold: 0.5,
  yellowThreshold: 1.5,
  orangeThreshold: 3.0,
  redThreshold: 5.0,
  zeroSupplyIntensity: 'RED' as const,
  emaAlpha: 0.35,
  hysteresisMargin: 0.25,
  broadcastIntervalMs: 5000,
  snapshotIntervalSeconds: 60,
  enabled: true,
};

const ZONE_CODES: Record<FlytCityId, string> = {
  hyderabad: 'HYD_CENTRAL',
  kolkata: 'KOL_METRO',
};

const ZONE_NAMES: Record<FlytCityId, string> = {
  hyderabad: 'Hyderabad Central',
  kolkata: 'Kolkata Metro',
};

/** Distinct city ids that should be aggregated / snapshotted. */
export async function listHeatmapCityIds(): Promise<string[]> {
  const rows = await prisma.heatmapConfiguration.findMany({
    where: { enabled: true },
    distinct: ['cityId'],
    select: { cityId: true },
  });
  const ids = new Set<string>(FLYT_CITY_IDS);
  for (const row of rows) ids.add(row.cityId);
  return [...ids];
}

export async function ensureHeatmapCityRecords(): Promise<void> {
  for (const city of Object.values(FLYT_CITIES)) {
    await prisma.serviceZone.upsert({
      where: { code: ZONE_CODES[city.id] },
      create: {
        code: ZONE_CODES[city.id],
        name: ZONE_NAMES[city.id],
        city: city.name,
        isActive: true,
        boundaryGeoJson: JSON.stringify({
          type: 'Polygon',
          coordinates: [city.polygonRing],
        }),
      },
      update: {
        name: ZONE_NAMES[city.id],
        city: city.name,
        isActive: true,
        boundaryGeoJson: JSON.stringify({
          type: 'Polygon',
          coordinates: [city.polygonRing],
        }),
      },
    });

    const existing = await prisma.heatmapConfiguration.findFirst({
      where: { cityId: city.id, zoneId: null, categoryId: null },
    });
    if (!existing) {
      await prisma.heatmapConfiguration.create({
        data: { cityId: city.id, zoneId: null, categoryId: null, ...CITY_HEATMAP_DEFAULTS },
      });
    } else if (!existing.enabled) {
      await prisma.heatmapConfiguration.update({
        where: { id: existing.id },
        data: { enabled: true, resolution: 8 },
      });
    }
  }
  logger.info({ cities: FLYT_CITY_IDS }, 'Heatmap city records ensured');
}

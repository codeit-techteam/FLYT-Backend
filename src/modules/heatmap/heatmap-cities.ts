import { prisma } from '../../config/database';
import { logger } from '../../config/logger';
import { FLYT_CITIES, FLYT_CITY_IDS } from '../geo/cities';
import { ensureGlobalHeatmapConfig } from './heatmap.config';

const ZONE_CODES: Record<string, string> = {
  hyderabad: 'HYD_CENTRAL',
  kolkata: 'KOL_METRO',
};

const ZONE_NAMES: Record<string, string> = {
  hyderabad: 'Hyderabad Central',
  kolkata: 'Kolkata Metro',
};

/** Distinct city ids that should be aggregated / snapshotted. */
export async function listHeatmapCityIds(): Promise<string[]> {
  const rows = await prisma.heatmapConfiguration.findMany({
    where: { cityId: { not: null } },
    distinct: ['cityId'],
    select: { cityId: true },
  });
  const ids = new Set<string>(FLYT_CITY_IDS);
  for (const row of rows) {
    if (row.cityId) ids.add(row.cityId);
  }
  return [...ids];
}

export async function ensureHeatmapCityRecords(): Promise<void> {
  for (const city of Object.values(FLYT_CITIES)) {
    await prisma.serviceZone.upsert({
      where: { code: ZONE_CODES[city.id] ?? `${city.id.toUpperCase()}_CENTRAL` },
      create: {
        code: ZONE_CODES[city.id] ?? `${city.id.toUpperCase()}_CENTRAL`,
        name: ZONE_NAMES[city.id] ?? `${city.name} Central`,
        city: city.name,
        cityId: city.id,
        isActive: true,
        boundaryGeoJson: JSON.stringify({
          type: 'Polygon',
          coordinates: [city.polygonRing],
        }),
      },
      update: {
        name: ZONE_NAMES[city.id] ?? `${city.name} Central`,
        city: city.name,
        cityId: city.id,
        isActive: true,
        boundaryGeoJson: JSON.stringify({
          type: 'Polygon',
          coordinates: [city.polygonRing],
        }),
      },
    });

    const existing = await prisma.heatmapConfiguration.findFirst({
      where: { cityId: city.id, zoneId: null, categoryId: null, scope: 'CITY' },
    });
    if (!existing) {
      await prisma.heatmapConfiguration.create({
        data: {
          scope: 'CITY',
          scopeKey: `city:${city.id}`,
          cityId: city.id,
          zoneId: null,
          categoryId: null,
          version: 1,
        },
      });
    }
  }
  await ensureGlobalHeatmapConfig();
  logger.info({ cities: FLYT_CITY_IDS }, 'Heatmap city records ensured');
}

import { AvailabilityStatus, PilotStatus } from '@prisma/client';
import { prisma } from '../../../config/database';
import { logger } from '../../../config/logger';
import { getHeatmapConfig } from '../heatmap.config';
import { resolveCityIdFromLatLng } from '../../geo/cities';
import { HEATMAP_DEFAULT_CITY_ID } from '../heatmap.constants';
import { h3Service } from './h3.service';
import { heatmapCacheService } from './heatmap-cache.service';
import { heatmapAggregationService } from './heatmap-aggregation.service';

export class HeatmapSupplyService {
  /**
   * Update Pilot H3 cell membership for supply aggregation.
   * Only ONLINE + ACTIVE + fresh GPS + no active ride counts as supply.
   */
  async onPilotLocationUpdate(input: {
    pilotId: string;
    latitude: number;
    longitude: number;
    recordedAt?: Date;
    cityId?: string;
  }): Promise<void> {
    const cityId =
      input.cityId ??
      resolveCityIdFromLatLng(input.latitude, input.longitude) ??
      HEATMAP_DEFAULT_CITY_ID;
    const config = await getHeatmapConfig({ cityId });
    if (!config.enabled) return;

    const pilot = await prisma.pilot.findUnique({
      where: { id: input.pilotId },
      include: {
        availability: true,
        vehicles: {
          where: { status: 'ACTIVE', isPrimary: true },
          take: 1,
          include: { category: true },
        },
      },
    });

    if (!pilot) return;

    const categoryId = pilot.vehicles[0]?.categoryId;
    if (!categoryId) {
      await this.removePilot(input.pilotId, cityId);
      return;
    }

    const recordedAt = input.recordedAt ?? new Date();
    const freshnessMs = config.pilotFreshnessSeconds * 1000;
    const fresh = Date.now() - recordedAt.getTime() <= freshnessMs;

    const onActiveRide = await prisma.ride.findFirst({
      where: {
        pilotId: input.pilotId,
        status: { in: ['ACCEPTED', 'ARRIVED', 'IN_PROGRESS'] },
      },
      select: { id: true },
    });

    const eligible =
      pilot.status === PilotStatus.ACTIVE &&
      pilot.availability?.status === AvailabilityStatus.ONLINE &&
      fresh &&
      !onActiveRide;

    const h3CellId = h3Service.latLngToCell(
      input.latitude,
      input.longitude,
      config.resolution,
    );

    await prisma.heatmapPilotCell.upsert({
      where: { pilotId: input.pilotId },
      create: {
        pilotId: input.pilotId,
        h3CellId,
        resolution: config.resolution,
        categoryId,
        cityId,
        availabilityStatus: pilot.availability?.status ?? 'OFFLINE',
        locationTimestamp: recordedAt,
        isEligibleSupply: eligible,
      },
      update: {
        h3CellId,
        resolution: config.resolution,
        categoryId,
        cityId,
        availabilityStatus: pilot.availability?.status ?? 'OFFLINE',
        locationTimestamp: recordedAt,
        isEligibleSupply: eligible,
      },
    });

    const ttl = config.pilotFreshnessSeconds * 2;

    if (eligible) {
      await heatmapCacheService.addSupplyPilot(
        config.resolution,
        categoryId,
        h3CellId,
        input.pilotId,
        ttl,
      );
    } else {
      await heatmapCacheService.removeSupplyPilot(input.pilotId);
    }

    await heatmapCacheService.markCityDirty(cityId, h3CellId, categoryId);
    await heatmapCacheService.incrMetric('gps_events');

    void heatmapAggregationService
      .recalculateCell({
        cityId,
        categoryId,
        h3CellId,
        resolution: config.resolution,
      })
      .catch((err) => logger.warn({ err }, 'Heatmap supply recalculation failed'));
  }

  async onPilotAvailabilityChange(input: {
    pilotId: string;
    status: AvailabilityStatus;
    cityId?: string;
  }): Promise<void> {
    if (input.status === AvailabilityStatus.OFFLINE || input.status === AvailabilityStatus.BUSY) {
      const existing = await prisma.heatmapPilotCell.findUnique({
        where: { pilotId: input.pilotId },
        select: { cityId: true },
      });
      await this.removePilot(
        input.pilotId,
        input.cityId ?? existing?.cityId ?? HEATMAP_DEFAULT_CITY_ID,
      );
      return;
    }

    // ONLINE — wait for next GPS update to place the Pilot in a cell.
    const loc = await prisma.pilotLocation.findUnique({ where: { pilotId: input.pilotId } });
    if (loc) {
      await this.onPilotLocationUpdate({
        pilotId: input.pilotId,
        latitude: Number(loc.latitude),
        longitude: Number(loc.longitude),
        recordedAt: loc.recordedAt,
        cityId: input.cityId,
      });
    }
  }

  async removePilot(pilotId: string, cityId: string): Promise<void> {
    const removed = await heatmapCacheService.removeSupplyPilot(pilotId);
    await prisma.heatmapPilotCell.updateMany({
      where: { pilotId },
      data: { isEligibleSupply: false, availabilityStatus: 'OFFLINE' },
    });
    if (removed) {
      await heatmapCacheService.markCityDirty(cityId, removed.h3CellId, removed.categoryId);
      void heatmapAggregationService
        .recalculateCell({
          cityId,
          categoryId: removed.categoryId,
          h3CellId: removed.h3CellId,
          resolution: removed.resolution,
        })
        .catch(() => undefined);
    }
  }

  /** Rebuild eligible supply from PostGIS-backed pilot_locations. */
  async rebuildSupplyFromDb(cityId: string): Promise<number> {
    const config = await getHeatmapConfig({ cityId });
    const staleBefore = new Date(Date.now() - config.pilotFreshnessSeconds * 1000);

    const rows = await prisma.$queryRaw<
      Array<{
        pilot_id: string;
        latitude: number;
        longitude: number;
        recorded_at: Date;
        category_id: string;
      }>
    >`
      SELECT
        pl.pilot_id,
        pl.latitude::float8 AS latitude,
        pl.longitude::float8 AS longitude,
        pl.recorded_at,
        v.category_id
      FROM pilot_locations pl
      INNER JOIN pilots p ON p.id = pl.pilot_id
      INNER JOIN pilot_availability pa ON pa.pilot_id = p.id
      INNER JOIN LATERAL (
        SELECT v.category_id
        FROM vehicles v
        WHERE v.pilot_id = p.id AND v.status = 'ACTIVE' AND v.is_primary = true
        LIMIT 1
      ) v ON true
      WHERE
        p.status = ${PilotStatus.ACTIVE}::"PilotStatus"
        AND pa.status = ${AvailabilityStatus.ONLINE}::"AvailabilityStatus"
        AND pl.recorded_at >= ${staleBefore}
        AND NOT EXISTS (
          SELECT 1 FROM rides r
          WHERE r.pilot_id = p.id
            AND r.status IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
        )
    `;

    let count = 0;
    for (const row of rows) {
      const rowCity = resolveCityIdFromLatLng(row.latitude, row.longitude) ?? HEATMAP_DEFAULT_CITY_ID;
      if (rowCity !== cityId) continue;
      await this.onPilotLocationUpdate({
        pilotId: row.pilot_id,
        latitude: row.latitude,
        longitude: row.longitude,
        recordedAt: row.recorded_at,
        cityId,
      });
      count += 1;
    }
    return count;
  }
}

export const heatmapSupplyService = new HeatmapSupplyService();

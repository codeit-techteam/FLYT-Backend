import { HeatmapDemandEventType, type RideStatus } from '@prisma/client';
import { prisma } from '../../../config/database';
import { logger } from '../../../config/logger';
import { getHeatmapConfig, widestHeatmapWindow } from '../heatmap.config';
import { resolveCityIdFromLatLng } from '../../geo/cities';
import { HEATMAP_DEFAULT_CITY_ID } from '../heatmap.constants';
import { ACTIVE_DEMAND_RIDE_STATUSES } from '../heatmap.types';
import { h3Service } from './h3.service';
import { heatmapCacheService } from './heatmap-cache.service';
import { heatmapAggregationService } from './heatmap-aggregation.service';

const STATUS_TO_EVENT: Partial<Record<RideStatus, HeatmapDemandEventType>> = {
  REQUESTED: HeatmapDemandEventType.RIDE_REQUESTED,
  SEARCHING: HeatmapDemandEventType.RIDE_SEARCHING,
  OFFERED: HeatmapDemandEventType.RIDE_OFFERED,
  ACCEPTED: HeatmapDemandEventType.RIDE_ACCEPTED,
  CANCELLED: HeatmapDemandEventType.RIDE_CANCELLED,
  EXPIRED: HeatmapDemandEventType.RIDE_EXPIRED,
  NO_PILOT_FOUND: HeatmapDemandEventType.RIDE_NO_PILOT,
  COMPLETED: HeatmapDemandEventType.RIDE_COMPLETED,
};

const ACTIVATING: HeatmapDemandEventType[] = [
  HeatmapDemandEventType.RIDE_REQUESTED,
  HeatmapDemandEventType.RIDE_SEARCHING,
  HeatmapDemandEventType.RIDE_OFFERED,
];

const DEACTIVATING: HeatmapDemandEventType[] = [
  HeatmapDemandEventType.RIDE_ACCEPTED,
  HeatmapDemandEventType.RIDE_CANCELLED,
  HeatmapDemandEventType.RIDE_EXPIRED,
  HeatmapDemandEventType.RIDE_NO_PILOT,
  HeatmapDemandEventType.RIDE_COMPLETED,
];

export class HeatmapDemandService {
  /**
   * Idempotent ride-status → heatmap demand event.
   * Active unfulfilled demand = REQUESTED / SEARCHING / OFFERED only.
   */
  async onRideStatusChange(input: {
    rideId: string;
    status: RideStatus;
    pickupLat: number;
    pickupLng: number;
    categoryId: string;
    zoneId?: string | null;
    cityId?: string;
    occurredAt?: Date;
  }): Promise<void> {
    const eventType = STATUS_TO_EVENT[input.status];
    if (!eventType) return;

    const cityId =
      input.cityId ??
      resolveCityIdFromLatLng(Number(input.pickupLat), Number(input.pickupLng)) ??
      HEATMAP_DEFAULT_CITY_ID;
    const config = await getHeatmapConfig({
      cityId,
      categoryId: input.categoryId,
      zoneId: input.zoneId,
    });
    if (!config.enabled) return;

    const h3CellId = h3Service.latLngToCell(
      Number(input.pickupLat),
      Number(input.pickupLng),
      config.resolution,
    );
    const occurredAt = input.occurredAt ?? new Date();
    const isActiveDemand = ACTIVATING.includes(eventType);

    try {
      await prisma.heatmapDemandEvent.create({
        data: {
          rideId: input.rideId,
          h3CellId,
          resolution: config.resolution,
          categoryId: input.categoryId,
          cityId,
          zoneId: input.zoneId ?? null,
          eventType,
          isActiveDemand,
          occurredAt,
        },
      });
    } catch (error) {
      // Unique(rideId, eventType) — duplicate is a no-op (idempotent).
      if (isUniqueViolation(error)) {
        logger.debug({ rideId: input.rideId, eventType }, 'Heatmap demand event already processed');
        return;
      }
      throw error;
    }

    const ttl = config.demandWindowSeconds + 60;

    if (ACTIVATING.includes(eventType)) {
      await heatmapCacheService.addDemandRide(
        config.resolution,
        input.categoryId,
        h3CellId,
        input.rideId,
        ttl,
      );
      await heatmapCacheService.markCityDirty(cityId, h3CellId, input.categoryId);
      await heatmapCacheService.incrMetric('demand_events');
    }

    if (DEACTIVATING.includes(eventType)) {
      // Mark prior active events for this ride as inactive.
      await prisma.heatmapDemandEvent.updateMany({
        where: { rideId: input.rideId, isActiveDemand: true },
        data: { isActiveDemand: false },
      });
      const removed = await heatmapCacheService.removeDemandRide(input.rideId);
      if (removed) {
        await heatmapCacheService.markCityDirty(
          cityId,
          removed.h3CellId,
          removed.categoryId,
        );
      } else {
        await heatmapCacheService.markCityDirty(cityId, h3CellId, input.categoryId);
      }
      await heatmapCacheService.incrMetric('demand_events');
    }

    // Recalculate dirty cell promptly (batched broadcast happens separately).
    void heatmapAggregationService
      .recalculateCell({
        cityId,
        categoryId: input.categoryId,
        h3CellId,
        resolution: config.resolution,
      })
      .catch((err) => logger.warn({ err }, 'Heatmap cell recalculation failed'));
  }

  /** Rebuild active demand sets from authoritative DB (Redis recovery). */
  async rebuildActiveDemandFromDb(cityId: string): Promise<number> {
    const widest = await widestHeatmapWindow(cityId);
    const windowStart = new Date(Date.now() - widest.demandWindowSeconds * 1000);

    const activeRides = await prisma.ride.findMany({
      where: {
        status: { in: [...ACTIVE_DEMAND_RIDE_STATUSES] },
        requestedAt: { gte: windowStart },
      },
      select: {
        id: true,
        pickupLat: true,
        pickupLng: true,
        serviceCategoryId: true,
        zoneId: true,
        requestedAt: true,
      },
      take: 5000,
    });

    let count = 0;
    for (const ride of activeRides) {
      const rideCity =
        resolveCityIdFromLatLng(Number(ride.pickupLat), Number(ride.pickupLng)) ??
        HEATMAP_DEFAULT_CITY_ID;
      if (rideCity !== cityId) continue;
      const rideConfig = await getHeatmapConfig({
        cityId,
        categoryId: ride.serviceCategoryId,
        zoneId: ride.zoneId,
      });
      if (!rideConfig.enabled) continue;
      const ageSeconds = Math.floor((Date.now() - ride.requestedAt.getTime()) / 1000);
      if (ageSeconds > rideConfig.demandWindowSeconds) continue;
      const cell = h3Service.latLngToCell(
        Number(ride.pickupLat),
        Number(ride.pickupLng),
        rideConfig.resolution,
      );
      await heatmapCacheService.addDemandRide(
        rideConfig.resolution,
        ride.serviceCategoryId,
        cell,
        ride.id,
        rideConfig.demandWindowSeconds + 60,
      );
      await heatmapCacheService.markCityDirty(cityId, cell, ride.serviceCategoryId);
      count += 1;
    }
    return count;
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'P2002'
  );
}

export const heatmapDemandService = new HeatmapDemandService();

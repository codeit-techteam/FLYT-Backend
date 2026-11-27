import { AvailabilityStatus, Gender, PilotStatus, Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { getRedis } from '../../config/redis';
import { env } from '../../config/env';
import { AppError } from '../../common/errors/AppError';
import { logger } from '../../config/logger';
import {
  evaluateLocationUpdate,
  type AcceptedLocation,
  type PreviousPilotFix,
} from './location-validation';

export interface CachedPilotLocation extends PreviousPilotFix {
  speedMps?: number | null;
  accuracyM?: number | null;
  status?: string;
}

export interface MapSupplyPilot {
  id: string;
  latitude: number;
  longitude: number;
  heading: number | null;
  accuracyM: number | null;
  recordedAt: string;
  vehicleCategoryCode: string | null;
  gender: Gender;
}

export interface NearbyPilotRow {
  pilot_id: string;
  distance_m: number;
  latitude: number;
  longitude: number;
  recorded_at: Date;
  she_eligible: boolean;
  gender: Gender;
  rating_avg: number;
  category_id: string | null;
}

export class LocationsService {
  async updatePilotLocation(input: {
    pilotId: string;
    latitude: number;
    longitude: number;
    heading?: number | null;
    speedMps?: number | null;
    accuracyM?: number | null;
    recordedAt?: string | null;
  }): Promise<AcceptedLocation> {
    const availability = await prisma.pilotAvailability.findUnique({
      where: { pilotId: input.pilotId },
    });
    if (!availability || availability.status === AvailabilityStatus.OFFLINE) {
      throw AppError.badRequest('Pilot must be online to update location');
    }

    const previous = await this.getCachedPilotLocation(input.pilotId);
    const e = env();
    const decision = evaluateLocationUpdate(
      {
        latitude: input.latitude,
        longitude: input.longitude,
        heading: input.heading,
        speedMps: input.speedMps,
        accuracyM: input.accuracyM,
        recordedAt: input.recordedAt,
      },
      previous,
      Date.now(),
      {
        maxAccuracyM: e.LOCATION_MAX_ACCURACY_METERS,
        maxSpeedMps: e.LOCATION_MAX_SPEED_MPS,
        maxFixAgeMs: e.LOCATION_MAX_FIX_AGE_MS,
      },
    );
    if (!decision.accept) {
      throw AppError.badRequest(decision.reason);
    }

    const redis = getRedis();
    const payload: CachedPilotLocation = {
      lat: decision.latitude,
      lng: decision.longitude,
      heading: decision.heading,
      speedMps: decision.speedMps,
      accuracyM: decision.accuracyM,
      recordedAt: decision.recordedAt,
      status: decision.status,
    };
    const ttl = env().LOCATION_STALE_SECONDS * 2;

    if (decision.duplicate) {
      await redis.setex(`pilot:location:${input.pilotId}`, ttl, JSON.stringify(payload));
      return decision;
    }

    const recordedAt = new Date(decision.recordedAt);

    // Upsert Prisma mirror + PostGIS geography via parameterized raw SQL
    await prisma.$executeRaw`
      INSERT INTO pilot_locations (
        pilot_id, latitude, longitude, heading, speed_mps, accuracy_m, recorded_at, updated_at, geom
      ) VALUES (
        ${input.pilotId}::uuid,
        ${decision.latitude},
        ${decision.longitude},
        ${decision.heading},
        ${decision.speedMps},
        ${decision.accuracyM},
        ${recordedAt},
        ${recordedAt},
        ST_SetSRID(ST_MakePoint(${decision.longitude}, ${decision.latitude}), 4326)::geography
      )
      ON CONFLICT (pilot_id) DO UPDATE SET
        latitude = EXCLUDED.latitude,
        longitude = EXCLUDED.longitude,
        heading = EXCLUDED.heading,
        speed_mps = EXCLUDED.speed_mps,
        accuracy_m = EXCLUDED.accuracy_m,
        recorded_at = EXCLUDED.recorded_at,
        updated_at = EXCLUDED.updated_at,
        geom = EXCLUDED.geom
      WHERE pilot_locations.recorded_at IS NULL
         OR EXCLUDED.recorded_at >= pilot_locations.recorded_at
    `;

    await redis.setex(`pilot:location:${input.pilotId}`, ttl, JSON.stringify(payload));

    // Sample history (~every 30s) — retention policy enforced by cleanup job
    const lastHistory = await prisma.pilotLocationHistory.findFirst({
      where: { pilotId: input.pilotId },
      orderBy: { recordedAt: 'desc' },
    });

    if (!lastHistory || recordedAt.getTime() - lastHistory.recordedAt.getTime() >= 30_000) {
      await prisma.pilotLocationHistory.create({
        data: {
          pilotId: input.pilotId,
          latitude: decision.latitude,
          longitude: decision.longitude,
          heading: decision.heading,
          speedMps: decision.speedMps,
          recordedAt,
        },
      });
    }

    return decision;
  }

  /**
   * PostGIS nearby search — GiST spatial index on geography(Point,4326).
   * Hard-filters: online, active, verified, no active ride / pending offer,
   * optional She Mode eligibility (she_eligible + FEMALE + verification APPROVED) & category.
   *
   * She Mode eligibility is a HARD SQL filter — never a ranking weight.
   */
  async findNearbyPilots(input: {
    latitude: number;
    longitude: number;
    radiusMeters?: number;
    requireSheEligible?: boolean;
    /** Exact single category (legacy). Prefer vehicleCategoryIds for compatibility sets. */
    vehicleCategoryId?: string;
    /** Eligible pilot vehicle category UUIDs (exact + compatible). */
    vehicleCategoryIds?: string[];
    limit?: number;
  }): Promise<NearbyPilotRow[]> {
    this.validateCoordinates(input.latitude, input.longitude);

    const radius = input.radiusMeters ?? env().MATCHING_RADIUS_METERS;
    // Matching cutoff: stale always excluded; degraded optional via config.
    const matchMaxAgeSeconds = env().LOCATION_MATCH_ALLOW_DEGRADED
      ? env().LOCATION_STALE_SECONDS
      : env().LOCATION_DEGRADED_SECONDS;
    const staleBefore = new Date(Date.now() - matchMaxAgeSeconds * 1000);
    const limit = input.limit ?? 20;
    const requireShe = input.requireSheEligible ?? false;

    const categoryIds = [
      ...new Set(
        (input.vehicleCategoryIds?.length
          ? input.vehicleCategoryIds
          : input.vehicleCategoryId
            ? [input.vehicleCategoryId]
            : []
        ).filter(Boolean),
      ),
    ];

    const categoryFilter =
      categoryIds.length === 0
        ? Prisma.empty
        : Prisma.sql`AND v.category_id IN (${Prisma.join(
            categoryIds.map((id) => Prisma.sql`${id}::uuid`),
          )})`;

    // She Mode hard filter: admin-approved she_eligible + verified FEMALE profile.
    // Male / unverified / unflagged pilots are excluded before ranking.
    const sheFilter = requireShe
      ? Prisma.sql`
        AND p.she_eligible = true
        AND p.gender = ${Gender.FEMALE}::"Gender"
        AND pv.status = 'APPROVED'
      `
      : Prisma.empty;

    // Parameterized — never concatenate untrusted input
    const rows = await prisma.$queryRaw<NearbyPilotRow[]>`
      SELECT
        pl.pilot_id,
        ST_Distance(
          pl.geom,
          ST_SetSRID(ST_MakePoint(${input.longitude}, ${input.latitude}), 4326)::geography
        ) AS distance_m,
        pl.latitude::float8 AS latitude,
        pl.longitude::float8 AS longitude,
        pl.recorded_at,
        p.she_eligible,
        p.gender,
        p.rating_avg::float8 AS rating_avg,
        v.category_id
      FROM pilot_locations pl
      INNER JOIN pilots p ON p.id = pl.pilot_id
      INNER JOIN pilot_availability pa ON pa.pilot_id = p.id
      LEFT JOIN pilot_verifications pv ON pv.pilot_id = p.id
      LEFT JOIN LATERAL (
        SELECT v.category_id
        FROM vehicles v
        WHERE v.pilot_id = p.id AND v.status = 'ACTIVE' AND v.is_primary = true
        LIMIT 1
      ) v ON true
      WHERE
        p.status = ${PilotStatus.ACTIVE}::"PilotStatus"
        AND pa.status = ${AvailabilityStatus.ONLINE}::"AvailabilityStatus"
        AND pl.recorded_at >= ${staleBefore}
        AND ST_DWithin(
          pl.geom,
          ST_SetSRID(ST_MakePoint(${input.longitude}, ${input.latitude}), 4326)::geography,
          ${radius}
        )
        AND NOT EXISTS (
          SELECT 1 FROM rides r
          WHERE r.pilot_id = p.id
            AND r.status IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
        )
        AND NOT EXISTS (
          SELECT 1 FROM ride_offers ro
          WHERE ro.pilot_id = p.id
            AND ro.status = 'PENDING'
            AND ro.expires_at > NOW()
        )
        ${sheFilter}
        ${categoryFilter}
      ORDER BY distance_m ASC
      LIMIT ${limit}
    `;

    if (rows.length === 0) {
      // Diagnostic-only counts — explain empty candidate sets without mutating match rules.
      const diag = await prisma.$queryRaw<
        Array<{ online: bigint; fresh: bigint; in_radius: bigint }>
      >`
        SELECT
          COUNT(*) FILTER (
            WHERE p.status = ${PilotStatus.ACTIVE}::"PilotStatus"
              AND pa.status = ${AvailabilityStatus.ONLINE}::"AvailabilityStatus"
          )::bigint AS online,
          COUNT(*) FILTER (
            WHERE p.status = ${PilotStatus.ACTIVE}::"PilotStatus"
              AND pa.status = ${AvailabilityStatus.ONLINE}::"AvailabilityStatus"
              AND pl.recorded_at >= ${staleBefore}
          )::bigint AS fresh,
          COUNT(*) FILTER (
            WHERE p.status = ${PilotStatus.ACTIVE}::"PilotStatus"
              AND pa.status = ${AvailabilityStatus.ONLINE}::"AvailabilityStatus"
              AND pl.recorded_at >= ${staleBefore}
              AND ST_DWithin(
                pl.geom,
                ST_SetSRID(ST_MakePoint(${input.longitude}, ${input.latitude}), 4326)::geography,
                ${radius}
              )
          )::bigint AS in_radius
        FROM pilots p
        INNER JOIN pilot_availability pa ON pa.pilot_id = p.id
        LEFT JOIN pilot_locations pl ON pl.pilot_id = p.id
      `;
      const d = diag[0];
      logger.info(
        {
          event: 'NO_ELIGIBLE_PILOTS',
          reason:
            Number(d?.online ?? 0) === 0
              ? 'PILOT_OFFLINE'
              : Number(d?.fresh ?? 0) === 0
                ? 'PILOT_GPS_STALE'
                : Number(d?.in_radius ?? 0) === 0
                  ? 'OUT_OF_RADIUS'
                  : 'CATEGORY_OR_BUSY_FILTER',
          onlinePilots: Number(d?.online ?? 0),
          freshGpsPilots: Number(d?.fresh ?? 0),
          inRadiusPilots: Number(d?.in_radius ?? 0),
          radius,
          categoryIds,
          requireSheEligible: requireShe,
          staleBefore: staleBefore.toISOString(),
        },
        'Nearby pilot search returned zero candidates',
      );
    } else {
      logger.info(
        {
          event: 'PILOT_CANDIDATES_FOUND',
          count: rows.length,
          radius,
          categoryIds,
          requireSheEligible: requireShe,
          staleBefore: staleBefore.toISOString(),
        },
        'Nearby pilots found via PostGIS',
      );
    }
    return rows;
  }

  /**
   * Online pilots near a customer, for the pre-booking map.
   * Public fields only: position, heading, vehicle category, gender. No name, phone, or plate.
   */
  async listCustomerMapPilots(input: {
    latitude: number;
    longitude: number;
    radiusMeters?: number;
    limit?: number;
  }): Promise<MapSupplyPilot[]> {
    this.validateCoordinates(input.latitude, input.longitude);
    const radius = Math.min(input.radiusMeters ?? 4_000, 8_000);
    const limit = Math.min(input.limit ?? 24, 40);
    const staleBefore = new Date(Date.now() - env().LOCATION_STALE_SECONDS * 1000);

    const rows = await prisma.$queryRaw<
      Array<{
        pilot_id: string;
        latitude: number;
        longitude: number;
        heading: number | null;
        accuracy_m: number | null;
        recorded_at: Date;
        gender: Gender;
        category_code: string | null;
      }>
    >`
      SELECT
        pl.pilot_id,
        pl.latitude::float8 AS latitude,
        pl.longitude::float8 AS longitude,
        pl.heading::float8 AS heading,
        pl.accuracy_m::float8 AS accuracy_m,
        pl.recorded_at,
        p.gender,
        v.category_code
      FROM pilot_locations pl
      INNER JOIN pilots p ON p.id = pl.pilot_id
      INNER JOIN pilot_availability pa ON pa.pilot_id = p.id
      LEFT JOIN LATERAL (
        SELECT vc.code AS category_code
        FROM vehicles veh
        INNER JOIN vehicle_categories vc ON vc.id = veh.category_id
        WHERE veh.pilot_id = p.id AND veh.status = 'ACTIVE' AND veh.is_primary = true
        LIMIT 1
      ) v ON true
      WHERE
        p.status = ${PilotStatus.ACTIVE}::"PilotStatus"
        AND pa.status = ${AvailabilityStatus.ONLINE}::"AvailabilityStatus"
        AND pl.recorded_at >= ${staleBefore}
        AND pl.geom IS NOT NULL
        AND ST_DWithin(
          pl.geom,
          ST_SetSRID(ST_MakePoint(${input.longitude}, ${input.latitude}), 4326)::geography,
          ${radius}
        )
      ORDER BY ST_Distance(
        pl.geom,
        ST_SetSRID(ST_MakePoint(${input.longitude}, ${input.latitude}), 4326)::geography
      ) ASC
      LIMIT ${limit}
    `;

    return rows.map((row) => ({
      id: row.pilot_id,
      latitude: Number(row.latitude),
      longitude: Number(row.longitude),
      heading: row.heading == null ? null : Number(row.heading),
      accuracyM: row.accuracy_m == null ? null : Number(row.accuracy_m),
      recordedAt: new Date(row.recorded_at).toISOString(),
      vehicleCategoryCode: row.category_code,
      gender: row.gender,
    }));
  }

  async getCachedPilotLocation(pilotId: string): Promise<CachedPilotLocation | null> {
    const raw = await getRedis().get(`pilot:location:${pilotId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedPilotLocation;
    if (!Number.isFinite(parsed.lat) || !Number.isFinite(parsed.lng) || !parsed.recordedAt) return null;
    return parsed;
  }

  /** Redis first, then the PostGIS row. Does not authorize the caller. */
  async readLatestPilotFix(pilotId: string): Promise<CachedPilotLocation | null> {
    const cached = await this.getCachedPilotLocation(pilotId);
    if (cached) return cached;
    const row = await prisma.pilotLocation.findUnique({ where: { pilotId } });
    if (!row) return null;
    return {
      lat: Number(row.latitude),
      lng: Number(row.longitude),
      heading: row.heading == null ? null : Number(row.heading),
      speedMps: row.speedMps == null ? null : Number(row.speedMps),
      accuracyM: row.accuracyM == null ? null : Number(row.accuracyM),
      recordedAt: row.recordedAt.toISOString(),
    };
  }

  validateCoordinates(lat: number, lng: number): void {
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180 || (lat === 0 && lng === 0)) {
      throw AppError.badRequest('Invalid coordinates');
    }
    if (Number.isNaN(lat) || Number.isNaN(lng)) {
      throw AppError.badRequest('Coordinates must be numbers');
    }
  }
}

export const locationsService = new LocationsService();

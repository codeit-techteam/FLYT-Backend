import {
  DocumentStatus,
  PilotStatus,
  Prisma,
  UserStatus,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';
import { FLYT_CITY_IDS, requireFlytCity, type FlytCityId } from '../geo/cities';
import {
  cityPickupBounds,
  mergeRideWhere,
  parseAdminCityIdParam,
  pilotWithinCityWhere,
  ridePickupWithinCityWhere,
} from './ride-city-filter';
import {
  ACTIVE_RIDE_STATUSES,
  auditLogEventCategory,
  buildTwoHourActivityBuckets,
  COMPLETED_RIDE_STATUSES,
  computeDemandLevel,
  demandSupplyRatio,
  mapServiceCategoryToVehicleBucket,
  parseAnalyticsZoneSelection,
  peakHourLabels,
  ratePct,
  resolveAnalyticsDateRange,
  resolveGrossBookingValue,
  rideOutcomeRates,
  SEARCHING_RIDE_STATUSES,
  todayIstIsoDate,
  startOfIstDay,
  endOfIstDay,
} from './analytics-metrics';

const MIN_TRIP_SAMPLE = 3;

type DateRange = { from: Date; to: Date };

function resolveAdminRange(from?: string, to?: string): DateRange {
  try {
    return resolveAnalyticsDateRange(from, to);
  } catch (err) {
    throw AppError.validation(
      err instanceof Error ? err.message : 'Invalid from/to date range',
    );
  }
}

/**
 * Analytics ride scope.
 * When a zone is selected but historical rides lack zone_id (common data gap),
 * include null-zone rides inside the city bounds so city/zone KPIs are not
 * silently zeroed. Strict zone_id match still applies when zoneId is set and
 * rides are tagged.
 */
function rideScope(
  base: Prisma.RideWhereInput,
  cityId: FlytCityId | null,
  zoneId?: string | null,
): Prisma.RideWhereInput {
  let where = mergeRideWhere(base, cityId);
  if (zoneId && zoneId !== 'all') {
    where = {
      AND: [
        where,
        {
          OR: [{ zoneId }, { zoneId: null }],
        },
      ],
    };
  }
  return where;
}

type ZoneAggRow = {
  zone_id: string;
  total_rides: number;
  completed: number;
  cancelled: number;
  customers: number;
  pilots: number;
  gbv: number;
  active_rides: number;
  searching: number;
  online_pilots: number;
  pending_verifications: number;
  customers_onboarded: number;
  pilots_onboarded: number;
};

export type EnrichedZoneAnalyticsItem = {
  zoneId: string;
  code: string;
  name: string;
  city: string;
  ridesToday: number;
  ridesInRange: number;
  completedRides: number;
  cancelledRides: number;
  grossBookingValue: number;
  onlinePilots: number;
  pendingVerifications: number;
  customers: number;
  pilots: number;
  customersOnboardedInPeriod: number;
  pilotsOnboardedInPeriod: number;
  searching: number;
  active: number;
  demandLevel: ReturnType<typeof computeDemandLevel>;
};

export class AnalyticsBundleService {
  async getBundle(query: {
    cityId?: string;
    zoneId?: string;
    from?: string;
    to?: string;
  }) {
    const cityId = parseAdminCityIdParam(query.cityId);
    const selection = parseAnalyticsZoneSelection(query.zoneId);
    const { from, to } = resolveAdminRange(query.from, query.to);
    const period = { from: from.toISOString(), to: to.toISOString() };
    const today = todayIstIsoDate();
    const todayStart = startOfIstDay(today);
    const todayEnd = endOfIstDay(today);

    const zones = await this.loadOperationalZones(cityId);
    const zoneItems = cityId
      ? await loadZoneAggregates(cityId, from, to, todayStart, todayEnd, zones)
      : (
          await Promise.all(
            FLYT_CITY_IDS.map(async (id) => {
              const cityZones = zones.filter(
                (z) =>
                  z.city.toLowerCase() === requireFlytCity(id).name.toLowerCase(),
              );
              if (cityZones.length === 0) return [];
              return loadZoneAggregates(
                id,
                from,
                to,
                todayStart,
                todayEnd,
                cityZones,
              );
            }),
          )
        ).flat();

    const scopedZoneId = selection === 'all' ? null : selection;
    const [
      coreMetrics,
      hourCounts,
      onboardingTrend,
      vehicleRows,
      recentEvents,
      acceptanceRatePct,
      tripAverages,
    ] = await Promise.all([
      this.loadCoreMetrics(cityId, scopedZoneId, from, to),
      fetchRideHourCounts(cityId, scopedZoneId, from, to),
      buildOnboardingTrend(from, to, cityId, scopedZoneId),
      fetchVehicleDistribution(cityId, scopedZoneId, from, to),
      fetchRecentAuditEvents(15),
      fetchAcceptanceRate(cityId, scopedZoneId, from, to),
      fetchTripQualityAverages(cityId, scopedZoneId, from, to),
    ]);

    const selectedZone =
      selection !== 'all' ? zones.find((z) => z.id === selection) : undefined;
    if (selection !== 'all' && !selectedZone) {
      throw AppError.notFound('Zone not found for this selection');
    }

    const activeRideRequests = coreMetrics.activeRides;
    const onlinePilots = coreMetrics.currentlyOnline;
    const outcomeRates = rideOutcomeRates(coreMetrics.completed, coreMetrics.cancelled);
    const activity = buildTwoHourActivityBuckets(
      hourCounts.map((h) => ({ hour: h.hour, count: Number(h.count) })),
    );

    const analytics = {
      zoneId: selection,
      zoneName:
        selectedZone?.name ??
        (cityId ? `${requireFlytCity(cityId).name} (all zones)` : 'All cities'),
      status: 'active' as const,
      isDemo: false,
      period,
      customers: {
        totalRegistered: coreMetrics.customersTotalRegistered,
        onboardedInPeriod: coreMetrics.customersOnboardedInPeriod,
        pending: coreMetrics.customersPending,
        incomplete: 0,
        // Active-ish customers / registered (excludes deleted). Pending = SUSPENDED only.
        completionRatePct: ratePct(
          Math.max(
            0,
            coreMetrics.customersTotalRegistered -
              coreMetrics.customersPending,
          ),
          coreMetrics.customersTotalRegistered,
        ),
      },
      pilots: {
        totalRegistered: coreMetrics.pilotsTotalRegistered,
        onboardedInPeriod: coreMetrics.pilotsOnboardedInPeriod,
        pendingVerification: coreMetrics.pilotsPendingVerification,
        approvedReady: coreMetrics.pilotsApprovedReady,
        currentlyOnline: onlinePilots,
        onActiveTrip: coreMetrics.pilotsOnActiveTrip,
        completionRatePct: ratePct(
          coreMetrics.pilotsApprovedReady,
          coreMetrics.pilotsTotalRegistered,
        ),
      },
      rides: {
        totalRides: coreMetrics.totalRides,
        completed: coreMetrics.completed,
        active: activeRideRequests,
        cancelled: coreMetrics.cancelled,
        acceptanceRatePct,
        avgPickupMinutes: tripAverages.avgPickupMinutes,
        grossBookingValueInr: coreMetrics.gbv,
        ...outcomeRates,
        avgTripDistanceKm: tripAverages.avgTripDistanceKm,
        avgTripDurationMinutes: tripAverages.avgTripDurationMinutes,
      },
      demandSupply: {
        demandLevel: computeDemandLevel(activeRideRequests, onlinePilots),
        availableEligiblePilots: onlinePilots,
        activeRideRequests,
        demandSupplyRatio: demandSupplyRatio(activeRideRequests, onlinePilots),
        peakRideHours: peakHourLabels(
          hourCounts.map((h) => ({ hour: h.hour, count: Number(h.count) })),
        ),
        mostRequestedVehicleCategory: topVehicleCategory(vehicleRows),
      },
      activity,
      onboardingTrend,
      vehicleDistribution: vehicleRows,
      recentEvents,
    };

    const comparison = zoneItems.map((row) => ({
      zoneId: row.zoneId,
      zoneName: row.name,
      customersRegistered: row.customers,
      customersOnboardedInPeriod: row.customersOnboardedInPeriod,
      customersPending: 0,
      pilotsRegistered: row.pilots,
      pilotsOnboardedInPeriod: row.pilotsOnboardedInPeriod,
      pilotsPendingVerification: row.pendingVerifications,
      pilotsApproved: row.pilots,
      demandLevel: row.demandLevel,
    }));

    const report = zoneItems.map((row) => ({
      id: row.zoneId,
      zone: row.name,
      registeredCustomers: row.customers,
      customersOnboardedInPeriod: row.customersOnboardedInPeriod,
      registeredPilots: row.pilots,
      pilotsOnboardedInPeriod: row.pilotsOnboardedInPeriod,
      pilotsPendingVerification: row.pendingVerifications,
      onlinePilots: row.onlinePilots,
      totalRides: row.ridesInRange,
      completedRides: row.completedRides,
      cancelledRides: row.cancelledRides,
      grossBookingValueInr: row.grossBookingValue,
      demandLevel: row.demandLevel,
    }));

    return {
      mode: 'live' as const,
      isDemo: false,
      cityId: cityId ?? null,
      selection,
      period,
      zones: zones.map((z) => ({
        id: z.id,
        code: z.code,
        name: z.name,
        city: z.city,
        status: 'active' as const,
      })),
      analytics,
      comparison,
      report,
    };
  }

  async getEnrichedZoneAnalyticsItems(
    cityId: FlytCityId,
    from: Date,
    to: Date,
  ): Promise<EnrichedZoneAnalyticsItem[]> {
    const today = todayIstIsoDate();
    const todayStart = startOfIstDay(today);
    const todayEnd = endOfIstDay(today);
    const zones = await this.loadOperationalZones(cityId);
    return loadZoneAggregates(cityId, from, to, todayStart, todayEnd, zones);
  }

  private async loadOperationalZones(cityId: FlytCityId | null) {
    const cityName = cityId ? requireFlytCity(cityId).name : undefined;
    return prisma.serviceZone.findMany({
      where: {
        isActive: true,
        ...(cityName
          ? { city: { equals: cityName, mode: 'insensitive' } }
          : {}),
      },
      orderBy: [{ city: 'asc' }, { name: 'asc' }],
      select: { id: true, code: true, name: true, city: true },
    });
  }

  /** City- or zone-scoped KPI block for the selected analytics slice. */
  private async loadCoreMetrics(
    cityId: FlytCityId | null,
    zoneId: string | null,
    from: Date,
    to: Date,
  ) {
    const inRange = (extra: Prisma.RideWhereInput) =>
      rideScope({ ...extra, createdAt: { gte: from, lte: to } }, cityId, zoneId);

    const [
      totalRides,
      completed,
      cancelled,
      activeRides,
      gbvAgg,
      fareGbv,
      currentlyOnline,
      pilotsOnActiveTrip,
      pilotsTotalRegistered,
      pilotsOnboardedInPeriod,
      pilotsApprovedReady,
      pilotsPendingVerification,
      customersTotalRegistered,
      customersOnboardedInPeriod,
      customersPending,
    ] = await Promise.all([
      prisma.ride.count({
        where: inRange({}),
      }),
      prisma.ride.count({
        where: rideScope(
          {
            status: { in: [...COMPLETED_RIDE_STATUSES] },
            completedAt: { gte: from, lte: to },
          },
          cityId,
          zoneId,
        ),
      }),
      prisma.ride.count({
        where: rideScope(
          { status: 'CANCELLED', cancelledAt: { gte: from, lte: to } },
          cityId,
          zoneId,
        ),
      }),
      prisma.ride.count({
        where: rideScope(
          { status: { in: [...ACTIVE_RIDE_STATUSES] } },
          cityId,
          zoneId,
        ),
      }),
      prisma.payment.aggregate({
        _sum: { amount: true },
        where: {
          status: { in: ['CAPTURED', 'AUTHORIZED'] },
          createdAt: { gte: from, lte: to },
          ride: rideScope({}, cityId, zoneId),
        },
      }),
      sumCompletedRideFares(cityId, zoneId, from, to),
      countOnlinePilots(cityId, zoneId),
      prisma.ride.count({
        where: rideScope(
          {
            status: { in: ['ACCEPTED', 'ARRIVED', 'IN_PROGRESS'] },
            pilotId: { not: null },
          },
          cityId,
          zoneId,
        ),
      }),
      countPilotsRegistered(cityId, zoneId, from, to),
      countPilotsOnboardedInPeriod(cityId, zoneId, from, to),
      countPilotsApproved(cityId, zoneId, from, to),
      countPendingPilotVerifications(cityId, zoneId, from, to),
      countCustomersRegistered(cityId, zoneId, from, to),
      countCustomersOnboardedInPeriod(cityId, zoneId, from, to),
      countCustomersPending(cityId, zoneId),
    ]);

    return {
      totalRides,
      completed,
      cancelled,
      activeRides,
      gbv: resolveGrossBookingValue({
        paymentsTotal: Number(gbvAgg._sum.amount ?? 0),
        completedFareTotal: fareGbv,
      }),
      currentlyOnline,
      pilotsOnActiveTrip,
      pilotsTotalRegistered,
      pilotsOnboardedInPeriod,
      pilotsApprovedReady,
      pilotsPendingVerification,
      customersTotalRegistered,
      customersOnboardedInPeriod,
      customersPending,
    };
  }
}

/** SUM(COALESCE(final_fare, estimated_fare)) for completed-family rides by completedAt. */
async function sumCompletedRideFares(
  cityId: FlytCityId | null,
  zoneId: string | null,
  from: Date,
  to: Date,
): Promise<number> {
  const bounds = cityId ? cityPickupBounds(cityId) : null;
  const zoneSql =
    zoneId && zoneId !== 'all'
      ? Prisma.sql`AND (r.zone_id = ${zoneId}::uuid OR r.zone_id IS NULL)`
      : Prisma.empty;
  const citySql = bounds
    ? Prisma.sql`
        AND r.pickup_lat >= ${bounds.swLat}
        AND r.pickup_lat <= ${bounds.neLat}
        AND r.pickup_lng >= ${bounds.swLng}
        AND r.pickup_lng <= ${bounds.neLng}
      `
    : Prisma.empty;

  const rows = await prisma.$queryRaw<Array<{ gbv: number }>>`
    SELECT COALESCE(SUM(COALESCE(r.final_fare, r.estimated_fare)), 0)::float AS gbv
    FROM rides r
    WHERE r.status IN ('COMPLETED','PAYMENT_PENDING','PAID','SETTLED')
      AND r.completed_at >= ${from}
      AND r.completed_at <= ${to}
      ${citySql}
      ${zoneSql}
  `;
  return Number(rows[0]?.gbv ?? 0);
}

async function loadZoneAggregates(
  cityId: FlytCityId,
  from: Date,
  to: Date,
  todayStart: Date,
  todayEnd: Date,
  zones: Array<{ id: string; code: string; name: string; city: string }>,
): Promise<EnrichedZoneAnalyticsItem[]> {
  if (zones.length === 0) return [];

  const bounds = cityPickupBounds(cityId);
  const zoneIds = zones.map((z) => z.id);
  // When the city has a single active zone, attribute null-zone rides in-city to it.
  const soleZoneId = zones.length === 1 ? (zones[0]?.id ?? null) : null;
  const effectiveZone = soleZoneId
    ? Prisma.sql`COALESCE(r.zone_id, ${soleZoneId}::uuid)`
    : Prisma.sql`r.zone_id`;
  const inCity = Prisma.sql`
    r.pickup_lat >= ${bounds.swLat}
    AND r.pickup_lat <= ${bounds.neLat}
    AND r.pickup_lng >= ${bounds.swLng}
    AND r.pickup_lng <= ${bounds.neLng}
  `;
  const zoneMatch = soleZoneId
    ? Prisma.sql`(r.zone_id = ANY(${zoneIds}::uuid[]) OR r.zone_id IS NULL)`
    : Prisma.sql`r.zone_id = ANY(${zoneIds}::uuid[])`;

  const [aggRows, payGbvRows, fareGbvRows, pendingRows, ridesTodayRows] =
    await Promise.all([
      prisma.$queryRaw<
        Array<Omit<ZoneAggRow, 'gbv' | 'pending_verifications'>>
      >`
      SELECT
        ${effectiveZone} AS zone_id,
        COUNT(*) FILTER (
          WHERE r.created_at >= ${from} AND r.created_at <= ${to}
        )::int AS total_rides,
        COUNT(*) FILTER (
          WHERE r.status IN ('COMPLETED','PAYMENT_PENDING','PAID','SETTLED')
            AND r.completed_at >= ${from} AND r.completed_at <= ${to}
        )::int AS completed,
        COUNT(*) FILTER (
          WHERE r.status = 'CANCELLED'
            AND r.cancelled_at >= ${from} AND r.cancelled_at <= ${to}
        )::int AS cancelled,
        COUNT(DISTINCT r.customer_id) FILTER (
          WHERE r.created_at >= ${from} AND r.created_at <= ${to}
        )::int AS customers,
        COUNT(DISTINCT r.pilot_id) FILTER (
          WHERE r.pilot_id IS NOT NULL
            AND r.created_at >= ${from} AND r.created_at <= ${to}
        )::int AS pilots,
        COUNT(*) FILTER (
          WHERE r.status IN ('REQUESTED','SEARCHING','OFFERED','ACCEPTED','ARRIVED','IN_PROGRESS')
        )::int AS active_rides,
        COUNT(*) FILTER (
          WHERE r.status IN ('REQUESTED','SEARCHING','OFFERED')
        )::int AS searching,
        0::int AS online_pilots,
        COUNT(DISTINCT r.customer_id) FILTER (
          WHERE r.created_at >= ${from} AND r.created_at <= ${to}
        )::int AS customers_onboarded,
        COUNT(DISTINCT r.pilot_id) FILTER (
          WHERE r.pilot_id IS NOT NULL
            AND r.created_at >= ${from} AND r.created_at <= ${to}
        )::int AS pilots_onboarded
      FROM rides r
      WHERE ${zoneMatch}
        AND ${inCity}
      GROUP BY 1
    `,
      prisma.$queryRaw<Array<{ zone_id: string; gbv: number }>>`
      SELECT ${effectiveZone} AS zone_id, COALESCE(SUM(p.amount), 0)::float AS gbv
      FROM payments p
      INNER JOIN rides r ON r.id = p.ride_id
      WHERE p.status IN ('CAPTURED','AUTHORIZED')
        AND p.created_at >= ${from}
        AND p.created_at <= ${to}
        AND ${zoneMatch}
        AND ${inCity}
      GROUP BY 1
    `,
      prisma.$queryRaw<Array<{ zone_id: string; gbv: number }>>`
      SELECT ${effectiveZone} AS zone_id,
             COALESCE(SUM(COALESCE(r.final_fare, r.estimated_fare)), 0)::float AS gbv
      FROM rides r
      WHERE r.status IN ('COMPLETED','PAYMENT_PENDING','PAID','SETTLED')
        AND r.completed_at >= ${from}
        AND r.completed_at <= ${to}
        AND ${zoneMatch}
        AND ${inCity}
      GROUP BY 1
    `,
      prisma.$queryRaw<Array<{ zone_id: string; pending_verifications: number }>>`
      SELECT ${effectiveZone} AS zone_id, COUNT(DISTINCT pv.pilot_id)::int AS pending_verifications
      FROM pilot_verifications pv
      INNER JOIN rides r ON r.pilot_id = pv.pilot_id
      WHERE pv.status = 'PENDING'
        AND r.created_at >= ${from}
        AND r.created_at <= ${to}
        AND ${zoneMatch}
        AND ${inCity}
      GROUP BY 1
    `,
      prisma.$queryRaw<Array<{ zone_id: string; rides_today: number }>>`
      SELECT ${effectiveZone} AS zone_id, COUNT(*)::int AS rides_today
      FROM rides r
      WHERE r.created_at >= ${todayStart}
        AND r.created_at <= ${todayEnd}
        AND ${zoneMatch}
        AND ${inCity}
      GROUP BY 1
    `,
    ]);

  const aggByZone = new Map(aggRows.map((r) => [r.zone_id, r]));
  const payByZone = new Map(payGbvRows.map((r) => [r.zone_id, r.gbv]));
  const fareByZone = new Map(fareGbvRows.map((r) => [r.zone_id, r.gbv]));
  const pendingByZone = new Map(
    pendingRows.map((r) => [r.zone_id, r.pending_verifications]),
  );
  const todayByZone = new Map(ridesTodayRows.map((r) => [r.zone_id, r.rides_today]));

  // Zone polygons are not required: use city-scoped online pilots for each zone row.
  const cityOnline = await countOnlinePilots(cityId, null);

  return zones.map((zone) => {
    const row = aggByZone.get(zone.id);
    const active = row?.active_rides ?? 0;
    const online = cityOnline;
    return {
      zoneId: zone.id,
      code: zone.code,
      name: zone.name,
      city: zone.city,
      ridesToday: todayByZone.get(zone.id) ?? 0,
      ridesInRange: row?.total_rides ?? 0,
      completedRides: row?.completed ?? 0,
      cancelledRides: row?.cancelled ?? 0,
      grossBookingValue: resolveGrossBookingValue({
        paymentsTotal: payByZone.get(zone.id) ?? 0,
        completedFareTotal: fareByZone.get(zone.id) ?? 0,
      }),
      onlinePilots: online,
      pendingVerifications: pendingByZone.get(zone.id) ?? 0,
      customers: row?.customers ?? 0,
      pilots: row?.pilots ?? 0,
      customersOnboardedInPeriod: row?.customers_onboarded ?? 0,
      pilotsOnboardedInPeriod: row?.pilots_onboarded ?? 0,
      searching: row?.searching ?? 0,
      active,
      demandLevel: computeDemandLevel(active, online),
    };
  });
}

async function countOnlinePilots(
  cityId: FlytCityId | null,
  zoneId: string | null,
): Promise<number> {
  // Zone polygons are not used yet; zone-scoped online falls back to city GPS.
  // ONLINE ≠ dispatch-available (BUSY / stale GPS / unverified are separate).
  if (cityId) {
    return prisma.pilot.count({
      where: {
        availability: { status: 'ONLINE' },
        status: PilotStatus.ACTIVE,
        ...pilotWithinCityWhere(cityId),
      },
    });
  }
  if (zoneId) {
    return prisma.pilot.count({
      where: {
        availability: { status: 'ONLINE' },
        status: PilotStatus.ACTIVE,
        OR: [{ rides: { some: { zoneId } } }, { rides: { some: { zoneId: null } } }],
      },
    });
  }
  return prisma.pilot.count({
    where: {
      availability: { status: 'ONLINE' },
      status: PilotStatus.ACTIVE,
    },
  });
}

/**
 * Pending customers = non-ACTIVE, non-DELETED users.
 * DELETED accounts are excluded from both pending and registered totals.
 */
async function countCustomersPending(
  cityId: FlytCityId | null,
  zoneId: string | null,
): Promise<number> {
  if (!cityId && !zoneId) {
    return prisma.customer.count({
      where: {
        user: { status: { in: [UserStatus.SUSPENDED] } },
      },
    });
  }
  const rides = await prisma.ride.findMany({
    where: rideScope({}, cityId, zoneId),
    select: { customerId: true },
    distinct: ['customerId'],
  });
  const ids = rides.map((r) => r.customerId);
  if (ids.length === 0) return 0;
  return prisma.customer.count({
    where: {
      id: { in: ids },
      user: { status: { in: [UserStatus.SUSPENDED] } },
    },
  });
}

/** Distinct riders in city/zone scope; global non-deleted Customer.count when unscoped. */
async function countCustomersRegistered(
  cityId: FlytCityId | null,
  zoneId: string | null,
  _from: Date,
  _to: Date,
): Promise<number> {
  if (!cityId && !zoneId) {
    return prisma.customer.count({
      where: { user: { status: { not: UserStatus.DELETED } } },
    });
  }
  const rows = await prisma.ride.findMany({
    where: rideScope({}, cityId, zoneId),
    select: { customerId: true },
    distinct: ['customerId'],
  });
  if (rows.length === 0) return 0;
  return prisma.customer.count({
    where: {
      id: { in: rows.map((r) => r.customerId) },
      user: { status: { not: UserStatus.DELETED } },
    },
  });
}

/**
 * No city: customers created in range.
 * With city/zone: distinct customers on rides created in range (city bounds / zone).
 */
async function countCustomersOnboardedInPeriod(
  cityId: FlytCityId | null,
  zoneId: string | null,
  from: Date,
  to: Date,
): Promise<number> {
  if (!cityId && !zoneId) {
    return prisma.customer.count({
      where: {
        createdAt: { gte: from, lte: to },
        user: { status: { not: UserStatus.DELETED } },
      },
    });
  }
  const rows = await prisma.ride.findMany({
    where: rideScope({ createdAt: { gte: from, lte: to } }, cityId, zoneId),
    select: { customerId: true },
    distinct: ['customerId'],
  });
  if (rows.length === 0) return 0;
  return prisma.customer.count({
    where: {
      id: { in: rows.map((r) => r.customerId) },
      user: { status: { not: UserStatus.DELETED } },
    },
  });
}

async function countPilotsRegistered(
  cityId: FlytCityId | null,
  zoneId: string | null,
  from: Date,
  to: Date,
): Promise<number> {
  if (!cityId && !zoneId) {
    return prisma.pilot.count();
  }
  const rows = await prisma.ride.findMany({
    where: rideScope(
      { pilotId: { not: null }, ...(cityId || zoneId ? {} : {}) },
      cityId,
      zoneId,
    ),
    select: { pilotId: true },
    distinct: ['pilotId'],
  });
  return rows.length;
}

async function countPilotsOnboardedInPeriod(
  cityId: FlytCityId | null,
  zoneId: string | null,
  from: Date,
  to: Date,
): Promise<number> {
  if (!cityId && !zoneId) {
    return prisma.pilot.count({
      where: { createdAt: { gte: from, lte: to } },
    });
  }
  const rows = await prisma.ride.findMany({
    where: rideScope(
      { pilotId: { not: null }, createdAt: { gte: from, lte: to } },
      cityId,
      zoneId,
    ),
    select: { pilotId: true },
    distinct: ['pilotId'],
  });
  return rows.length;
}

async function countPilotsApproved(
  cityId: FlytCityId | null,
  _zoneId: string | null,
  _from: Date,
  _to: Date,
): Promise<number> {
  if (!cityId) {
    return prisma.pilot.count({ where: { status: PilotStatus.ACTIVE } });
  }
  const rows = await prisma.ride.findMany({
    where: mergeRideWhere({ pilotId: { not: null } }, cityId),
    select: { pilotId: true },
    distinct: ['pilotId'],
  });
  const ids = rows.map((r) => r.pilotId).filter(Boolean) as string[];
  if (ids.length === 0) return 0;
  return prisma.pilot.count({
    where: { id: { in: ids }, status: PilotStatus.ACTIVE },
  });
}

async function countPendingPilotVerifications(
  cityId: FlytCityId | null,
  zoneId: string | null,
  from: Date,
  to: Date,
): Promise<number> {
  if (!cityId && !zoneId) {
    return prisma.pilotVerification.count({
      where: { status: DocumentStatus.PENDING },
    });
  }
  const rideFilter = rideScope(
    { pilotId: { not: null }, createdAt: { gte: from, lte: to } },
    cityId,
    zoneId,
  );
  const rides = await prisma.ride.findMany({
    where: rideFilter,
    select: { pilotId: true },
    distinct: ['pilotId'],
  });
  const ids = rides.map((r) => r.pilotId).filter(Boolean) as string[];
  if (ids.length === 0) return 0;
  return prisma.pilotVerification.count({
    where: { pilotId: { in: ids }, status: DocumentStatus.PENDING },
  });
}

async function fetchRideHourCounts(
  cityId: FlytCityId | null,
  zoneId: string | null,
  from: Date,
  to: Date,
): Promise<Array<{ hour: number; count: bigint }>> {
  const bounds = cityId ? cityPickupBounds(cityId) : null;
  const zoneFilter = zoneId ? Prisma.sql`AND r.zone_id = ${zoneId}::uuid` : Prisma.empty;

  if (bounds) {
    return prisma.$queryRaw<Array<{ hour: number; count: bigint }>>`
      SELECT EXTRACT(HOUR FROM r.created_at AT TIME ZONE 'Asia/Kolkata')::int AS hour,
             COUNT(*)::bigint AS count
      FROM rides r
      WHERE r.created_at >= ${from}
        AND r.created_at <= ${to}
        AND r.pickup_lat >= ${bounds.swLat}
        AND r.pickup_lat <= ${bounds.neLat}
        AND r.pickup_lng >= ${bounds.swLng}
        AND r.pickup_lng <= ${bounds.neLng}
        ${zoneFilter}
      GROUP BY 1
      ORDER BY 1
    `;
  }

  return prisma.$queryRaw<Array<{ hour: number; count: bigint }>>`
    SELECT EXTRACT(HOUR FROM r.created_at AT TIME ZONE 'Asia/Kolkata')::int AS hour,
           COUNT(*)::bigint AS count
    FROM rides r
    WHERE r.created_at >= ${from} AND r.created_at <= ${to}
    ${zoneFilter}
    GROUP BY 1
    ORDER BY 1
  `;
}

async function buildOnboardingTrend(
  from: Date,
  to: Date,
  cityId: FlytCityId | null,
  zoneId: string | null,
): Promise<Array<{ date: string; customers: number; pilots: number }>> {
  if (cityId || zoneId) {
    const bounds = cityId ? cityPickupBounds(cityId) : null;
    const zoneSql = zoneId ? Prisma.sql`AND r.zone_id = ${zoneId}::uuid` : Prisma.empty;
    const citySql = bounds
      ? Prisma.sql`
          AND r.pickup_lat >= ${bounds.swLat}
          AND r.pickup_lat <= ${bounds.neLat}
          AND r.pickup_lng >= ${bounds.swLng}
          AND r.pickup_lng <= ${bounds.neLng}
        `
      : Prisma.empty;

    const rows = await prisma.$queryRaw<
      Array<{ day: Date; customers: bigint; pilots: bigint }>
    >`
      SELECT date_trunc('day', r.created_at) AS day,
             COUNT(DISTINCT r.customer_id)::bigint AS customers,
             COUNT(DISTINCT r.pilot_id) FILTER (WHERE r.pilot_id IS NOT NULL)::bigint AS pilots
      FROM rides r
      WHERE r.created_at >= ${from} AND r.created_at <= ${to}
        ${citySql}
        ${zoneSql}
      GROUP BY 1
      ORDER BY 1
    `;
    return rows.map((r) => ({
      date: new Date(r.day).toISOString().slice(0, 10),
      customers: Number(r.customers),
      pilots: Number(r.pilots),
    }));
  }

  const rows = await prisma.$queryRaw<
    Array<{ day: Date; customers: bigint; pilots: bigint }>
  >`
    SELECT day,
           COALESCE(c.cnt, 0)::bigint AS customers,
           COALESCE(p.cnt, 0)::bigint AS pilots
    FROM (
      SELECT generate_series(
        date_trunc('day', ${from}::timestamptz),
        date_trunc('day', ${to}::timestamptz),
        interval '1 day'
      ) AS day
    ) days
    LEFT JOIN (
      SELECT date_trunc('day', created_at) AS d, COUNT(*) AS cnt
      FROM customers
      WHERE created_at >= ${from} AND created_at <= ${to}
      GROUP BY 1
    ) c ON c.d = days.day
    LEFT JOIN (
      SELECT date_trunc('day', created_at) AS d, COUNT(*) AS cnt
      FROM pilots
      WHERE created_at >= ${from} AND created_at <= ${to}
      GROUP BY 1
    ) p ON p.d = days.day
    ORDER BY day
  `;

  return rows.map((r) => ({
    date: new Date(r.day).toISOString().slice(0, 10),
    customers: Number(r.customers),
    pilots: Number(r.pilots),
  }));
}

async function fetchVehicleDistribution(
  cityId: FlytCityId | null,
  zoneId: string | null,
  from: Date,
  to: Date,
) {
  const rows = await prisma.ride.groupBy({
    by: ['serviceCategoryId'],
    where: rideScope({ createdAt: { gte: from, lte: to } }, cityId, zoneId),
    _count: { _all: true },
  });
  if (rows.length === 0) return [];

  const categories = await prisma.serviceCategory.findMany({
    where: { id: { in: rows.map((r) => r.serviceCategoryId) } },
    select: { id: true, code: true },
  });
  const codeById = new Map(categories.map((c) => [c.id, c.code]));

  const bucketTotals = new Map<string, number>();
  let total = 0;
  for (const row of rows) {
    const code = codeById.get(row.serviceCategoryId) ?? '';
    const bucket = mapServiceCategoryToVehicleBucket(code);
    if (!bucket) continue;
    const count = row._count._all;
    total += count;
    bucketTotals.set(bucket, (bucketTotals.get(bucket) ?? 0) + count);
  }

  return [...bucketTotals.entries()].map(([category, rides]) => ({
    category,
    rides,
    sharePct: total > 0 ? Math.round((rides / total) * 1000) / 10 : 0,
  }));
}

function topVehicleCategory(
  rows: Array<{ category: string; rides: number }>,
): string | null {
  if (rows.length === 0) return null;
  return [...rows].sort((a, b) => b.rides - a.rides)[0]?.category ?? null;
}

async function fetchRecentAuditEvents(limit: number) {
  const logs = await prisma.auditLog.findMany({
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: {
      id: true,
      action: true,
      entityType: true,
      entityId: true,
      metadata: true,
      createdAt: true,
    },
  });

  return logs.map((log) => {
    const meta = log.metadata as { zoneId?: string } | null;
    return {
      id: log.id,
      zoneId: meta?.zoneId,
      at: log.createdAt.toISOString(),
      title: `${log.entityType}: ${log.action.replace(/_/g, ' ')}`,
      category: auditLogEventCategory(log.action, log.entityType),
    };
  });
}

/** ACCEPTED / (ACCEPTED+REJECTED+EXPIRED+CANCELLED) for offers tied to scoped rides; null if no outcomes. */
async function fetchAcceptanceRate(
  cityId: FlytCityId | null,
  zoneId: string | null,
  from: Date,
  to: Date,
): Promise<number | null> {
  const rideFilter = rideScope({ createdAt: { gte: from, lte: to } }, cityId, zoneId);
  const rides = await prisma.ride.findMany({
    where: rideFilter,
    select: { id: true },
    take: 5000,
  });
  if (rides.length === 0) return null;
  const rideIds = rides.map((r) => r.id);

  const groups = await prisma.rideOffer.groupBy({
    by: ['status'],
    where: {
      rideId: { in: rideIds },
      createdAt: { gte: from, lte: to },
      status: { in: ['ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED'] },
    },
    _count: { _all: true },
  });

  let accepted = 0;
  let outcomes = 0;
  for (const g of groups) {
    const n = g._count._all;
    outcomes += n;
    if (g.status === 'ACCEPTED') accepted += n;
  }
  return ratePct(accepted, outcomes);
}

async function fetchTripQualityAverages(
  cityId: FlytCityId | null,
  zoneId: string | null,
  from: Date,
  to: Date,
): Promise<{
  avgPickupMinutes: number | null;
  avgTripDistanceKm: number | null;
  avgTripDurationMinutes: number | null;
}> {
  const rides = await prisma.ride.findMany({
    where: rideScope(
      {
        status: { in: [...COMPLETED_RIDE_STATUSES] },
        completedAt: { gte: from, lte: to },
        arrivedAt: { not: null },
        startedAt: { not: null },
      },
      cityId,
      zoneId,
    ),
    select: {
      arrivedAt: true,
      acceptedAt: true,
      startedAt: true,
      completedAt: true,
      distanceKm: true,
      durationMinutes: true,
    },
    take: 2000,
  });

  const pickupMinutes: number[] = [];
  const distances: number[] = [];
  const durations: number[] = [];

  for (const r of rides) {
    if (r.arrivedAt && r.acceptedAt) {
      const mins =
        (r.arrivedAt.getTime() - r.acceptedAt.getTime()) / 60_000;
      if (mins >= 0 && mins < 180) pickupMinutes.push(mins);
    }
    if (r.distanceKm != null) {
      const km = Number(r.distanceKm);
      if (Number.isFinite(km) && km > 0) distances.push(km);
    }
    if (r.startedAt && r.completedAt) {
      const mins =
        (r.completedAt.getTime() - r.startedAt.getTime()) / 60_000;
      if (mins > 0 && mins < 24 * 60) durations.push(mins);
    } else if (r.durationMinutes != null) {
      const m = Number(r.durationMinutes);
      if (Number.isFinite(m) && m > 0) durations.push(m);
    }
  }

  const avg = (values: number[]) => {
    if (values.length < MIN_TRIP_SAMPLE) return null;
    const sum = values.reduce((a, b) => a + b, 0);
    return Math.round((sum / values.length) * 10) / 10;
  };

  return {
    avgPickupMinutes: avg(pickupMinutes),
    avgTripDistanceKm: avg(distances),
    avgTripDurationMinutes: avg(durations),
  };
}

export async function getCitySnapshotEnrichment(
  cityId: FlytCityId | null,
  from: Date,
  to: Date,
) {
  const rideScopeBase = (extra: Prisma.RideWhereInput) =>
    mergeRideWhere(extra, cityId);

  const [searchingRides, customersOnboardedInPeriod, pilotsOnboardedInPeriod] =
    await Promise.all([
      prisma.ride.count({
        where: rideScopeBase({ status: { in: [...SEARCHING_RIDE_STATUSES] } }),
      }),
      cityId
        ? prisma.ride
            .findMany({
              where: mergeRideWhere(
                { createdAt: { gte: from, lte: to } },
                cityId,
              ),
              select: { customerId: true },
              distinct: ['customerId'],
            })
            .then((r) => r.length)
        : prisma.customer.count({
            where: { createdAt: { gte: from, lte: to } },
          }),
      cityId
        ? prisma.ride
            .findMany({
              where: mergeRideWhere(
                {
                  pilotId: { not: null },
                  createdAt: { gte: from, lte: to },
                },
                cityId,
              ),
              select: { pilotId: true },
              distinct: ['pilotId'],
            })
            .then((r) => r.length)
        : prisma.pilot.count({
            where: { createdAt: { gte: from, lte: to } },
          }),
    ]);

  return { searchingRides, customersOnboardedInPeriod, pilotsOnboardedInPeriod };
}

export const analyticsBundleService = new AnalyticsBundleService();
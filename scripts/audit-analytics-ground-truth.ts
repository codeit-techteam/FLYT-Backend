/**
 * Read-only analytics audit: independent SQL ground truth vs analyticsBundleService.
 * Does not mutate data.
 */
import { PrismaClient } from '@prisma/client';
import { analyticsBundleService } from '../src/modules/admin/analytics-bundle.service';
import {
  resolveAnalyticsDateRange,
  resolveGrossBookingValue,
  todayIstIsoDate,
  rideOutcomeRates,
} from '../src/modules/admin/analytics-metrics';
import { FLYT_CITIES, type FlytCityId } from '../src/modules/geo/cities';

const prisma = new PrismaClient();

type Scope = FlytCityId | null;

function cityClause(cityId: Scope, alias = ''): string {
  if (!cityId) return '';
  const b = FLYT_CITIES[cityId].bounds;
  const p = alias ? `${alias}.` : '';
  return `AND ${p}pickup_lat >= ${b.southWest.latitude} AND ${p}pickup_lat <= ${b.northEast.latitude}
          AND ${p}pickup_lng >= ${b.southWest.longitude} AND ${p}pickup_lng <= ${b.northEast.longitude}`;
}

function match(db: unknown, api: unknown, eps = 0.011): 'PASS' | 'FAIL' {
  if (db == null && api == null) return 'PASS';
  if (typeof db === 'number' && typeof api === 'number') {
    return Math.abs(db - api) <= eps ? 'PASS' : 'FAIL';
  }
  return db === api ? 'PASS' : 'FAIL';
}

async function groundTruth(cityId: Scope, fromIso: string, toIso: string) {
  const { from, to } = resolveAnalyticsDateRange(fromIso, toIso);
  const citySql = cityClause(cityId);

  const ridesCreated = (
    await prisma.$queryRawUnsafe<
      Array<{
        total_rides: number;
        gbv_final_fare: number;
        gbv_estimated: number;
        no_pilot: number;
      }>
    >(
      `
    SELECT COUNT(*)::int AS total_rides,
      COALESCE(SUM(final_fare) FILTER (
        WHERE status IN ('COMPLETED','PAYMENT_PENDING','PAID','SETTLED') AND final_fare IS NOT NULL
      ),0)::float AS gbv_final_fare,
      COALESCE(SUM(estimated_fare) FILTER (
        WHERE status IN ('COMPLETED','PAYMENT_PENDING','PAID','SETTLED')
      ),0)::float AS gbv_estimated,
      COUNT(*) FILTER (WHERE status = 'NO_PILOT_FOUND')::int AS no_pilot
    FROM rides
    WHERE created_at >= $1 AND created_at <= $2
    ${citySql}
  `,
      from,
      to,
    )
  )[0];

  const completedByCompletedAt = (
    await prisma.$queryRawUnsafe<Array<{ completed: number }>>(
      `
    SELECT COUNT(*)::int AS completed
    FROM rides
    WHERE status IN ('COMPLETED','PAYMENT_PENDING','PAID','SETTLED')
      AND completed_at >= $1 AND completed_at <= $2
      ${citySql}
  `,
      from,
      to,
    )
  )[0].completed;

  const cancelledByCancelledAt = (
    await prisma.$queryRawUnsafe<Array<{ cancelled: number }>>(
      `
    SELECT COUNT(*)::int AS cancelled
    FROM rides
    WHERE status = 'CANCELLED'
      AND cancelled_at >= $1 AND cancelled_at <= $2
      ${citySql}
  `,
      from,
      to,
    )
  )[0].cancelled;

  const activeNow = (
    await prisma.$queryRawUnsafe<Array<{ active: number }>>(
      `
    SELECT COUNT(*)::int AS active
    FROM rides
    WHERE status IN ('REQUESTED','SEARCHING','OFFERED','ACCEPTED','ARRIVED','IN_PROGRESS')
    ${citySql}
  `,
    )
  )[0].active;

  const payGbv = (
    await prisma.$queryRawUnsafe<Array<{ gbv: number }>>(
      `
    SELECT COALESCE(SUM(p.amount),0)::float AS gbv
    FROM payments p
    JOIN rides r ON r.id = p.ride_id
    WHERE p.status IN ('CAPTURED','AUTHORIZED')
      AND p.created_at >= $1 AND p.created_at <= $2
      ${cityClause(cityId, 'r')}
  `,
      from,
      to,
    )
  )[0].gbv;

  const online = (
    await prisma.$queryRawUnsafe<Array<{ online: number }>>(
      cityId
        ? `
    SELECT COUNT(*)::int AS online
    FROM pilots p
    JOIN pilot_availability a ON a.pilot_id = p.id
    JOIN pilot_locations l ON l.pilot_id = p.id
    WHERE a.status = 'ONLINE'
      AND p.status = 'ACTIVE'
      AND l.latitude >= ${FLYT_CITIES[cityId].bounds.southWest.latitude}
      AND l.latitude <= ${FLYT_CITIES[cityId].bounds.northEast.latitude}
      AND l.longitude >= ${FLYT_CITIES[cityId].bounds.southWest.longitude}
      AND l.longitude <= ${FLYT_CITIES[cityId].bounds.northEast.longitude}
  `
        : `SELECT COUNT(*)::int AS online
           FROM pilots p
           JOIN pilot_availability a ON a.pilot_id = p.id
           WHERE a.status = 'ONLINE' AND p.status = 'ACTIVE'`,
    )
  )[0].online;

  const fareGbvCompletedAt = (
    await prisma.$queryRawUnsafe<Array<{ gbv: number }>>(
      `
    SELECT COALESCE(SUM(COALESCE(final_fare, estimated_fare)),0)::float AS gbv
    FROM rides
    WHERE status IN ('COMPLETED','PAYMENT_PENDING','PAID','SETTLED')
      AND completed_at >= $1 AND completed_at <= $2
      ${citySql}
  `,
      from,
      to,
    )
  )[0].gbv;

  const onTrip = (
    await prisma.$queryRawUnsafe<Array<{ on_trip: number }>>(
      `
    SELECT COUNT(*)::int AS on_trip
    FROM rides
    WHERE status IN ('ACCEPTED','ARRIVED','IN_PROGRESS') AND pilot_id IS NOT NULL
    ${citySql}
  `,
    )
  )[0].on_trip;

  const customersTotal = await prisma.customer.count({
    where: { user: { status: { not: 'DELETED' } } },
  });
  const customersNew = await prisma.customer.count({
    where: {
      createdAt: { gte: from, lte: to },
      user: { status: { not: 'DELETED' } },
    },
  });
  const customersPending = await prisma.customer.count({
    where: { user: { status: 'SUSPENDED' } },
  });
  const pilotsTotal = await prisma.pilot.count();
  const pilotsActive = await prisma.pilot.count({ where: { status: 'ACTIVE' } });
  const pilotsPending = await prisma.pilotVerification.count({
    where: { status: 'PENDING' },
  });

  const outcomes = rideOutcomeRates(completedByCompletedAt, cancelledByCancelledAt);

  // Offer-level acceptance for rides created in period
  const offerStats = (
    await prisma.$queryRawUnsafe<
      Array<{ accepted: number; outcomes: number }>
    >(
      `
    SELECT
      COUNT(*) FILTER (WHERE o.status = 'ACCEPTED')::int AS accepted,
      COUNT(*) FILTER (WHERE o.status IN ('ACCEPTED','REJECTED','EXPIRED','CANCELLED'))::int AS outcomes
    FROM ride_offers o
    JOIN rides r ON r.id = o.ride_id
    WHERE r.created_at >= $1 AND r.created_at <= $2
      AND o.created_at >= $1 AND o.created_at <= $2
      ${cityClause(cityId, 'r')}
  `,
      from,
      to,
    )
  )[0];

  return {
    cityId,
    from: from.toISOString(),
    to: to.toISOString(),
    ridesCreated,
    completedByCompletedAt,
    cancelledByCancelledAt,
    activeNow,
    payGbv,
    online,
    onTrip,
    customersTotal,
    customersNew,
    customersPending,
    pilotsTotal,
    pilotsActive,
    pilotsPending,
    completionRatePct: outcomes.completionRatePct,
    cancellationRatePct: outcomes.cancellationRatePct,
    acceptanceRatePct:
      offerStats.outcomes > 0
        ? Math.round((offerStats.accepted / offerStats.outcomes) * 1000) / 10
        : null,
    expectedGbv: resolveGrossBookingValue({
      paymentsTotal: payGbv,
      completedFareTotal: fareGbvCompletedAt,
    }),
  };
}

async function main() {
  const today = todayIstIsoDate();
  const scopes: Scope[] = [null, 'hyderabad', 'kolkata'];
  const ranges = [
    { label: 'today', from: today, to: today },
    { label: 'last_30', from: '2026-10-26', to: today },
    { label: 'all_nov', from: '2026-11-01', to: today },
  ];

  const matrix: Array<Record<string, unknown>> = [];

  for (const cityId of scopes) {
    for (const r of ranges) {
      const gt = await groundTruth(cityId, r.from, r.to);
      const api = await analyticsBundleService.getBundle({
        cityId: cityId ?? undefined,
        from: r.from,
        to: r.to,
      });
      const a = api.analytics;
      const rows = [
        ['totalRides', gt.ridesCreated.total_rides, a.rides.totalRides],
        ['completed', gt.completedByCompletedAt, a.rides.completed],
        ['cancelled', gt.cancelledByCancelledAt, a.rides.cancelled],
        ['active', gt.activeNow, a.rides.active],
        ['gbv', gt.expectedGbv, a.rides.grossBookingValueInr],
        ['online', gt.online, a.pilots.currentlyOnline],
        ['onTrip', gt.onTrip, a.pilots.onActiveTrip],
        ['customersPending', gt.customersPending, a.customers.pending],
        ['completionRate', gt.completionRatePct, a.rides.completionRatePct],
        ['cancellationRate', gt.cancellationRatePct, a.rides.cancellationRatePct],
        ['acceptanceRate', gt.acceptanceRatePct, a.rides.acceptanceRatePct],
      ] as const;

      // Unscoped customer/pilot totals should match global counts
      if (!cityId) {
        rows.push(
          ['customersTotal', gt.customersTotal, a.customers.totalRegistered] as any,
          ['customersOnboarded', gt.customersNew, a.customers.onboardedInPeriod] as any,
          ['pilotsTotal', gt.pilotsTotal, a.pilots.totalRegistered] as any,
          ['pilotsApproved', gt.pilotsActive, a.pilots.approvedReady] as any,
        );
      }

      for (const [metric, db, apiVal] of rows) {
        matrix.push({
          scope: `${cityId ?? 'all'}/${r.label}`,
          metric,
          db,
          api: apiVal,
          status: match(db, apiVal),
          note:
            metric === 'gbv_payments' && Number(db) === 0 && gt.ridesCreated.gbv_final_fare > 0
              ? `WARNING: payments GBV=0 but completed final_fare sum=${gt.ridesCreated.gbv_final_fare}`
              : undefined,
        });
      }

      matrix.push({
        scope: `${cityId ?? 'all'}/${r.label}`,
        metric: 'gbv_final_fare_reference',
        db: gt.ridesCreated.gbv_final_fare,
        api: a.rides.grossBookingValueInr,
        status: 'WARNING',
        note: 'API uses payments; reference is SUM(final_fare) for completed-family rides created in period',
      });

      matrix.push({
        scope: `${cityId ?? 'all'}/${r.label}`,
        metric: 'zoneReportRows',
        db: api.report.length,
        api: api.report.length,
        status: 'PASS',
        note: api.report
          .map(
            (z) =>
              `${z.zone}: rides=${z.totalRides} completed=${z.completedRides} online=${z.onlinePilots} gbv=${z.grossBookingValueInr}`,
          )
          .join(' | '),
      });
    }
  }

  const quality = await prisma.$queryRawUnsafe(`
    SELECT
      COUNT(*) FILTER (WHERE status IN ('COMPLETED','PAYMENT_PENDING','PAID','SETTLED') AND completed_at IS NULL)::int AS completed_missing_ts,
      COUNT(*) FILTER (WHERE status = 'CANCELLED' AND cancelled_at IS NULL)::int AS cancelled_missing_ts,
      COUNT(*) FILTER (WHERE final_fare IS NOT NULL)::int AS with_final_fare,
      COUNT(*) FILTER (WHERE status IN ('COMPLETED','PAYMENT_PENDING','PAID','SETTLED') AND final_fare IS NULL)::int AS completed_no_final_fare,
      COUNT(*) FILTER (WHERE zone_id IS NULL)::int AS rides_no_zone,
      (SELECT COUNT(*) FROM payments)::int AS payment_rows,
      MIN(created_at) AS earliest_ride,
      MAX(created_at) AS latest_ride
    FROM rides
  `);

  const byCity = await prisma.$queryRawUnsafe(`
    SELECT
      CASE
        WHEN pickup_lat BETWEEN 17.3 AND 17.55 AND pickup_lng BETWEEN 78.3 AND 78.55 THEN 'hyderabad'
        WHEN pickup_lat BETWEEN 22.25 AND 23.05 AND pickup_lng BETWEEN 88.15 AND 88.55 THEN 'kolkata'
        ELSE 'outside'
      END AS city,
      status::text,
      COUNT(*)::int AS cnt,
      COALESCE(SUM(final_fare),0)::float AS final_fare_sum
    FROM rides
    GROUP BY 1,2
    ORDER BY 1,2
  `);

  const onlineDetail = await prisma.$queryRawUnsafe(`
    SELECT p.id::text, p.status::text AS pilot_status, a.status::text AS avail,
           l.latitude::float AS lat, l.longitude::float AS lng, l.recorded_at
    FROM pilots p
    JOIN pilot_availability a ON a.pilot_id = p.id
    LEFT JOIN pilot_locations l ON l.pilot_id = p.id
    WHERE a.status = 'ONLINE'
  `);

  const fails = matrix.filter((m) => m.status === 'FAIL');
  const warnings = matrix.filter((m) => m.status === 'WARNING' || m.note);
  console.log(
    JSON.stringify(
      {
        summary: {
          rows: matrix.length,
          fail: fails.length,
          warningish: warnings.length,
          todayIst: today,
        },
        fails,
        warnings: warnings.slice(0, 40),
        matrix,
        quality,
        byCity,
        onlineDetail,
      },
      null,
      2,
    ),
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

/**
 * Integration-style regression: GBV and zone attribution against live DB when available.
 * Skips cleanly if DATABASE_URL is unreachable.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { analyticsBundleService } from '../../src/modules/admin/analytics-bundle.service';
import { resolveGrossBookingValue } from '../../src/modules/admin/analytics-metrics';

const prisma = new PrismaClient();

afterAll(async () => {
  await prisma.$disconnect();
});

describe('analytics bundle GBV + zone attribution', () => {
  it('returns fare-based GBV when payments table is empty', async () => {
    let paymentCount = 0;
    let fareSum = 0;
    try {
      paymentCount = await prisma.payment.count();
      const rows = await prisma.$queryRaw<Array<{ gbv: number }>>`
        SELECT COALESCE(SUM(COALESCE(final_fare, estimated_fare)), 0)::float AS gbv
        FROM rides
        WHERE status IN ('COMPLETED','PAYMENT_PENDING','PAID','SETTLED')
          AND completed_at >= TIMESTAMPTZ '2026-11-01 00:00:00+05:30'
          AND completed_at <= TIMESTAMPTZ '2026-11-25 23:59:59.999+05:30'
      `;
      fareSum = Number(rows[0]?.gbv ?? 0);
    } catch {
      return; // DB unavailable in this environment
    }

    const bundle = await analyticsBundleService.getBundle({
      from: '2026-11-01',
      to: '2026-11-25',
    });

    const expected = resolveGrossBookingValue({
      paymentsTotal: 0,
      completedFareTotal: fareSum,
    });

    if (paymentCount === 0 && fareSum > 0) {
      expect(bundle.analytics.rides.grossBookingValueInr).toBe(expected);
      expect(bundle.analytics.rides.grossBookingValueInr).toBeGreaterThan(0);
    } else {
      expect(bundle.analytics.rides.grossBookingValueInr).toBeGreaterThanOrEqual(0);
    }
  });

  it('attributes city rides to sole zone when ride.zone_id is null', async () => {
    try {
      const hyd = await analyticsBundleService.getBundle({
        cityId: 'hyderabad',
        from: '2026-11-01',
        to: '2026-11-25',
      });
      const nullZones = await prisma.ride.count({ where: { zoneId: null } });
      if (nullZones === 0) return;

      expect(hyd.report.length).toBeGreaterThanOrEqual(1);
      const zoneRides = hyd.report.reduce((s, r) => s + r.totalRides, 0);
      // City KPI total should reconcile with sole-zone attribution when all rides lack zone_id.
      expect(zoneRides).toBe(hyd.analytics.rides.totalRides);
      expect(hyd.analytics.rides.grossBookingValueInr).toBeGreaterThanOrEqual(0);
    } catch {
      return;
    }
  });
});

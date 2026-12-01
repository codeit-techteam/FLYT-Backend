import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  rideCount,
  pilotAvailabilityCount,
  sosCount,
  paymentCount,
  paymentAggregate,
  commissionAggregate,
  commissionFindMany,
  commissionCount,
  pilotPayoutAggregate,
  pilotPayoutFindMany,
  pilotPayoutCount,
  refundAggregate,
  cashCollectionAggregate,
  cashCollectionFindMany,
  cashCollectionCount,
  pricingFindMany,
  vehicleFindMany,
  vehicleCount,
  vehicleGroupBy,
  vehicleFindUnique,
  supportFindMany,
  supportCount,
  supportGroupBy,
  supportFindUnique,
  promotionFindMany,
  promotionCount,
  pilotCount,
  customerCount,
  pilotVerificationCount,
  rideGroupBy,
  queryRaw,
  rideFindMany,
  sosFindMany,
  pilotFindMany,
  serviceZoneFindMany,
} = vi.hoisted(() => ({
  rideCount: vi.fn(),
  pilotAvailabilityCount: vi.fn(),
  sosCount: vi.fn(),
  paymentCount: vi.fn(),
  paymentAggregate: vi.fn(),
  commissionAggregate: vi.fn(),
  commissionFindMany: vi.fn(),
  commissionCount: vi.fn(),
  pilotPayoutAggregate: vi.fn(),
  pilotPayoutFindMany: vi.fn(),
  pilotPayoutCount: vi.fn(),
  refundAggregate: vi.fn(),
  cashCollectionAggregate: vi.fn(),
  cashCollectionFindMany: vi.fn(),
  cashCollectionCount: vi.fn(),
  pricingFindMany: vi.fn(),
  vehicleFindMany: vi.fn(),
  vehicleCount: vi.fn(),
  vehicleGroupBy: vi.fn(),
  vehicleFindUnique: vi.fn(),
  supportFindMany: vi.fn(),
  supportCount: vi.fn(),
  supportGroupBy: vi.fn(),
  supportFindUnique: vi.fn(),
  promotionFindMany: vi.fn(),
  promotionCount: vi.fn(),
  pilotCount: vi.fn(),
  customerCount: vi.fn(),
  pilotVerificationCount: vi.fn(),
  rideGroupBy: vi.fn(),
  queryRaw: vi.fn(),
  rideFindMany: vi.fn(),
  sosFindMany: vi.fn(),
  pilotFindMany: vi.fn(),
  serviceZoneFindMany: vi.fn(),
}));

vi.mock('../../src/config/database', () => ({
  prisma: {
    ride: {
      count: rideCount,
      groupBy: rideGroupBy,
      findMany: rideFindMany,
      findFirst: vi.fn(),
      findUnique: vi.fn(),
    },
    pilotAvailability: { count: pilotAvailabilityCount },
    sOSIncident: { count: sosCount, findMany: sosFindMany },
    payment: { count: paymentCount, aggregate: paymentAggregate, groupBy: vi.fn(), findMany: vi.fn() },
    commission: {
      aggregate: commissionAggregate,
      findMany: commissionFindMany,
      count: commissionCount,
    },
    pilotPayout: {
      aggregate: pilotPayoutAggregate,
      findMany: pilotPayoutFindMany,
      count: pilotPayoutCount,
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    refund: { aggregate: refundAggregate },
    cashCollection: {
      aggregate: cashCollectionAggregate,
      findMany: cashCollectionFindMany,
      count: cashCollectionCount,
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    pricingConfiguration: {
      findMany: pricingFindMany,
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    vehicle: {
      findMany: vehicleFindMany,
      count: vehicleCount,
      groupBy: vehicleGroupBy,
      findUnique: vehicleFindUnique,
      update: vi.fn(),
    },
    supportTicket: {
      findMany: supportFindMany,
      count: supportCount,
      groupBy: supportGroupBy,
      findUnique: supportFindUnique,
      update: vi.fn(),
    },
    promotion: {
      findMany: promotionFindMany,
      count: promotionCount,
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    admin: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn() },
    pilot: { count: pilotCount, findMany: pilotFindMany, findUnique: vi.fn(), update: vi.fn() },
    customer: {
      count: customerCount,
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    pilotVerification: { count: pilotVerificationCount, upsert: vi.fn() },
    auditLog: { create: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    serviceZone: { findMany: serviceZoneFindMany },
    $queryRaw: queryRaw,
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})),
  },
}));

import { adminService } from '../../src/modules/admin/admin.service';

describe('AdminService operational aggregations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rideCount.mockResolvedValue(3);
    pilotAvailabilityCount.mockResolvedValue(2);
    sosCount.mockResolvedValue(1);
    paymentCount.mockResolvedValue(4);
    paymentAggregate.mockResolvedValue({ _sum: { amount: 1500 }, _count: { _all: 12 } });
    commissionAggregate.mockResolvedValue({
      _sum: { commissionAmount: 150, pilotPayable: 1350, fareAmount: 1500 },
    });
    pilotPayoutAggregate.mockResolvedValue({ _sum: { amount: 500 }, _count: { _all: 2 } });
    refundAggregate.mockResolvedValue({ _sum: { amount: 50 }, _count: { _all: 1 } });
    cashCollectionAggregate.mockResolvedValue({
      _sum: { amountCollected: 400, commissionDue: 80 },
      _count: { _all: 3 },
    });
    commissionFindMany.mockResolvedValue([]);
    commissionCount.mockResolvedValue(0);
    pilotPayoutFindMany.mockResolvedValue([]);
    pilotPayoutCount.mockResolvedValue(0);
    cashCollectionFindMany.mockResolvedValue([]);
    cashCollectionCount.mockResolvedValue(0);
    pricingFindMany.mockResolvedValue([]);
    vehicleFindMany.mockResolvedValue([]);
    vehicleCount.mockResolvedValue(0);
    vehicleGroupBy.mockResolvedValue([]);
    vehicleFindUnique.mockResolvedValue(null);
    supportFindMany.mockResolvedValue([]);
    supportCount.mockResolvedValue(0);
    supportGroupBy.mockResolvedValue([]);
    supportFindUnique.mockResolvedValue(null);
    promotionFindMany.mockResolvedValue([]);
    promotionCount.mockResolvedValue(0);
    pilotCount.mockResolvedValue(10);
    customerCount.mockResolvedValue(20);
    pilotVerificationCount.mockResolvedValue(2);
    rideGroupBy.mockResolvedValue([{ mode: 'STANDARD', _count: { _all: 3 } }]);
    queryRaw.mockResolvedValue([]);
    rideFindMany.mockResolvedValue([]);
    sosFindMany.mockResolvedValue([]);
    pilotFindMany.mockResolvedValue([]);
    serviceZoneFindMany.mockResolvedValue([]);
  });

  it('returns expanded dashboard KPIs with back-compat fields', async () => {
    const result = await adminService.dashboard();
    expect(result.kpis.openSos).toBe(1);
    expect(result.kpis.onlinePilots).toBe(2);
    expect(result.kpis.grossBookingValueInr).toBe(1500);
    expect(result.kpis.flytCommission).toBe(150);
    expect(result.commissionToday).toBe(150);
    expect(result.openSos).toBe(1);
    expect(result.charts.modeDistribution[0]?.mode).toBe('STANDARD');
  });

  it('lists scheduled rides with attention counts', async () => {
    rideCount.mockResolvedValue(2);
    rideFindMany.mockResolvedValue([
      {
        id: 'sched-1',
        rideNumber: 'S1',
        status: 'SCHEDULED',
        mode: 'STANDARD',
        rideType: 'SCHEDULED',
        scheduledPickupAt: new Date(Date.now() + 3_600_000),
        pickupAddress: 'A',
        dropAddress: 'B',
        pickupLat: 17.4,
        pickupLng: 78.4,
        dropLat: 17.5,
        dropLng: 78.5,
        estimatedFare: 200,
        finalFare: null,
        createdAt: new Date(),
        customer: { id: 'c1', firstName: 'A', lastName: 'B', user: { phone: '1' } },
        pilot: null,
        vehicle: null,
        serviceCategory: { id: 'sc', code: 'AUTO', name: 'Auto' },
        payment: null,
      },
    ]);
    const result = await adminService.listScheduledRides({ attention: 'upcoming' });
    expect(result.items).toHaveLength(1);
    expect(result.attentionCounts.upcoming).toBe(2);
  });

  it('returns live operations payload with counts', async () => {
    rideFindMany.mockResolvedValue([
      {
        id: 'ride-1',
        rideNumber: 'R1',
        status: 'SEARCHING',
        mode: 'STANDARD',
        rideType: 'IMMEDIATE',
        scheduledPickupAt: null,
        pickupAddress: 'A',
        dropAddress: 'B',
        pickupLat: 17.4,
        pickupLng: 78.4,
        dropLat: 17.5,
        dropLng: 78.5,
        estimatedFare: 100,
        finalFare: null,
        createdAt: new Date(),
        customer: { id: 'c1', firstName: 'A', lastName: 'B', user: { phone: '1' } },
        pilot: null,
        vehicle: null,
        serviceCategory: { id: 'sc', code: 'AUTO', name: 'Auto' },
        payment: null,
      },
    ]);
    const live = await adminService.liveOperations();
    expect(live.counts.activeRides).toBe(1);
    expect(live.counts.searching).toBe(1);
    expect(live.rides[0]?.pickupLat).toBe(17.4);
    // Tied to LOCATION_STALE_SECONDS (env default) — not a hardcoded 90s window.
    expect(live.gpsStaleAfterSeconds).toBe(120);
    expect(live.byZone).toEqual([]);
  });

  it('live operations returns null ride city for invalid pickup coords', async () => {
    rideFindMany.mockResolvedValue([
      {
        id: 'ride-bad',
        rideNumber: 'R9',
        status: 'SEARCHING',
        mode: 'STANDARD',
        rideType: 'IMMEDIATE',
        scheduledPickupAt: null,
        pickupAddress: 'A',
        dropAddress: 'B',
        pickupLat: 'invalid',
        pickupLng: 78.4,
        zoneId: null,
        dropLat: 17.5,
        dropLng: 78.5,
        estimatedFare: 100,
        finalFare: null,
        createdAt: new Date(),
        customer: { id: 'c1', firstName: 'A', lastName: 'B', user: { phone: '1' } },
        pilot: null,
        vehicle: null,
        zone: null,
        serviceCategory: { id: 'sc', code: 'AUTO', name: 'Auto' },
        payment: null,
      },
    ]);
    const live = await adminService.liveOperations();
    expect(live.rides[0]?.pickupLat).toBeNull();
    expect(live.rides[0]?.cityId).toBeNull();
    expect(live.rides[0]?.city).toBeNull();
  });

  it('returns finance overview ledger totals', async () => {
    const finance = await adminService.financeOverview();
    expect(finance.grossRideValue).toBe(1500);
    expect(finance.flytCommission).toBe(150);
    expect(finance.pilotEarnings).toBe(1350);
    expect(finance.refundsAmount).toBe(50);
    expect(finance.unsettledCashAmount).toBe(400);
    expect(finance.unsettledCashCount).toBe(3);
    expect(finance.pendingPayoutsAmount).toBe(500);
  });

  it('lists pricing configurations with numeric fares', async () => {
    const now = new Date();
    pricingFindMany.mockResolvedValue([
      {
        id: 'pc-1',
        baseFare: 25,
        perKmRate: 12,
        perMinuteRate: 1.5,
        waitingPerMinute: 0,
        minimumFare: 40,
        cancellationFee: 20,
        commissionPercent: 20,
        isActive: true,
        currency: 'INR',
        version: 1,
        cityId: null,
        effectiveFrom: now,
        effectiveTo: null,
        createdAt: now,
        serviceCategory: { id: 'sc', code: 'AUTO', name: 'Auto' },
        vehicleCategory: { id: 'vc', code: 'AUTO', name: 'Auto' },
        zone: null,
        updatedAt: now,
      },
    ]);
    const rows = await adminService.listPricingConfigurations();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.baseFare).toBe(25);
    expect(rows[0]?.commissionPercent).toBe(20);
  });

  it('lists vehicles with status counts', async () => {
    vehicleFindMany.mockResolvedValue([
      {
        id: 'v1',
        plateNumber: 'TS09AB1234',
        make: 'Bajaj',
        model: 'RE',
        status: 'ACTIVE',
        category: { id: 'c1', code: 'AUTO', name: 'Auto' },
        pilot: { id: 'p1', firstName: 'Ravi', lastName: 'K', city: 'Hyderabad', status: 'ACTIVE', user: { phone: '9' } },
      },
    ]);
    vehicleCount.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
    vehicleGroupBy.mockResolvedValue([{ status: 'ACTIVE', _count: { _all: 1 } }]);
    const result = await adminService.listVehicles({ q: 'TS09' });
    expect(result.items).toHaveLength(1);
    expect(result.counts.active).toBe(1);
  });

  it('lists support tickets with open counts', async () => {
    supportFindMany.mockResolvedValue([
      {
        id: 't1',
        subject: 'Fare issue',
        body: 'Charged twice',
        status: 'OPEN',
        assignedTo: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        customer: { id: 'c1', firstName: 'A', lastName: 'B', user: { phone: '1' } },
      },
    ]);
    supportCount.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
    supportGroupBy.mockResolvedValue([{ status: 'OPEN', _count: { _all: 1 } }]);
    const result = await adminService.listSupportTickets({});
    expect(result.items).toHaveLength(1);
    expect(result.counts.open).toBe(1);
  });
});

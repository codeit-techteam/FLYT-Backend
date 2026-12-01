import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RideOfferStatus, RideStatus } from '@prisma/client';

const {
  mockRideFindUnique,
  mockRideUpdate,
  mockRideUpdateMany,
  mockOfferCreate,
  mockOfferCount,
  mockOfferFindMany,
  mockRideEventCreate,
  mockTransaction,
} = vi.hoisted(() => ({
  mockRideFindUnique: vi.fn(),
  mockRideUpdate: vi.fn(),
  mockRideUpdateMany: vi.fn(),
  mockOfferCreate: vi.fn(),
  mockOfferCount: vi.fn(),
  mockOfferFindMany: vi.fn(),
  mockRideEventCreate: vi.fn(),
  mockTransaction: vi.fn(),
}));

vi.mock('../../src/config/database', () => ({
  prisma: {
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => mockTransaction(fn),
    ride: {
      findUnique: mockRideFindUnique,
      update: mockRideUpdate,
      updateMany: mockRideUpdateMany,
      findMany: vi.fn().mockResolvedValue([]),
    },
    rideOffer: {
      findMany: mockOfferFindMany,
      create: mockOfferCreate,
      count: mockOfferCount,
    },
    rideEvent: { create: mockRideEventCreate },
  },
}));

vi.mock('../../src/config/redis', () => ({
  getRedis: () => ({
    get: vi.fn().mockResolvedValue('0'),
    set: vi.fn(),
    incr: vi.fn(),
    expire: vi.fn(),
  }),
}));

vi.mock('../../src/config/socket', () => ({
  getSocketGateway: () => ({
    emitToCustomer: vi.fn(),
    emitToPilot: vi.fn(),
    emitToAdmin: vi.fn(),
    emitToRide: vi.fn(),
  }),
}));

vi.mock('../../src/config/realtime', () => ({
  emitRealtime: vi.fn(),
}));

vi.mock('../../src/infrastructure/queues/ride.queue', () => ({
  enqueueOfferExpiry: vi.fn(),
  enqueueDispatchRetry: vi.fn(),
}));

vi.mock('../../src/modules/matching/matching.service', () => ({
  matchingService: {
    findCandidates: vi.fn().mockResolvedValue([
      {
        pilotId: 'pilot-a',
        distanceM: 400,
        etaSeconds: 120,
        score: 0.9,
        scoreBreakdown: {},
        sheEligible: false,
        ratingAvg: 4.8,
        latitude: 17.4,
        longitude: 78.4,
      },
    ]),
  },
}));

vi.mock('../../src/modules/scheduling/pilot-schedule-conflict', () => ({
  findPilotsWithScheduleConflict: vi.fn().mockResolvedValue(new Set()),
}));

vi.mock('../../src/config/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../../src/config/env', () => ({
  env: () => ({
    DISPATCH_OFFER_TIMEOUT_SECONDS: 30,
    DISPATCH_MAX_RETRIES: 5,
    DISPATCH_RETRY_DELAY_SECONDS: 5,
    DISPATCH_SEARCH_TIMEOUT_SECONDS: 180,
    DISPATCH_RECOVERY_STALE_SECONDS: 20,
    MATCHING_RADIUS_METERS: 5000,
    MATCH_RADIUS_EXPANSION_STEP_METERS: 1000,
    MATCH_MAX_RADIUS_METERS: 10000,
    LOCATION_STALE_SECONDS: 60,
    SILVER_DISPATCH_RETRY_BONUS: 2,
    SILVER_SEARCH_TIMEOUT_BONUS_SECONDS: 60,
    SILVER_MATCHING_RADIUS_MULTIPLIER: 1.2,
  }),
}));

import { DispatchService } from '../../src/modules/dispatch/dispatch.service';
import { enqueueOfferExpiry } from '../../src/infrastructure/queues/ride.queue';

describe('DispatchService offer claim', () => {
  const service = new DispatchService();
  const rideId = 'ride-1';

  beforeEach(() => {
    vi.clearAllMocks();
    mockOfferFindMany.mockResolvedValue([]);
    mockRideUpdate.mockResolvedValue({});
    mockRideFindUnique.mockResolvedValue({
      id: rideId,
      status: RideStatus.SEARCHING,
      customerId: 'cust-1',
      mode: 'STANDARD',
      rideType: 'IMMEDIATE',
      pickupLat: 17.4,
      pickupLng: 78.4,
      dropLat: 17.5,
      dropLng: 78.5,
      pickupAddress: 'A',
      dropAddress: 'B',
      durationMinutes: 20,
      scheduledPickupAt: null,
      dispatchAttemptCount: 0,
      dispatchStartedAt: null,
      customer: { modeSetting: null },
      serviceCategory: {
        code: 'CAB',
        vehicleCategoryId: 'vc-1',
        vehicleCategory: { code: 'CAB' },
      },
    });
  });

  it('creates an offer only after atomically claiming SEARCHING → OFFERED', async () => {
    mockTransaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        ride: { updateMany: mockRideUpdateMany },
        rideOffer: {
          count: mockOfferCount,
          create: mockOfferCreate,
          findUnique: vi.fn().mockResolvedValue(null),
          update: vi.fn(),
        },
        rideEvent: { create: mockRideEventCreate },
      };
      mockRideUpdateMany.mockResolvedValue({ count: 1 });
      mockOfferCount.mockResolvedValue(0);
      mockOfferCreate.mockResolvedValue({
        id: 'offer-1',
        rideId,
        pilotId: 'pilot-a',
        status: RideOfferStatus.PENDING,
      });
      return fn(tx);
    });

    await service.startDispatch(rideId);

    expect(mockRideUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: rideId,
          pilotId: null,
          status: { in: [RideStatus.SEARCHING, RideStatus.REQUESTED] },
        }),
        data: expect.objectContaining({ status: RideStatus.OFFERED }),
      }),
    );
    expect(mockOfferCreate).toHaveBeenCalled();
    expect(enqueueOfferExpiry).toHaveBeenCalledWith('offer-1', 30);
  });

  it('aborts when another worker already claimed the ride', async () => {
    mockTransaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        ride: { updateMany: mockRideUpdateMany },
        rideOffer: {
          count: mockOfferCount,
          create: mockOfferCreate,
          findUnique: vi.fn().mockResolvedValue(null),
          update: vi.fn(),
        },
        rideEvent: { create: mockRideEventCreate },
      };
      mockRideUpdateMany.mockResolvedValue({ count: 0 });
      return fn(tx);
    });

    await service.startDispatch(rideId);

    expect(mockOfferCreate).not.toHaveBeenCalled();
    expect(enqueueOfferExpiry).not.toHaveBeenCalled();
  });
});

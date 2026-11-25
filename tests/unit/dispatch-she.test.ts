import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RideOfferStatus, RideStatus } from '@prisma/client';
import { AppError } from '../../src/common/errors/AppError';

const {
  mockFindUniqueOffer,
  mockFindUniquePilot,
  mockRideCount,
  mockRideUpdateMany,
  mockOfferUpdate,
  mockOfferUpdateMany,
  mockAvailabilityUpdate,
  mockVehicleFindFirst,
  mockRideEventCreate,
  mockRideFindUnique,
} = vi.hoisted(() => ({
  mockFindUniqueOffer: vi.fn(),
  mockFindUniquePilot: vi.fn(),
  mockRideCount: vi.fn(),
  mockRideUpdateMany: vi.fn(),
  mockOfferUpdate: vi.fn(),
  mockOfferUpdateMany: vi.fn(),
  mockAvailabilityUpdate: vi.fn(),
  mockVehicleFindFirst: vi.fn(),
  mockRideEventCreate: vi.fn(),
  mockRideFindUnique: vi.fn(),
}));

vi.mock('../../src/config/database', () => ({
  prisma: {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        rideOffer: {
          findUnique: mockFindUniqueOffer,
          update: mockOfferUpdate,
          updateMany: mockOfferUpdateMany,
        },
        pilot: { findUnique: mockFindUniquePilot },
        ride: {
          count: mockRideCount,
          updateMany: mockRideUpdateMany,
          update: vi.fn(),
          findUnique: mockRideFindUnique,
        },
        pilotAvailability: { update: mockAvailabilityUpdate },
        vehicle: { findFirst: mockVehicleFindFirst },
        rideEvent: { create: mockRideEventCreate },
      }),
    rideOffer: {
      findUnique: mockFindUniqueOffer,
      findMany: vi.fn(),
      update: mockOfferUpdate,
      updateMany: mockOfferUpdateMany,
    },
    ride: { findUnique: mockRideFindUnique, update: vi.fn(), updateMany: mockRideUpdateMany },
    pilot: { findUnique: mockFindUniquePilot, findMany: vi.fn() },
    vehicleCategory: { findMany: vi.fn().mockResolvedValue([]) },
  },
}));

vi.mock('../../src/config/redis', () => ({
  getRedis: () => ({
    get: vi.fn().mockResolvedValue('0'),
    incr: vi.fn(),
    expire: vi.fn(),
    setex: vi.fn(),
  }),
}));

vi.mock('../../src/config/socket', () => ({
  getSocketGateway: () => null,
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
    findCandidates: vi.fn(),
    resolveCompatibleCategoryIds: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../../src/modules/locations/locations.service', () => ({
  locationsService: {
    findNearbyPilots: vi.fn().mockResolvedValue([]),
  },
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
    LOCATION_FRESH_SECONDS: 15,
    LOCATION_DEGRADED_SECONDS: 30,
    LOCATION_MATCH_ALLOW_DEGRADED: true,
  }),
}));

import { DispatchService } from '../../src/modules/dispatch/dispatch.service';

describe('DispatchService She Mode accept security', () => {
  const service = new DispatchService();
  const femalePilotId = '11111111-1111-1111-1111-111111111111';
  const malePilotId = '22222222-2222-2222-2222-222222222222';
  const offerId = '33333333-3333-3333-3333-333333333333';
  const rideId = '44444444-4444-4444-4444-444444444444';

  beforeEach(() => {
    vi.clearAllMocks();
    mockRideCount.mockResolvedValue(0);
    mockRideUpdateMany.mockResolvedValue({ count: 1 });
    mockOfferUpdate.mockResolvedValue({});
    mockOfferUpdateMany.mockResolvedValue({ count: 0 });
    mockAvailabilityUpdate.mockResolvedValue({});
    mockVehicleFindFirst.mockResolvedValue(null);
    mockRideEventCreate.mockResolvedValue({});
  });

  function pendingSheOffer(pilotId: string) {
    return {
      id: offerId,
      pilotId,
      rideId,
      status: RideOfferStatus.PENDING,
      expiresAt: new Date(Date.now() + 60_000),
      ride: {
        id: rideId,
        mode: 'SHE',
        status: RideStatus.OFFERED,
        pilotId: null,
        customerId: 'cust-1',
        pickupLat: 17.4,
        pickupLng: 78.4,
        serviceCategoryId: 'svc-1',
        zoneId: null,
      },
    };
  }

  it('18. Male Pilot cannot accept a She Mode ride', async () => {
    mockFindUniqueOffer.mockResolvedValue(pendingSheOffer(malePilotId));
    mockFindUniquePilot.mockResolvedValue({
      id: malePilotId,
      gender: 'MALE',
      sheEligible: false,
      status: 'ACTIVE',
      firstName: 'Ravi',
      lastName: 'Kumar',
      ratingAvg: 4.5,
      verification: { status: 'APPROVED' },
      availability: { status: 'ONLINE' },
    });

    await expect(service.acceptOffer(offerId, malePilotId)).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });
    expect(mockRideUpdateMany).not.toHaveBeenCalled();
  });

  it('19. Offer ownership is validated', async () => {
    mockFindUniqueOffer.mockResolvedValue(pendingSheOffer(femalePilotId));

    await expect(service.acceptOffer(offerId, malePilotId)).rejects.toBeInstanceOf(AppError);
    await expect(service.acceptOffer(offerId, malePilotId)).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('12. Female eligible Pilot accepts and gets assigned', async () => {
    mockFindUniqueOffer.mockResolvedValue(pendingSheOffer(femalePilotId));
    mockFindUniquePilot.mockResolvedValue({
      id: femalePilotId,
      gender: 'FEMALE',
      sheEligible: true,
      status: 'ACTIVE',
      firstName: 'Anjali',
      lastName: 'Arora',
      ratingAvg: 5,
      verification: { status: 'APPROVED' },
      availability: { status: 'ONLINE' },
    });

    const result = await service.acceptOffer(offerId, femalePilotId);
    expect(result).toEqual({ rideId });
    expect(mockRideUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: rideId,
          pilotId: null,
        }),
        data: expect.objectContaining({
          pilotId: femalePilotId,
          status: RideStatus.ACCEPTED,
        }),
      }),
    );
  });

  it('20. Duplicate acceptance is idempotent', async () => {
    mockFindUniqueOffer.mockResolvedValue({
      id: offerId,
      pilotId: femalePilotId,
      rideId,
      status: RideOfferStatus.ACCEPTED,
      expiresAt: new Date(Date.now() + 60_000),
      ride: {
        id: rideId,
        mode: 'SHE',
        status: RideStatus.ACCEPTED,
        pilotId: femalePilotId,
        customerId: 'cust-1',
        pickupLat: 17.4,
        pickupLng: 78.4,
        serviceCategoryId: 'svc-1',
        zoneId: null,
      },
    });

    const result = await service.acceptOffer(offerId, femalePilotId);
    expect(result).toEqual({ rideId });
    expect(mockRideUpdateMany).not.toHaveBeenCalled();
  });

  it('21. Concurrent acceptance cannot assign two Pilots', async () => {
    mockFindUniqueOffer.mockResolvedValue(pendingSheOffer(femalePilotId));
    mockFindUniquePilot.mockResolvedValue({
      id: femalePilotId,
      gender: 'FEMALE',
      sheEligible: true,
      status: 'ACTIVE',
      firstName: 'Anjali',
      lastName: 'Arora',
      ratingAvg: 5,
      verification: { status: 'APPROVED' },
      availability: { status: 'ONLINE' },
    });
    mockRideUpdateMany.mockResolvedValue({ count: 0 });

    await expect(service.acceptOffer(offerId, femalePilotId)).rejects.toMatchObject({
      code: 'DUPLICATE_ASSIGNMENT',
      statusCode: 409,
    });
  });

  it('excludes Female Pilot without sheEligible flag on accept', async () => {
    mockFindUniqueOffer.mockResolvedValue(pendingSheOffer(femalePilotId));
    mockFindUniquePilot.mockResolvedValue({
      id: femalePilotId,
      gender: 'FEMALE',
      sheEligible: false,
      status: 'ACTIVE',
      firstName: 'Priya',
      lastName: 'Nair',
      ratingAvg: 4.9,
      verification: { status: 'APPROVED' },
      availability: { status: 'ONLINE' },
    });

    await expect(service.acceptOffer(offerId, femalePilotId)).rejects.toMatchObject({
      statusCode: 403,
    });
  });
});

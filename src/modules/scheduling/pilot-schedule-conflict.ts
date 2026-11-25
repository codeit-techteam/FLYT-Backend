import { RideStatus, RideType } from '@prisma/client';
import { prisma } from '../../config/database';
import { PILOT_BUSY_STATUSES } from '../../common/constants/ride';
import { commitmentWindow, windowsOverlap } from './scheduling.policy';

/**
 * Returns pilot IDs that already have an overlapping commitment for the
 * proposed pickup window (accepted scheduled rides + active trips).
 */
export async function findPilotsWithScheduleConflict(input: {
  pilotIds: string[];
  pickupAt: Date;
  durationMinutes: number;
  excludeRideId?: string;
}): Promise<Set<string>> {
  if (input.pilotIds.length === 0) return new Set();

  const proposed = commitmentWindow({
    pickupAt: input.pickupAt,
    durationMinutes: input.durationMinutes,
  });

  const commitments = await prisma.ride.findMany({
    where: {
      pilotId: { in: input.pilotIds },
      id: input.excludeRideId ? { not: input.excludeRideId } : undefined,
      OR: [
        {
          rideType: RideType.SCHEDULED,
          status: { in: [RideStatus.ACCEPTED, RideStatus.ARRIVED, RideStatus.SCHEDULED] },
          scheduledPickupAt: { not: null },
        },
        {
          status: { in: PILOT_BUSY_STATUSES },
        },
      ],
    },
    select: {
      id: true,
      pilotId: true,
      status: true,
      rideType: true,
      scheduledPickupAt: true,
      durationMinutes: true,
      acceptedAt: true,
      startedAt: true,
    },
  });

  const blocked = new Set<string>();
  for (const c of commitments) {
    if (!c.pilotId) continue;
    const pickupAt =
      c.scheduledPickupAt ??
      c.startedAt ??
      c.acceptedAt ??
      new Date();
    const durationMinutes = Number(c.durationMinutes ?? 30);
    const window = commitmentWindow({ pickupAt, durationMinutes });
    if (windowsOverlap(proposed, window)) {
      blocked.add(c.pilotId);
    }
  }
  return blocked;
}

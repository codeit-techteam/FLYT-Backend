import { loadEnv } from '../src/config/env';
import { connectDatabase, disconnectDatabase, prisma } from '../src/config/database';
import { connectRedis, disconnectRedis } from '../src/config/redis';
import { enqueueScheduledDispatch } from '../src/infrastructure/queues/ride.queue';
import { startScheduledDispatch } from '../src/modules/scheduling/scheduled-dispatch.service';

async function main() {
  loadEnv();
  await connectDatabase();
  await connectRedis();
  const rideId = process.argv[2] ?? '655ffe14-c3ae-471f-8a83-ea3d8aa8ea9d';
  const before = await prisma.ride.findUnique({
    where: { id: rideId },
    select: {
      status: true,
      scheduledPickupAt: true,
      scheduledDispatchAt: true,
      dispatchStartedAt: true,
      dispatchAttemptCount: true,
      pilotId: true,
    },
  });
  console.log('BEFORE', JSON.stringify(before, null, 2));
  if (!before) {
    throw new Error(`Ride ${rideId} not found`);
  }

  // Open the dispatch window now while keeping pickup in the near future.
  await prisma.ride.update({
    where: { id: rideId },
    data: {
      scheduledDispatchAt: new Date(),
      scheduledPickupAt: new Date(Date.now() + 20 * 60_000),
    },
  });

  await enqueueScheduledDispatch(rideId, new Date());
  await startScheduledDispatch(rideId);

  const after = await prisma.ride.findUnique({
    where: { id: rideId },
    select: {
      status: true,
      scheduledPickupAt: true,
      scheduledDispatchAt: true,
      dispatchStartedAt: true,
      dispatchAttemptCount: true,
      pilotId: true,
    },
  });
  const offers = await prisma.rideOffer.findMany({
    where: { rideId },
    select: { id: true, pilotId: true, status: true, expiresAt: true, createdAt: true },
  });
  console.log('AFTER', JSON.stringify(after, null, 2));
  console.log('OFFERS', JSON.stringify(offers, null, 2));
  await disconnectRedis();
  await disconnectDatabase();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

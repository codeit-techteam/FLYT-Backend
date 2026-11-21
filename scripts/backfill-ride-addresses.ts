/**
 * One-shot backfill for rides with null pickup/drop addresses.
 * Usage: npx tsx scripts/backfill-ride-addresses.ts [--limit=100]
 */
import { loadEnv } from '../src/config/env';
import { connectDatabase, disconnectDatabase, prisma } from '../src/config/database';
import { mapsService } from '../src/modules/maps/services/maps.service';

async function labelFor(lat: number, lng: number): Promise<string | null> {
  try {
    const reverse = await mapsService.reverseGeocode(lat, lng);
    return (
      reverse.formattedAddress ||
      [reverse.locality, reverse.city].filter(Boolean).join(', ') ||
      null
    );
  } catch {
    return null;
  }
}

async function main() {
  loadEnv();
  await connectDatabase();

  const limitArg = process.argv.find((a) => a.startsWith('--limit='));
  const limit = limitArg ? Number(limitArg.split('=')[1]) : 200;

  const rides = await prisma.ride.findMany({
    where: {
      OR: [{ pickupAddress: null }, { dropAddress: null }],
    },
    select: {
      id: true,
      pickupAddress: true,
      dropAddress: true,
      pickupLat: true,
      pickupLng: true,
      dropLat: true,
      dropLng: true,
    },
    orderBy: { createdAt: 'desc' },
    take: Number.isFinite(limit) ? limit : 200,
  });

  let updated = 0;
  for (const ride of rides) {
    const data: { pickupAddress?: string; dropAddress?: string } = {};
    if (!ride.pickupAddress) {
      const label = await labelFor(Number(ride.pickupLat), Number(ride.pickupLng));
      if (label) data.pickupAddress = label.slice(0, 500);
    }
    if (!ride.dropAddress) {
      const label = await labelFor(Number(ride.dropLat), Number(ride.dropLng));
      if (label) data.dropAddress = label.slice(0, 500);
    }
    if (!Object.keys(data).length) continue;
    await prisma.ride.update({ where: { id: ride.id }, data });
    updated += 1;
    console.log(`updated ${ride.id}`, data);
  }

  console.log(`Backfill complete: ${updated}/${rides.length} rides updated`);
  await disconnectDatabase();
}

main().catch(async (error) => {
  console.error(error);
  await disconnectDatabase().catch(() => undefined);
  process.exit(1);
});

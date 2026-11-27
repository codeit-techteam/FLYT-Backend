/**
 * Dev-only: approve Testing Pilot +919780405456 for Phase 6 device testing.
 * Usage: npx tsx scripts/dev-approve-test-pilot.ts
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const TARGET = '+919780405456';

async function main() {
  const user = await prisma.user.findUnique({
    where: { phone: TARGET },
    include: {
      pilot: {
        include: { verification: true, vehicles: true },
      },
    },
  });

  if (!user?.pilot) {
    console.error(`No Pilot found for ${TARGET}. Sign in once from the Pilot app first.`);
    process.exit(1);
  }

  const pilotId = user.pilot.id;
  const cab = await prisma.vehicleCategory.findFirst({ where: { code: 'CAB' } });
  if (!cab) {
    console.error('VehicleCategory CAB not found — run prisma seed.');
    process.exit(1);
  }

  await prisma.user.update({
    where: { id: user.id },
    data: { userType: 'PILOT', status: 'ACTIVE' },
  });

  await prisma.pilot.update({
    where: { id: pilotId },
    data: {
      status: 'ACTIVE',
      firstName: user.pilot.firstName || 'Test',
      lastName: user.pilot.lastName || 'Pilot',
      city: user.pilot.city || 'Hyderabad',
      gender: user.pilot.gender === 'UNSPECIFIED' ? 'MALE' : user.pilot.gender,
    },
  });

  if (user.pilot.verification) {
    await prisma.pilotVerification.update({
      where: { pilotId },
      data: { status: 'APPROVED', verifiedAt: new Date(), notes: 'Dev auto-approve for testing' },
    });
  } else {
    await prisma.pilotVerification.create({
      data: {
        pilotId,
        status: 'APPROVED',
        verifiedAt: new Date(),
        notes: 'Dev auto-approve for testing',
      },
    });
  }

  const activeVehicle = user.pilot.vehicles.find((v) => v.status === 'ACTIVE');
  if (!activeVehicle) {
    const anyVehicle = user.pilot.vehicles[0];
    if (anyVehicle) {
      await prisma.vehicle.update({
        where: { id: anyVehicle.id },
        data: { status: 'ACTIVE', categoryId: cab.id },
      });
    } else {
      await prisma.vehicle.create({
        data: {
          pilotId,
          vehicleNumber: `VEH${Date.now().toString(36).toUpperCase()}${TARGET.slice(-4)}`,
          categoryId: cab.id,
          make: 'Maruti Suzuki',
          model: 'Swift',
          color: 'White',
          year: 2021,
          plateNumber: `TS09TP${TARGET.slice(-4)}`,
          status: 'ACTIVE',
          isPrimary: true,
        },
      });
    }
  }

  await prisma.pilotDocument.updateMany({
    where: { pilotId, type: 'PROFILE_PHOTO' },
    data: { status: 'APPROVED', reviewedAt: new Date() },
  });

  const updated = await prisma.pilot.findUnique({
    where: { id: pilotId },
    include: {
      verification: true,
      vehicles: true,
      user: { select: { phone: true, status: true } },
    },
  });

  console.log(
    JSON.stringify(
      {
        phone: updated?.user.phone,
        pilotStatus: updated?.status,
        verification: updated?.verification?.status,
        vehicles: updated?.vehicles.map((v) => ({
          id: v.id,
          status: v.status,
          plate: v.plateNumber,
        })),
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
  .finally(async () => {
    await prisma.$disconnect();
  });

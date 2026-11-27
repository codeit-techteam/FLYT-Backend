/**
 * DEVELOPMENT ONLY — upsert Anjali Arora as a verified She Mode–eligible Pilot.
 *
 * Usage:
 *   npx tsx scripts/dev-seed-she-pilot-anjali.ts
 *
 * Safety:
 * - Does not reset OTPs or auth secrets.
 * - Does not create a production backdoor keyed on phone number in runtime code.
 * - Upserts by phone; never creates a duplicate Pilot for the same user.
 * - Sets sheEligible only after mirroring admin verification rules (FEMALE + APPROVED + ACTIVE).
 */
import {
  Gender,
  PilotStatus,
  PrismaClient,
  UserType,
  VehicleStatus,
} from '@prisma/client';

const prisma = new PrismaClient();

const PHONE = '+918697903851';
const FIRST_NAME = 'Anjali';
const LAST_NAME = 'Arora';

async function main() {
  if (process.env.NODE_ENV === 'production') {
    console.error('Refusing to run She Mode test-pilot seed in production.');
    process.exit(1);
  }

  // Seed roles use lowercase names: customer | pilot | admin
  const pilotRole =
    (await prisma.role.findUnique({ where: { name: 'pilot' } })) ??
    (await prisma.role.findUnique({ where: { name: 'PILOT' } }));
  if (!pilotRole) {
    console.error('pilot role missing — run npm run prisma:seed first.');
    process.exit(1);
  }

  const cab =
    (await prisma.vehicleCategory.findFirst({ where: { code: 'CAB' } })) ??
    (await prisma.vehicleCategory.findFirst({ where: { code: 'SEDAN' } })) ??
    (await prisma.vehicleCategory.findFirst());
  if (!cab) {
    console.error('No vehicle categories found — run prisma seed first.');
    process.exit(1);
  }

  const existing = await prisma.user.findUnique({
    where: { phone: PHONE },
    include: {
      pilot: {
        include: { verification: true, vehicles: true, availability: true },
      },
      roles: true,
    },
  });

  let userId: string;
  let pilotId: string;

  if (existing?.pilot) {
    userId = existing.id;
    pilotId = existing.pilot.id;

    await prisma.user.update({
      where: { id: userId },
      data: { userType: UserType.PILOT, status: 'ACTIVE' },
    });

    const hasPilotRole = existing.roles.some((r) => r.roleId === pilotRole.id);
    if (!hasPilotRole) {
      await prisma.userRole.create({
        data: { userId, roleId: pilotRole.id },
      });
    }

    await prisma.pilot.update({
      where: { id: pilotId },
      data: {
        firstName: FIRST_NAME,
        lastName: LAST_NAME,
        gender: Gender.FEMALE,
        status: PilotStatus.ACTIVE,
        sheEligible: true,
        city: existing.pilot.city || 'Hyderabad',
      },
    });
  } else if (existing && !existing.pilot) {
    console.error(
      `User ${PHONE} exists but is not a Pilot (type=${existing.userType}). Aborting to avoid corrupting the account.`,
    );
    process.exit(1);
  } else {
    const created = await prisma.user.create({
      data: {
        phone: PHONE,
        userType: UserType.PILOT,
        status: 'ACTIVE',
        roles: { create: { roleId: pilotRole.id } },
        pilot: {
          create: {
            firstName: FIRST_NAME,
            lastName: LAST_NAME,
            gender: Gender.FEMALE,
            status: PilotStatus.ACTIVE,
            sheEligible: true,
            city: 'Hyderabad',
            ratingAvg: 5,
            availability: { create: { status: 'OFFLINE' } },
            verification: {
              create: {
                status: 'APPROVED',
                verifiedAt: new Date(),
                notes: 'Dev She Mode test pilot (Anjali Arora)',
              },
            },
            vehicles: {
              create: {
                categoryId: cab.id,
                make: 'Maruti Suzuki',
                model: 'Swift',
                color: 'White',
                year: 2022,
                plateNumber: `TS09AA${PHONE.slice(-4)}`,
                status: VehicleStatus.ACTIVE,
                isPrimary: true,
              },
            },
          },
        },
      },
      include: { pilot: true },
    });
    userId = created.id;
    pilotId = created.pilot!.id;
  }

  const pilot = await prisma.pilot.findUniqueOrThrow({
    where: { id: pilotId },
    include: { verification: true, vehicles: true, availability: true },
  });

  if (pilot.verification) {
    await prisma.pilotVerification.update({
      where: { pilotId },
      data: {
        status: 'APPROVED',
        verifiedAt: new Date(),
        notes: 'Dev She Mode test pilot (Anjali Arora)',
      },
    });
  } else {
    await prisma.pilotVerification.create({
      data: {
        pilotId,
        status: 'APPROVED',
        verifiedAt: new Date(),
        notes: 'Dev She Mode test pilot (Anjali Arora)',
      },
    });
  }

  if (!pilot.availability) {
    await prisma.pilotAvailability.create({
      data: { pilotId, status: 'OFFLINE' },
    });
  }

  const activeVehicle = pilot.vehicles.find((v) => v.status === 'ACTIVE' && v.isPrimary);
  if (!activeVehicle) {
    const anyVehicle = pilot.vehicles[0];
    if (anyVehicle) {
      await prisma.vehicle.update({
        where: { id: anyVehicle.id },
        data: { status: VehicleStatus.ACTIVE, isPrimary: true, categoryId: cab.id },
      });
    } else {
      await prisma.vehicle.create({
        data: {
          pilotId,
          vehicleNumber: `VEH${Date.now().toString(36).toUpperCase()}${PHONE.slice(-4)}`,
          categoryId: cab.id,
          make: 'Maruti Suzuki',
          model: 'Swift',
          color: 'White',
          year: 2022,
          plateNumber: `TS09AA${PHONE.slice(-4)}`,
          status: VehicleStatus.ACTIVE,
          isPrimary: true,
        },
      });
    }
  }

  const updated = await prisma.pilot.findUniqueOrThrow({
    where: { id: pilotId },
    include: {
      verification: true,
      vehicles: true,
      availability: true,
      user: { select: { phone: true, status: true, userType: true } },
    },
  });

  console.log(
    JSON.stringify(
      {
        note: 'Development She Mode test pilot ready. Go online with fresh GPS to receive SHE offers.',
        phone: updated.user.phone,
        name: `${updated.firstName} ${updated.lastName}`,
        gender: updated.gender,
        sheEligible: updated.sheEligible,
        pilotStatus: updated.status,
        verification: updated.verification?.status,
        availability: updated.availability?.status,
        vehicles: updated.vehicles.map((v) => ({
          id: v.id,
          status: v.status,
          plate: v.plateNumber,
          isPrimary: v.isPrimary,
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

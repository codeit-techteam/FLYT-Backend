import {
  ExperienceMode,
  Gender,
  PilotStatus,
  UserType,
  VehicleStatus,
} from '@prisma/client';
import { PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';

const prisma = new PrismaClient();

async function main(): Promise<void> {
  console.log('Seeding FLYT development database...');

  const roles = [
    { name: 'customer', description: 'Customer role' },
    { name: 'pilot', description: 'Pilot role' },
    { name: 'admin', description: 'Admin role' },
  ];

  for (const role of roles) {
    await prisma.role.upsert({
      where: { name: role.name },
      create: role,
      update: { description: role.description },
    });
  }

  const permissions = [
    'rides:read',
    'rides:write',
    'pilots:read',
    'pilots:write',
    'customers:read',
    'payments:read',
    'admin:dashboard',
  ];

  for (const code of permissions) {
    await prisma.permission.upsert({
      where: { code },
      create: { code, description: code },
      update: {},
    });
  }

  const adminRole = await prisma.role.findUniqueOrThrow({ where: { name: 'admin' } });
  const allPermissions = await prisma.permission.findMany();
  for (const permission of allPermissions) {
    await prisma.rolePermission.upsert({
      where: {
        roleId_permissionId: { roleId: adminRole.id, permissionId: permission.id },
      },
      create: { roleId: adminRole.id, permissionId: permission.id },
      update: {},
    });
  }

  // Ledger accounts
  const accounts = [
    { code: 'CASH', name: 'Cash', type: 'ASSET' as const },
    { code: 'GATEWAY_CLEARING', name: 'Payment Gateway Clearing', type: 'ASSET' as const },
    { code: 'PILOT_PAYABLE', name: 'Pilot Payables', type: 'LIABILITY' as const },
    { code: 'COMMISSION_REVENUE', name: 'Commission Revenue', type: 'REVENUE' as const },
    { code: 'RIDE_REVENUE', name: 'Ride Revenue', type: 'REVENUE' as const },
    { code: 'GATEWAY_FEES', name: 'Gateway Fees', type: 'EXPENSE' as const },
    { code: 'REFUNDS', name: 'Refunds', type: 'EXPENSE' as const },
    { code: 'SOS_RESPONDER_EXPENSE', name: 'SOS Responder Compensation', type: 'EXPENSE' as const },
    { code: 'CUSTOMER_RECEIVABLE', name: 'Customer Receivables', type: 'ASSET' as const },
  ];
  for (const account of accounts) {
    await prisma.ledgerAccount.upsert({
      where: { code: account.code },
      create: account,
      update: { name: account.name },
    });
  }

  // Vehicle / service categories
  const bike = await prisma.vehicleCategory.upsert({
    where: { code: 'BIKE' },
    create: {
      code: 'BIKE',
      name: 'Bike',
      description: 'Two-wheeler',
      capacity: 1,
      sortOrder: 1,
    },
    update: {},
  });

  const auto = await prisma.vehicleCategory.upsert({
    where: { code: 'AUTO' },
    create: {
      code: 'AUTO',
      name: 'Auto',
      description: 'Three-wheeler',
      capacity: 3,
      sortOrder: 2,
    },
    update: {},
  });

  const cab = await prisma.vehicleCategory.upsert({
    where: { code: 'CAB' },
    create: {
      code: 'CAB',
      name: 'Cab',
      description: 'Four-wheeler',
      capacity: 4,
      sortOrder: 3,
    },
    update: {},
  });

  const mini = await prisma.vehicleCategory.upsert({
    where: { code: 'MINI' },
    create: {
      code: 'MINI',
      name: 'Mini',
      description: 'Compact hatchback',
      capacity: 4,
      sortOrder: 4,
    },
    update: {},
  });

  const sedan = await prisma.vehicleCategory.upsert({
    where: { code: 'SEDAN' },
    create: {
      code: 'SEDAN',
      name: 'Sedan',
      description: 'Comfort sedan',
      capacity: 4,
      sortOrder: 5,
    },
    update: {},
  });

  const suv = await prisma.vehicleCategory.upsert({
    where: { code: 'SUV' },
    create: {
      code: 'SUV',
      name: 'SUV',
      description: 'Family SUV',
      capacity: 6,
      sortOrder: 6,
    },
    update: {},
  });

  const bikeService = await prisma.serviceCategory.upsert({
    where: { code: 'BIKE_STANDARD' },
    create: {
      code: 'BIKE_STANDARD',
      name: 'Bike',
      description: 'Beat the traffic, solo rides',
      vehicleCategoryId: bike.id,
    },
    update: { description: 'Beat the traffic, solo rides' },
  });

  const autoService = await prisma.serviceCategory.upsert({
    where: { code: 'AUTO_STANDARD' },
    create: {
      code: 'AUTO_STANDARD',
      name: 'Auto',
      description: 'Doorstep autos, no haggling',
      vehicleCategoryId: auto.id,
    },
    update: { description: 'Doorstep autos, no haggling' },
  });

  const cabService = await prisma.serviceCategory.upsert({
    where: { code: 'CAB_STANDARD' },
    create: {
      code: 'CAB_STANDARD',
      name: 'Cab',
      description: 'Standard cabs',
      vehicleCategoryId: cab.id,
    },
    update: { description: 'Standard cabs' },
  });

  const miniService = await prisma.serviceCategory.upsert({
    where: { code: 'CAB_MINI' },
    create: {
      code: 'CAB_MINI',
      name: 'Mini',
      description: 'Compact AC hatchbacks',
      vehicleCategoryId: mini.id,
    },
    update: { description: 'Compact AC hatchbacks' },
  });

  const sedanService = await prisma.serviceCategory.upsert({
    where: { code: 'CAB_SEDAN' },
    create: {
      code: 'CAB_SEDAN',
      name: 'Sedan',
      description: 'Roomy sedans, extra boot space',
      vehicleCategoryId: sedan.id,
    },
    update: { description: 'Roomy sedans, extra boot space' },
  });

  const suvService = await prisma.serviceCategory.upsert({
    where: { code: 'CAB_SUV' },
    create: {
      code: 'CAB_SUV',
      name: 'SUV',
      description: 'Family & group rides',
      vehicleCategoryId: suv.id,
    },
    update: { description: 'Family & group rides' },
  });

  const zone = await prisma.serviceZone.upsert({
    where: { code: 'BLR_CENTRAL' },
    create: {
      code: 'BLR_CENTRAL',
      name: 'Bengaluru Central',
      city: 'Bengaluru',
      boundaryGeoJson: JSON.stringify({
        type: 'Polygon',
        coordinates: [
          [
            [77.55, 12.95],
            [77.65, 12.95],
            [77.65, 13.05],
            [77.55, 13.05],
            [77.55, 12.95],
          ],
        ],
      }),
    },
    update: {},
  });

  await prisma.serviceZone.upsert({
    where: { code: 'HYD_CENTRAL' },
    create: {
      code: 'HYD_CENTRAL',
      name: 'Hyderabad Central',
      city: 'Hyderabad',
      boundaryGeoJson: JSON.stringify({
        type: 'Polygon',
        coordinates: [
          [
            [78.3, 17.3],
            [78.55, 17.3],
            [78.55, 17.55],
            [78.3, 17.55],
            [78.3, 17.3],
          ],
        ],
      }),
    },
    update: {},
  });

  await prisma.serviceZone.upsert({
    where: { code: 'KOL_METRO' },
    create: {
      code: 'KOL_METRO',
      name: 'Kolkata Metro',
      city: 'Kolkata',
      boundaryGeoJson: JSON.stringify({
        type: 'Polygon',
        coordinates: [
          [
            [88.15, 22.25],
            [88.55, 22.25],
            [88.55, 23.05],
            [88.15, 23.05],
            [88.15, 22.25],
          ],
        ],
      }),
    },
    update: {
      isActive: true,
      city: 'Kolkata',
      boundaryGeoJson: JSON.stringify({
        type: 'Polygon',
        coordinates: [
          [
            [88.15, 22.25],
            [88.55, 22.25],
            [88.55, 23.05],
            [88.15, 23.05],
            [88.15, 22.25],
          ],
        ],
      }),
    },
  });

  // Live H3 demand heatmap — city defaults (resolution 8). Separate from surge pricing.
  for (const cityId of ['hyderabad', 'kolkata'] as const) {
    const existingHeatmap = await prisma.heatmapConfiguration.findFirst({
      where: { cityId, zoneId: null, categoryId: null },
    });
    if (!existingHeatmap) {
      await prisma.heatmapConfiguration.create({
        data: {
          cityId,
          zoneId: null,
          categoryId: null,
          resolution: 8,
          demandWindowSeconds: 300,
          pilotFreshnessSeconds: 60,
          greenThreshold: 0.5,
          yellowThreshold: 1.5,
          orangeThreshold: 3.0,
          redThreshold: 5.0,
          zeroSupplyIntensity: 'RED',
          emaAlpha: 0.35,
          hysteresisMargin: 0.25,
          broadcastIntervalMs: 5000,
          snapshotIntervalSeconds: 60,
          enabled: true,
        },
      });
    } else {
      await prisma.heatmapConfiguration.update({
        where: { id: existingHeatmap.id },
        data: { enabled: true, resolution: 8 },
      });
    }
  }

  // Rate Engine tariffs (INR) — commission 20%. Idempotent upsert by category.
  const rateCard: Array<{
    serviceCategoryId: string;
    vehicleCategoryId: string;
    baseFare: number;
    perKmRate: number;
    perMinuteRate: number;
    waitingPerMinute: number;
    minimumFare: number;
    cancellationFee: number;
  }> = [
    {
      serviceCategoryId: bikeService.id,
      vehicleCategoryId: bike.id,
      baseFare: 20,
      perKmRate: 6,
      perMinuteRate: 1,
      waitingPerMinute: 1,
      minimumFare: 35,
      cancellationFee: 15,
    },
    {
      serviceCategoryId: autoService.id,
      vehicleCategoryId: auto.id,
      baseFare: 30,
      perKmRate: 11,
      perMinuteRate: 1.25,
      waitingPerMinute: 1,
      minimumFare: 50,
      cancellationFee: 20,
    },
    {
      serviceCategoryId: miniService.id,
      vehicleCategoryId: mini.id,
      baseFare: 45,
      perKmRate: 13,
      perMinuteRate: 1.5,
      waitingPerMinute: 1.5,
      minimumFare: 90,
      cancellationFee: 30,
    },
    {
      serviceCategoryId: cabService.id,
      vehicleCategoryId: cab.id,
      baseFare: 45,
      perKmRate: 13,
      perMinuteRate: 1.5,
      waitingPerMinute: 1.5,
      minimumFare: 90,
      cancellationFee: 30,
    },
    {
      serviceCategoryId: sedanService.id,
      vehicleCategoryId: sedan.id,
      baseFare: 60,
      perKmRate: 16,
      perMinuteRate: 1.75,
      waitingPerMinute: 1.75,
      minimumFare: 120,
      cancellationFee: 40,
    },
    {
      serviceCategoryId: suvService.id,
      vehicleCategoryId: suv.id,
      baseFare: 85,
      perKmRate: 22,
      perMinuteRate: 2.25,
      waitingPerMinute: 2,
      minimumFare: 170,
      cancellationFee: 50,
    },
  ];

  for (const tariff of rateCard) {
    const existing = await prisma.pricingConfiguration.findFirst({
      where: { serviceCategoryId: tariff.serviceCategoryId, isActive: true },
    });
    if (existing) {
      await prisma.pricingConfiguration.update({
        where: { id: existing.id },
        data: {
          baseFare: tariff.baseFare,
          perKmRate: tariff.perKmRate,
          perMinuteRate: tariff.perMinuteRate,
          waitingPerMinute: tariff.waitingPerMinute,
          minimumFare: tariff.minimumFare,
          cancellationFee: tariff.cancellationFee,
          commissionPercent: 20,
          zoneId: zone.id,
        },
      });
    } else {
      await prisma.pricingConfiguration.create({
        data: {
          ...tariff,
          zoneId: zone.id,
          commissionPercent: 20,
        },
      });
    }
  }

  await prisma.systemConfiguration.upsert({
    where: { key: 'silver_discount_percent' },
    create: {
      key: 'silver_discount_percent',
      value: 10,
      description: 'Approved Silver Mode discount percent',
    },
    update: { value: 10 },
  });

  // Surge pricing policy — seeded DISABLED + unpublished pending business approval.
  // HeatMap colour never auto-enables this. Publish + enable from Admin after review.
  const existingSurgePolicy = await prisma.surgePricingPolicy.findFirst({
    where: { cityId: 'hyderabad', name: 'Hyderabad city default (draft)' },
  });
  if (!existingSurgePolicy) {
    await prisma.surgePricingPolicy.create({
      data: {
        name: 'Hyderabad city default (draft)',
        cityId: 'hyderabad',
        zoneId: null,
        categoryId: null,
        h3CellId: null,
        enabled: false,
        published: false,
        priority: 100,
        demandWindowSeconds: 300,
        minimumDemand: 2,
        minimumSupply: 0,
        maximumMultiplier: 1.5,
        entryPressure: 0.5,
        exitPressure: 0.35,
        smoothingAlpha: 0.35,
        neighbourRingK: 1,
        maxDataAgeSeconds: 90,
        unmetDemandMultiplier: 1.25,
        thresholds: [
          { minPressure: 0, maxPressure: 0.5, multiplier: 1.0 },
          { minPressure: 0.5, maxPressure: 1.0, multiplier: 1.05 },
          { minPressure: 1.0, maxPressure: 1.5, multiplier: 1.1 },
          { minPressure: 1.5, maxPressure: 2.0, multiplier: 1.25 },
          { minPressure: 2.0, maxPressure: 3.0, multiplier: 1.4 },
          { minPressure: 3.0, maxPressure: null, multiplier: 1.5 },
        ],
        surgeableComponents: [
          'baseFare',
          'distanceCharge',
          'timeCharge',
          'waitingCharge',
          'extras',
        ],
        daysOfWeek: [],
      },
    });
  }

  await prisma.systemConfiguration.upsert({
    where: { key: 'matching_radius_meters' },
    create: {
      key: 'matching_radius_meters',
      value: 5000,
      description: 'Default matching radius',
    },
    update: {},
  });

  await prisma.systemConfiguration.upsert({
    where: { key: 'scheduled_ride_settings' },
    create: {
      key: 'scheduled_ride_settings',
      value: {
        enabled: true,
        minLeadMinutes: 30,
        maxHoursAhead: 24,
        dispatchLeadMinutes: 15,
        offerTimeoutSeconds: 90,
        arrivalBufferMinutes: 5,
        freeCancelMinutes: 60,
        pilotPrepMinutes: 15,
        quoteTtlSeconds: 900,
        reminderMinutes: [60, 30, 15],
        maxReschedules: 3,
        rescheduleCutoffMinutes: 30,
        lateCancelFee: 50,
        allowedCategoryIds: [],
        allowedZoneIds: [],
      },
      description: 'Scheduled ride operational settings (Admin-overridable)',
    },
    update: {},
  });

  // Admin — password: Admin@Flyt2026!
  const adminPassword = await argon2.hash('Admin@Flyt2026!', { type: argon2.argon2id });
  const customerRole = await prisma.role.findUniqueOrThrow({ where: { name: 'customer' } });
  const pilotRole = await prisma.role.findUniqueOrThrow({ where: { name: 'pilot' } });

  const adminUser = await prisma.user.upsert({
    where: { phone: '+919999000001' },
    create: {
      phone: '+919999000001',
      email: 'admin@flyt.local',
      passwordHash: adminPassword,
      userType: UserType.ADMIN,
      roles: { create: { roleId: adminRole.id } },
      admin: { create: { firstName: 'Flyt', lastName: 'Admin' } },
    },
    update: {
      passwordHash: adminPassword,
      email: 'admin@flyt.local',
    },
  });

  // Ensure admin role link
  await prisma.userRole.upsert({
    where: { userId_roleId: { userId: adminUser.id, roleId: adminRole.id } },
    create: { userId: adminUser.id, roleId: adminRole.id },
    update: {},
  });

  // Safety support operator profile for the seeded admin (She Mode Live Assistance)
  await prisma.safetyOperator.upsert({
    where: { userId: adminUser.id },
    create: {
      userId: adminUser.id,
      displayName: 'FLYT Safety Desk',
      phone: '+919999000001',
      isAvailable: true,
      operatorStatus: 'AVAILABLE',
    },
    update: {
      displayName: 'FLYT Safety Desk',
      phone: '+919999000001',
      isAvailable: true,
      operatorStatus: 'AVAILABLE',
    },
  });

  // Customer (Standard)
  const customerUser = await prisma.user.upsert({
    where: { phone: '+919876543210' },
    create: {
      phone: '+919876543210',
      userType: UserType.CUSTOMER,
      roles: { create: { roleId: customerRole.id } },
      customer: {
        create: {
          firstName: 'Asha',
          lastName: 'Sharma',
          gender: Gender.FEMALE,
          experience: ExperienceMode.STANDARD,
          modeSetting: { create: { preferredMode: ExperienceMode.STANDARD } },
        },
      },
    },
    update: {},
    include: { customer: true },
  });

  // She + Silver eligible customer (female, 65, DOB verified)
  const silverDob = new Date(Date.UTC(1958, 0, 15));
  await prisma.user.upsert({
    where: { phone: '+919876543211' },
    create: {
      phone: '+919876543211',
      userType: UserType.CUSTOMER,
      roles: { create: { roleId: customerRole.id } },
      customer: {
        create: {
          firstName: 'Lakshmi',
          lastName: 'Iyer',
          gender: Gender.FEMALE,
          dateOfBirth: silverDob,
          dobVerified: true,
          experience: ExperienceMode.SHE,
          modeSetting: {
            create: {
              preferredMode: ExperienceMode.SHE,
              sheEnabled: true,
              silverEnabled: true,
            },
          },
        },
      },
    },
    update: {},
  });

  // Pilots — idempotent by phone; vehicles upserted by unique plate_number
  // (avoids P2002 when a seed plate already belongs to another user).
  const cabCategory =
    (await prisma.vehicleCategory.findFirst({ where: { code: 'CAB' } })) ?? bike;

  const pilotUser = await ensureSeedPilot({
    phone: '+919800011122',
    roleId: pilotRole.id,
    firstName: 'Ravi',
    lastName: 'Kumar',
    gender: Gender.MALE,
    sheEligible: false,
    city: 'Bengaluru',
    ratingAvg: 4.8,
    vehicle: {
      categoryId: bike.id,
      make: 'Honda',
      model: 'Activa',
      color: 'Black',
      plateNumber: 'KA01AB1234',
    },
  });

  await ensureSeedPilot({
    phone: '+919800011133',
    roleId: pilotRole.id,
    firstName: 'Priya',
    lastName: 'Nair',
    gender: Gender.FEMALE,
    sheEligible: true,
    city: 'Bengaluru',
    ratingAvg: 4.9,
    vehicle: {
      categoryId: bike.id,
      make: 'TVS',
      model: 'Jupiter',
      color: 'Blue',
      plateNumber: 'KA02CD5678',
    },
  });

  // Dev She Mode test pilot — Anjali Arora (also via scripts/dev-seed-she-pilot-anjali.ts)
  await ensureSeedPilot({
    phone: '+918697903851',
    roleId: pilotRole.id,
    firstName: 'Anjali',
    lastName: 'Arora',
    gender: Gender.FEMALE,
    sheEligible: true,
    city: 'Hyderabad',
    ratingAvg: 5,
    verificationNotes: 'Dev She Mode test pilot (Anjali Arora)',
    vehicle: {
      categoryId: cabCategory.id,
      make: 'Maruti Suzuki',
      model: 'Swift',
      color: 'White',
      year: 2022,
      plateNumber: 'TS09AA3851',
    },
  });

  console.log('Seed complete.');
  console.log('--- Development accounts ---');
  console.log('Admin login:  admin@flyt.local / Admin@Flyt2026!');
  console.log('Customer OTP phone: +919876543210 (use POST /auth/send-otp)');
  console.log('She+Silver customer: +919876543211');
  console.log('Pilot OTP phone: +919800011122');
  console.log('She Pilot OTP phone: +919800011133');
  console.log('She Pilot (Anjali) OTP phone: +918697903851');
  console.log(`Admin user id: ${adminUser.id}`);
  console.log(`Customer user id: ${customerUser.id}`);
  console.log(`Pilot user id: ${pilotUser.id}`);
}

/** Upsert a development Pilot + vehicle without plate_number unique collisions. */
async function ensureSeedPilot(input: {
  phone: string;
  roleId: string;
  firstName: string;
  lastName: string;
  gender: Gender;
  sheEligible: boolean;
  city: string;
  ratingAvg: number;
  verificationNotes?: string;
  vehicle: {
    categoryId: string;
    make: string;
    model: string;
    color: string;
    plateNumber: string;
    year?: number;
  };
}): Promise<{ id: string }> {
  const user = await prisma.user.upsert({
    where: { phone: input.phone },
    create: {
      phone: input.phone,
      userType: UserType.PILOT,
      status: 'ACTIVE',
      roles: { create: { roleId: input.roleId } },
    },
    update: {
      userType: UserType.PILOT,
      status: 'ACTIVE',
    },
    include: {
      pilot: true,
      roles: { where: { roleId: input.roleId } },
    },
  });

  if (user.roles.length === 0) {
    await prisma.userRole.create({
      data: { userId: user.id, roleId: input.roleId },
    });
  }

  const pilot =
    user.pilot ??
    (await prisma.pilot.create({
      data: {
        userId: user.id,
        firstName: input.firstName,
        lastName: input.lastName,
        gender: input.gender,
        status: PilotStatus.ACTIVE,
        sheEligible: input.sheEligible,
        city: input.city,
        ratingAvg: input.ratingAvg,
      },
    }));

  await prisma.pilot.update({
    where: { id: pilot.id },
    data: {
      firstName: input.firstName,
      lastName: input.lastName,
      gender: input.gender,
      status: PilotStatus.ACTIVE,
      sheEligible: input.sheEligible,
      city: input.city,
      ratingAvg: input.ratingAvg,
    },
  });

  await prisma.pilotAvailability.upsert({
    where: { pilotId: pilot.id },
    create: { pilotId: pilot.id, status: 'OFFLINE' },
    update: {},
  });

  await prisma.pilotVerification.upsert({
    where: { pilotId: pilot.id },
    create: {
      pilotId: pilot.id,
      status: 'APPROVED',
      verifiedAt: new Date(),
      notes: input.verificationNotes,
    },
    update: {
      status: 'APPROVED',
      verifiedAt: new Date(),
      notes: input.verificationNotes,
    },
  });

  // plate_number is globally unique — upsert by plate and reassign to this seed pilot.
  await prisma.vehicle.upsert({
    where: { plateNumber: input.vehicle.plateNumber },
    create: {
      pilotId: pilot.id,
      categoryId: input.vehicle.categoryId,
      make: input.vehicle.make,
      model: input.vehicle.model,
      color: input.vehicle.color,
      year: input.vehicle.year,
      plateNumber: input.vehicle.plateNumber,
      status: VehicleStatus.ACTIVE,
      isPrimary: true,
    },
    update: {
      pilotId: pilot.id,
      categoryId: input.vehicle.categoryId,
      make: input.vehicle.make,
      model: input.vehicle.model,
      color: input.vehicle.color,
      year: input.vehicle.year,
      status: VehicleStatus.ACTIVE,
      isPrimary: true,
    },
  });

  // Keep a single primary vehicle for this pilot.
  await prisma.vehicle.updateMany({
    where: {
      pilotId: pilot.id,
      plateNumber: { not: input.vehicle.plateNumber },
      isPrimary: true,
    },
    data: { isPrimary: false },
  });

  return { id: user.id };
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

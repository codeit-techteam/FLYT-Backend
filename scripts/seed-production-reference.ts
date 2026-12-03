/**
 * Production reference-data seed (NO users, NO credentials).
 *
 * This is the reference-data subset of `prisma/seed.ts` (roles, permissions,
 * ledger accounts, vehicle/service categories, service zones, heatmap config,
 * rate-card pricing configurations, system configurations, disabled surge
 * draft). It exists because the full dev seed also creates a default admin
 * with a known password plus demo customer/pilot accounts, which must never
 * be inserted into a production database.
 *
 * Everything here is an idempotent upsert copied from `prisma/seed.ts` —
 * keep the two in sync when reference data changes.
 *
 * Safety gates:
 * - Refuses to run unless CONFIRM_PRODUCTION_REFERENCE_SEED is exactly
 *   "seed-production-reference" (the GitHub workflow passes the operator's
 *   typed confirmation through).
 * - Never creates users, password hashes, rides, or payments.
 *
 * Run (production, via .github/workflows/production-seed-reference.yml on the
 * VNet self-hosted runner):
 *   CONFIRM_PRODUCTION_REFERENCE_SEED=seed-production-reference \
 *     npx tsx scripts/seed-production-reference.ts
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main(): Promise<void> {
  if (process.env.CONFIRM_PRODUCTION_REFERENCE_SEED !== 'seed-production-reference') {
    throw new Error(
      'Refusing to seed: set CONFIRM_PRODUCTION_REFERENCE_SEED=seed-production-reference to confirm.',
    );
  }

  console.log('Seeding FLYT production reference data (no users)...');

  const {
    ADMIN_ROLE_NAMES,
    ADMIN_ALIAS_ROLE_NAMES,
    PERMISSION_CODES,
    ROLE_DESCRIPTIONS,
    ROLE_PERMISSION_MATRIX,
    permissionsForRole,
  } = await import('../src/modules/rbac/permissions');

  const roles = [
    { name: 'customer', description: 'Customer role' },
    { name: 'pilot', description: 'Pilot role' },
    ...ADMIN_ROLE_NAMES.map((name) => ({
      name,
      description: ROLE_DESCRIPTIONS[name] ?? name,
    })),
    ...ADMIN_ALIAS_ROLE_NAMES.map((name) => ({
      name,
      description: ROLE_DESCRIPTIONS[name] ?? name,
    })),
  ];

  for (const role of roles) {
    await prisma.role.upsert({
      where: { name: role.name },
      create: role,
      update: { description: role.description },
    });
  }

  for (const code of PERMISSION_CODES) {
    await prisma.permission.upsert({
      where: { code },
      create: { code, description: code },
      update: {},
    });
  }

  // Keep legacy dashboard code for older docs/clients
  await prisma.permission.upsert({
    where: { code: 'admin:dashboard' },
    create: { code: 'admin:dashboard', description: 'Legacy dashboard permission' },
    update: {},
  });

  const permissionRows = await prisma.permission.findMany();
  const permissionByCode = new Map(permissionRows.map((p) => [p.code, p]));

  async function linkRolePermissions(roleName: string, codes: readonly string[]) {
    const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
    for (const code of codes) {
      const permission = permissionByCode.get(code);
      if (!permission) continue;
      await prisma.rolePermission.upsert({
        where: {
          roleId_permissionId: { roleId: role.id, permissionId: permission.id },
        },
        create: { roleId: role.id, permissionId: permission.id },
        update: {},
      });
    }
  }

  for (const roleName of ADMIN_ROLE_NAMES) {
    await linkRolePermissions(roleName, ROLE_PERMISSION_MATRIX[roleName]);
  }
  for (const alias of ADMIN_ALIAS_ROLE_NAMES) {
    await linkRolePermissions(alias, permissionsForRole(alias));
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
            [88.15, 22.25],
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
            [88.15, 22.25],
            [88.15, 22.25],
          ],
        ],
      }),
    },
  });

  // Live H3 demand heatmap. Global row is the default. City rows start empty so they inherit it.
  const globalHeatmap = await prisma.heatmapConfiguration.findUnique({ where: { scopeKey: 'global' } });
  if (!globalHeatmap) {
    await prisma.heatmapConfiguration.create({
      data: {
        scope: 'GLOBAL',
        scopeKey: 'global',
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
        version: 1,
      },
    });
  }

  for (const cityId of ['hyderabad', 'kolkata'] as const) {
    const scopeKey = `city:${cityId}`;
    await prisma.heatmapConfiguration.upsert({
      where: { scopeKey },
      create: {
        scope: 'CITY',
        scopeKey,
        cityId,
        zoneId: null,
        categoryId: null,
        version: 1,
      },
      update: {},
    });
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

  const [roleCount, permissionCount, vehicleCount, serviceCount, pricingCount, zoneCount, userCount] =
    await Promise.all([
      prisma.role.count(),
      prisma.permission.count(),
      prisma.vehicleCategory.count(),
      prisma.serviceCategory.count(),
      prisma.pricingConfiguration.count({ where: { isActive: true } }),
      prisma.serviceZone.count(),
      prisma.user.count(),
    ]);

  console.log(
    `Production reference seed complete: roles=${roleCount} permissions=${permissionCount} ` +
      `vehicleCategories=${vehicleCount} serviceCategories=${serviceCount} ` +
      `activePricing=${pricingCount} zones=${zoneCount} users(untouched)=${userCount}`,
  );
}

main()
  .catch((error) => {
    console.error('Production reference seed failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

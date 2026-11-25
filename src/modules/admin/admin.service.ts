import { DocumentStatus, Gender, PilotStatus, Prisma, UserStatus } from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';
import { evaluateShePilotEligibility } from '../matching/sheEligibility';

const ACTIVE_RIDE_STATUSES = [
  'REQUESTED',
  'SEARCHING',
  'OFFERED',
  'ACCEPTED',
  'ARRIVED',
  'IN_PROGRESS',
] as const;

const OPEN_SOS_STATUSES = [
  'OPEN',
  'TRIGGERED',
  'INCIDENT_CREATED',
  'CONTACTS_NOTIFIED',
  'ADMIN_ALERTED',
  'RESPONDER_SEARCHING',
  'RESPONDER_OFFERED',
  'RESPONDER_ACCEPTED',
  'RESPONDER_EN_ROUTE',
  'RESPONDER_ARRIVED',
  'ASSISTANCE_ACTIVE',
  'EMERGENCY_HANDOVER',
  'ACKNOWLEDGED',
  'NO_LOCATION',
  'NO_RESPONDER_AVAILABLE',
  'FALSE_ALARM_REVIEW',
] as const;

/** GPS older than this is treated as stale for live ops. */
const GPS_STALE_MS = 90_000;

const rideListInclude = {
  customer: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      user: { select: { phone: true } },
    },
  },
  pilot: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      user: { select: { phone: true } },
      location: true,
    },
  },
  vehicle: {
    select: {
      id: true,
      plateNumber: true,
      make: true,
      model: true,
      category: { select: { code: true, name: true } },
    },
  },
  serviceCategory: { select: { id: true, code: true, name: true } },
  payment: true,
  commission: true,
} satisfies Prisma.RideInclude;

export class AdminService {
  async dashboard(query: { from?: string; to?: string } = {}) {
    const { from, to } = resolveRange(query.from, query.to);
    const todayStart = startOfUtcDay();
    const todayEnd = endOfUtcDay(todayStart);

    const [
      totalCustomers,
      activeCustomers,
      totalPilots,
      approvedPilots,
      onlinePilots,
      offlinePilots,
      busyPilots,
      activeRides,
      searchingRides,
      scheduledRides,
      completedRidesToday,
      cancelledRidesToday,
      completedInRange,
      cancelledInRange,
      ridesInRange,
      revenueAgg,
      commissionAgg,
      pilotEarningsAgg,
      pendingPayments,
      pendingPayouts,
      openSos,
      pendingPilotVerifications,
      modeGroups,
      hourlyCompleted,
    ] = await Promise.all([
      prisma.customer.count(),
      prisma.customer.count({ where: { user: { status: UserStatus.ACTIVE } } }),
      prisma.pilot.count(),
      prisma.pilot.count({ where: { status: PilotStatus.ACTIVE } }),
      prisma.pilotAvailability.count({ where: { status: 'ONLINE' } }),
      prisma.pilotAvailability.count({ where: { status: 'OFFLINE' } }),
      prisma.pilotAvailability.count({ where: { status: 'BUSY' } }),
      prisma.ride.count({ where: { status: { in: [...ACTIVE_RIDE_STATUSES] } } }),
      prisma.ride.count({
        where: { status: { in: ['REQUESTED', 'SEARCHING', 'OFFERED'] } },
      }),
      prisma.ride.count({
        where: {
          rideType: 'SCHEDULED',
          status: { in: ['SCHEDULED', 'REQUESTED', 'SEARCHING', 'OFFERED', 'ACCEPTED'] },
        },
      }),
      prisma.ride.count({
        where: {
          status: { in: ['COMPLETED', 'PAYMENT_PENDING', 'PAID', 'SETTLED'] },
          completedAt: { gte: todayStart, lte: todayEnd },
        },
      }),
      prisma.ride.count({
        where: {
          status: 'CANCELLED',
          cancelledAt: { gte: todayStart, lte: todayEnd },
        },
      }),
      prisma.ride.count({
        where: {
          status: { in: ['COMPLETED', 'PAYMENT_PENDING', 'PAID', 'SETTLED'] },
          completedAt: { gte: from, lte: to },
        },
      }),
      prisma.ride.count({
        where: {
          status: 'CANCELLED',
          cancelledAt: { gte: from, lte: to },
        },
      }),
      prisma.ride.count({ where: { createdAt: { gte: from, lte: to } } }),
      prisma.payment.aggregate({
        _sum: { amount: true },
        where: {
          status: { in: ['CAPTURED', 'AUTHORIZED'] },
          createdAt: { gte: from, lte: to },
        },
      }),
      prisma.commission.aggregate({
        _sum: { commissionAmount: true, pilotPayable: true },
        where: { createdAt: { gte: from, lte: to } },
      }),
      prisma.commission.aggregate({
        _sum: { pilotPayable: true },
        where: { createdAt: { gte: from, lte: to } },
      }),
      prisma.payment.count({ where: { status: { in: ['PENDING', 'CREATED'] } } }),
      prisma.pilotPayout.aggregate({
        _sum: { amount: true },
        where: { status: { in: ['PENDING', 'PROCESSING'] } },
      }),
      prisma.sOSIncident.count({
        where: { status: { in: [...OPEN_SOS_STATUSES] } },
      }),
      prisma.pilotVerification.count({
        where: { status: { in: [DocumentStatus.PENDING] } },
      }),
      prisma.ride.groupBy({
        by: ['mode'],
        where: { createdAt: { gte: from, lte: to } },
        _count: { _all: true },
      }),
      prisma.$queryRaw<Array<{ hour: number; count: bigint }>>`
        SELECT EXTRACT(HOUR FROM created_at AT TIME ZONE 'UTC')::int AS hour,
               COUNT(*)::bigint AS count
        FROM rides
        WHERE created_at >= ${from} AND created_at <= ${to}
        GROUP BY 1
        ORDER BY 1
      `,
    ]);

    const rideVolumeByDay = await prisma.$queryRaw<
      Array<{ day: Date; count: bigint; completed: bigint; cancelled: bigint }>
    >`
      SELECT date_trunc('day', created_at) AS day,
             COUNT(*)::bigint AS count,
             COUNT(*) FILTER (
               WHERE status IN ('COMPLETED','PAYMENT_PENDING','PAID','SETTLED')
             )::bigint AS completed,
             COUNT(*) FILTER (WHERE status = 'CANCELLED')::bigint AS cancelled
      FROM rides
      WHERE created_at >= ${from} AND created_at <= ${to}
      GROUP BY 1
      ORDER BY 1
    `;

    const revenueByDay = await prisma.$queryRaw<
      Array<{ day: Date; gross: Prisma.Decimal | null; commission: Prisma.Decimal | null }>
    >`
      SELECT date_trunc('day', p.created_at) AS day,
             COALESCE(SUM(p.amount), 0) AS gross,
             COALESCE(SUM(c.commission_amount), 0) AS commission
      FROM payments p
      LEFT JOIN commissions c ON c.ride_id = p.ride_id
      WHERE p.created_at >= ${from}
        AND p.created_at <= ${to}
        AND p.status IN ('CAPTURED','AUTHORIZED')
      GROUP BY 1
      ORDER BY 1
    `;

    const registrationsByDay = await buildRegistrationSeries(from, to);

    const demandByHour = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      rides: Number(hourlyCompleted.find((r) => Number(r.hour) === hour)?.count ?? 0),
    }));

    return {
      range: { from: from.toISOString(), to: to.toISOString() },
      kpis: {
        totalCustomers,
        activeCustomers,
        totalPilots,
        approvedPilots,
        onlinePilots,
        offlinePilots,
        busyPilots,
        activeRides,
        searchingRides,
        scheduledRides,
        completedRidesToday,
        cancelledRidesToday,
        completedRides: completedInRange,
        cancelledRides: cancelledInRange,
        ridesInRange,
        ridesToday: completedRidesToday + cancelledRidesToday + activeRides,
        revenueToday: Number(revenueAgg._sum.amount ?? 0),
        grossBookingValueInr: Number(revenueAgg._sum.amount ?? 0),
        flytCommission: Number(commissionAgg._sum.commissionAmount ?? 0),
        commissionToday: Number(commissionAgg._sum.commissionAmount ?? 0),
        pilotEarnings: Number(pilotEarningsAgg._sum.pilotPayable ?? 0),
        pendingPayments,
        pendingPayouts: Number(pendingPayouts._sum.amount ?? 0),
        openSos,
        activeSosIncidents: openSos,
        pendingPilotVerifications,
        registeredCustomers: totalCustomers,
        onlinePilotsVsDemand: {
          onlinePilots,
          activeRides,
          searchingRides,
        },
      },
      charts: {
        rideVolume: rideVolumeByDay.map((r) => ({
          day: new Date(r.day).toISOString(),
          total: Number(r.count),
          completed: Number(r.completed),
          cancelled: Number(r.cancelled),
        })),
        demandByHour,
        revenueTrends: revenueByDay.map((r) => ({
          day: new Date(r.day).toISOString(),
          gross: Number(r.gross ?? 0),
          commission: Number(r.commission ?? 0),
        })),
        registrations: registrationsByDay,
        modeDistribution: modeGroups.map((m) => ({
          mode: m.mode,
          count: m._count._all,
        })),
      },
      // Back-compat with existing Admin FE fields
      ridesToday: completedRidesToday + cancelledRidesToday + activeRides,
      activePilots: onlinePilots,
      openSos,
      pendingPayments,
      commissionToday: Number(commissionAgg._sum.commissionAmount ?? 0),
    };
  }

  async liveOperations() {
    const staleBefore = new Date(Date.now() - GPS_STALE_MS);

    const [activeRides, openSos, onlinePilots] = await Promise.all([
      prisma.ride.findMany({
        where: { status: { in: [...ACTIVE_RIDE_STATUSES] } },
        include: rideListInclude,
        orderBy: { createdAt: 'desc' },
        take: 200,
      }),
      prisma.sOSIncident.findMany({
        where: { status: { in: [...OPEN_SOS_STATUSES] } },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: {
          id: true,
          incidentNumber: true,
          status: true,
          severity: true,
          rideId: true,
          createdAt: true,
          lastLatitude: true,
          lastLongitude: true,
          lastLocationAt: true,
          triggerLatitude: true,
          triggerLongitude: true,
        },
      }),
      prisma.pilot.findMany({
        where: {
          availability: { status: { in: ['ONLINE', 'BUSY'] } },
        },
        include: {
          user: { select: { phone: true, status: true } },
          availability: true,
          location: true,
          vehicles: {
            where: { status: 'ACTIVE' },
            take: 1,
            include: { category: { select: { code: true, name: true } } },
          },
        },
        take: 500,
      }),
    ]);

    const rides = activeRides.map((ride) => {
      const pilotLoc = ride.pilot?.location;
      const recordedAt = pilotLoc?.recordedAt ?? null;
      const stale = !recordedAt || recordedAt < staleBefore;
      return {
        id: ride.id,
        rideNumber: ride.rideNumber,
        status: ride.status,
        mode: ride.mode,
        rideType: ride.rideType,
        scheduledPickupAt: ride.scheduledPickupAt,
        pickupAddress: ride.pickupAddress,
        dropAddress: ride.dropAddress,
        pickupLat: Number(ride.pickupLat),
        pickupLng: Number(ride.pickupLng),
        dropLat: Number(ride.dropLat),
        dropLng: Number(ride.dropLng),
        estimatedFare: Number(ride.estimatedFare),
        finalFare: ride.finalFare != null ? Number(ride.finalFare) : null,
        createdAt: ride.createdAt,
        customer: ride.customer,
        pilot: ride.pilot
          ? {
              id: ride.pilot.id,
              firstName: ride.pilot.firstName,
              lastName: ride.pilot.lastName,
              phone: ride.pilot.user?.phone ?? null,
              location:
                pilotLoc && !stale
                  ? {
                      latitude: Number(pilotLoc.latitude),
                      longitude: Number(pilotLoc.longitude),
                      heading: pilotLoc.heading != null ? Number(pilotLoc.heading) : null,
                      speedMps: pilotLoc.speedMps != null ? Number(pilotLoc.speedMps) : null,
                      recordedAt: pilotLoc.recordedAt,
                      stale: false,
                    }
                  : pilotLoc
                    ? {
                        latitude: null,
                        longitude: null,
                        heading: null,
                        speedMps: null,
                        recordedAt: pilotLoc.recordedAt,
                        stale: true,
                      }
                    : null,
            }
          : null,
        vehicle: ride.vehicle,
        serviceCategory: ride.serviceCategory,
        payment: ride.payment,
      };
    });

    const pilots = onlinePilots.map((p) => {
      const loc = p.location;
      const stale = !loc?.recordedAt || loc.recordedAt < staleBefore;
      const vehicle = p.vehicles[0] ?? null;
      return {
        id: p.id,
        firstName: p.firstName,
        lastName: p.lastName,
        phone: p.user.phone,
        status: p.status,
        availability: p.availability?.status ?? 'OFFLINE',
        sheEligible: p.sheEligible,
        vehicle: vehicle
          ? {
              id: vehicle.id,
              plateNumber: vehicle.plateNumber,
              category: vehicle.category,
            }
          : null,
        location:
          loc && !stale
            ? {
                latitude: Number(loc.latitude),
                longitude: Number(loc.longitude),
                heading: loc.heading != null ? Number(loc.heading) : null,
                speedMps: loc.speedMps != null ? Number(loc.speedMps) : null,
                recordedAt: loc.recordedAt,
                stale: false,
              }
            : {
                latitude: null,
                longitude: null,
                heading: null,
                speedMps: null,
                recordedAt: loc?.recordedAt ?? null,
                stale: true,
              },
      };
    });

    const sos = openSos.map((i) => ({
      ...i,
      lastLatitude: i.lastLatitude != null ? Number(i.lastLatitude) : null,
      lastLongitude: i.lastLongitude != null ? Number(i.lastLongitude) : null,
      triggerLatitude: i.triggerLatitude != null ? Number(i.triggerLatitude) : null,
      triggerLongitude: i.triggerLongitude != null ? Number(i.triggerLongitude) : null,
      locationStale: !i.lastLocationAt || i.lastLocationAt < staleBefore,
    }));

    return {
      generatedAt: new Date().toISOString(),
      gpsStaleAfterSeconds: GPS_STALE_MS / 1000,
      counts: {
        activeRides: rides.length,
        searching: rides.filter((r) =>
          ['REQUESTED', 'SEARCHING', 'OFFERED'].includes(r.status),
        ).length,
        inProgress: rides.filter((r) =>
          ['ACCEPTED', 'ARRIVED', 'IN_PROGRESS'].includes(r.status),
        ).length,
        onlinePilots: pilots.filter((p) => p.availability === 'ONLINE').length,
        busyPilots: pilots.filter((p) => p.availability === 'BUSY').length,
        openSos: sos.length,
        stalePilotLocations: pilots.filter((p) => p.location?.stale).length,
      },
      rides,
      pilots,
      sos,
    };
  }

  async listFleetPilots(query: {
    availability?: string;
    includeOffline?: boolean;
    page?: number;
    limit?: number;
  }) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 200, 500);
    const staleBefore = new Date(Date.now() - GPS_STALE_MS);

    const availabilityFilter = query.availability
      ? { status: query.availability.toUpperCase() as never }
      : query.includeOffline
        ? undefined
        : { status: { in: ['ONLINE', 'BUSY'] as never } };

    const where: Prisma.PilotWhereInput = {
      ...(availabilityFilter ? { availability: availabilityFilter } : {}),
    };

    const [items, total] = await Promise.all([
      prisma.pilot.findMany({
        where,
        include: {
          user: { select: { phone: true, status: true } },
          availability: true,
          location: true,
          verification: true,
          vehicles: {
            where: { status: 'ACTIVE' },
            take: 1,
            include: { category: { select: { code: true, name: true } } },
          },
          rides: {
            where: { status: { in: [...ACTIVE_RIDE_STATUSES] } },
            take: 1,
            select: { id: true, rideNumber: true, status: true },
          },
        },
        orderBy: { updatedAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.pilot.count({ where }),
    ]);

    return {
      items: items.map((p) => {
        const loc = p.location;
        const stale = !loc?.recordedAt || loc.recordedAt < staleBefore;
        return {
          id: p.id,
          firstName: p.firstName,
          lastName: p.lastName,
          phone: p.user.phone,
          status: p.status,
          sheEligible: p.sheEligible,
          verificationStatus: p.verification?.status ?? null,
          availability: p.availability?.status ?? 'OFFLINE',
          activeRide: p.rides[0] ?? null,
          vehicle: p.vehicles[0]
            ? {
                id: p.vehicles[0].id,
                plateNumber: p.vehicles[0].plateNumber,
                category: p.vehicles[0].category,
              }
            : null,
          location:
            loc && !stale
              ? {
                  latitude: Number(loc.latitude),
                  longitude: Number(loc.longitude),
                  heading: loc.heading != null ? Number(loc.heading) : null,
                  speedMps: loc.speedMps != null ? Number(loc.speedMps) : null,
                  recordedAt: loc.recordedAt,
                  stale: false,
                }
              : {
                  latitude: null,
                  longitude: null,
                  heading: null,
                  speedMps: null,
                  recordedAt: loc?.recordedAt ?? null,
                  stale: true,
                },
        };
      }),
      total,
      page,
      limit,
      gpsStaleAfterSeconds: GPS_STALE_MS / 1000,
    };
  }

  async listRides(query: {
    status?: string;
    rideType?: string;
    mode?: string;
    q?: string;
    from?: string;
    to?: string;
    page?: number;
    limit?: number;
  }) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    const where: Prisma.RideWhereInput = {};

    if (query.status) {
      const statuses = query.status.split(',').map((s) => s.trim().toUpperCase());
      where.status = statuses.length > 1 ? { in: statuses as never } : (statuses[0] as never);
    }
    if (query.rideType) where.rideType = query.rideType.toUpperCase() as never;
    if (query.mode) where.mode = query.mode.toUpperCase() as never;
    if (query.from || query.to) {
      where.createdAt = {};
      if (query.from) where.createdAt.gte = new Date(query.from);
      if (query.to) where.createdAt.lte = new Date(query.to);
    }
    if (query.q?.trim()) {
      const q = query.q.trim();
      where.OR = [
        { rideNumber: { contains: q, mode: 'insensitive' } },
        { pickupAddress: { contains: q, mode: 'insensitive' } },
        { dropAddress: { contains: q, mode: 'insensitive' } },
        { customer: { firstName: { contains: q, mode: 'insensitive' } } },
        { customer: { lastName: { contains: q, mode: 'insensitive' } } },
        { customer: { user: { phone: { contains: q } } } },
        { pilot: { firstName: { contains: q, mode: 'insensitive' } } },
        { pilot: { lastName: { contains: q, mode: 'insensitive' } } },
        { pilot: { user: { phone: { contains: q } } } },
        { vehicle: { plateNumber: { contains: q, mode: 'insensitive' } } },
      ];
      // UUID exact match
      if (/^[0-9a-f-]{36}$/i.test(q)) {
        where.OR.push({ id: q });
      }
    }

    const [items, total] = await Promise.all([
      prisma.ride.findMany({
        where,
        include: rideListInclude,
        orderBy: [{ scheduledPickupAt: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.ride.count({ where }),
    ]);

    return { items, total, page, limit };
  }

  async getScheduleSettings() {
    const { getScheduleSettings } = await import('../scheduling/schedule-settings.service');
    return getScheduleSettings(true);
  }

  async updateScheduleSettings(patch: Record<string, unknown>, adminUserId: string) {
    const { updateScheduleSettings } = await import('../scheduling/schedule-settings.service');
    return updateScheduleSettings(patch as never, adminUserId);
  }

  async listPilots(query: {
    status?: string;
    availability?: string;
    verification?: string;
    q?: string;
    page?: number;
    limit?: number;
  }) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    const where: Prisma.PilotWhereInput = {};

    if (query.status) where.status = query.status.toUpperCase() as never;
    if (query.availability) {
      where.availability = { status: query.availability.toUpperCase() as never };
    }
    if (query.verification) {
      where.verification = { status: query.verification.toUpperCase() as never };
    }
    if (query.q?.trim()) {
      const q = query.q.trim();
      where.OR = [
        { firstName: { contains: q, mode: 'insensitive' } },
        { lastName: { contains: q, mode: 'insensitive' } },
        { user: { phone: { contains: q } } },
        { user: { email: { contains: q, mode: 'insensitive' } } },
      ];
      if (/^[0-9a-f-]{36}$/i.test(q)) where.OR.push({ id: q });
    }

    const [items, total] = await Promise.all([
      prisma.pilot.findMany({
        where,
        include: {
          user: { select: { phone: true, status: true, email: true } },
          availability: true,
          verification: true,
          location: true,
          vehicles: {
            take: 3,
            include: { category: { select: { code: true, name: true } } },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.pilot.count({ where }),
    ]);

    return { items, total, page, limit };
  }

  async getPilotDetail(pilotId: string) {
    const pilot = await prisma.pilot.findUnique({
      where: { id: pilotId },
      include: {
        user: { select: { id: true, phone: true, email: true, status: true, createdAt: true } },
        availability: true,
        verification: true,
        location: true,
        documents: {
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            type: true,
            status: true,
            fileName: true,
            mimeType: true,
            expiresAt: true,
            reviewedAt: true,
            rejectionReason: true,
            createdAt: true,
            storageKey: true,
          },
        },
        vehicles: {
          include: { category: true },
        },
      },
    });
    if (!pilot) throw AppError.notFound('Pilot not found');

    const [rideStats, earnings, recentRides, sosCount] = await Promise.all([
      prisma.ride.groupBy({
        by: ['status'],
        where: { pilotId },
        _count: { _all: true },
      }),
      prisma.commission.aggregate({
        _sum: { pilotPayable: true, commissionAmount: true },
        where: { ride: { pilotId } },
      }),
      prisma.ride.findMany({
        where: { pilotId },
        include: {
          customer: { select: { id: true, firstName: true, lastName: true } },
          payment: { select: { status: true, amount: true } },
          serviceCategory: { select: { code: true, name: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 25,
      }),
      prisma.sOSIncident.count({
        where: {
          OR: [{ pilotId }, { responderAssignment: { is: { pilotId } } }],
        },
      }),
    ]);

    const staleBefore = new Date(Date.now() - GPS_STALE_MS);
    const loc = pilot.location;
    const stale = !loc?.recordedAt || loc.recordedAt < staleBefore;

    const documents = pilot.documents.map((d) => {
      const { storageKey, ...safe } = d;
      const key = (storageKey ?? '').replace(/^\/+/, '');
      return {
        ...safe,
        hasFile: Boolean(storageKey),
        viewPath:
          storageKey && /^https?:\/\//i.test(storageKey)
            ? storageKey
            : storageKey
              ? `/uploads/${key}`
              : null,
      };
    });

    return {
      ...pilot,
      documents,
      ratingAvg: Number(pilot.ratingAvg),
      location: loc
        ? {
            latitude: stale ? null : Number(loc.latitude),
            longitude: stale ? null : Number(loc.longitude),
            heading: loc.heading != null ? Number(loc.heading) : null,
            speedMps: loc.speedMps != null ? Number(loc.speedMps) : null,
            recordedAt: loc.recordedAt,
            stale,
          }
        : null,
      stats: {
        byStatus: Object.fromEntries(rideStats.map((r) => [r.status, r._count._all])),
        totalRides: rideStats.reduce((n, r) => n + r._count._all, 0),
        completedRides: rideStats
          .filter((r) =>
            ['COMPLETED', 'PAYMENT_PENDING', 'PAID', 'SETTLED'].includes(r.status),
          )
          .reduce((n, r) => n + r._count._all, 0),
        cancelledRides: rideStats
          .filter((r) => r.status === 'CANCELLED')
          .reduce((n, r) => n + r._count._all, 0),
        earnings: Number(earnings._sum.pilotPayable ?? 0),
        commission: Number(earnings._sum.commissionAmount ?? 0),
        sosIncidents: sosCount,
      },
      recentRides,
    };
  }

  async approvePilot(pilotId: string, adminUserId: string, notes?: string) {
    const pilot = await prisma.pilot.findUnique({
      where: { id: pilotId },
      include: { verification: true },
    });
    if (!pilot) throw AppError.notFound('Pilot not found');

    const previous = {
      status: pilot.status,
      verificationStatus: pilot.verification?.status ?? null,
    };

    const updated = await prisma.$transaction(async (tx) => {
      const verification = await tx.pilotVerification.upsert({
        where: { pilotId },
        create: {
          pilotId,
          status: DocumentStatus.APPROVED,
          verifiedBy: adminUserId,
          verifiedAt: new Date(),
          notes: notes ?? null,
        },
        update: {
          status: DocumentStatus.APPROVED,
          verifiedBy: adminUserId,
          verifiedAt: new Date(),
          notes: notes ?? null,
        },
      });

      const next = await tx.pilot.update({
        where: { id: pilotId },
        data: { status: PilotStatus.ACTIVE },
        include: { verification: true, availability: true, user: { select: { phone: true } } },
      });

      await tx.auditLog.create({
        data: {
          actorId: adminUserId,
          action: 'PILOT_APPROVED',
          entityType: 'Pilot',
          entityId: pilotId,
          metadata: { previous, notes: notes ?? null, verificationId: verification.id },
        },
      });

      return next;
    });

    return updated;
  }

  async rejectPilot(pilotId: string, adminUserId: string, reason: string) {
    if (!reason?.trim()) throw AppError.validation('Rejection reason is required');

    const pilot = await prisma.pilot.findUnique({
      where: { id: pilotId },
      include: { verification: true },
    });
    if (!pilot) throw AppError.notFound('Pilot not found');

    const previous = {
      status: pilot.status,
      verificationStatus: pilot.verification?.status ?? null,
    };

    return prisma.$transaction(async (tx) => {
      await tx.pilotVerification.upsert({
        where: { pilotId },
        create: {
          pilotId,
          status: DocumentStatus.REJECTED,
          verifiedBy: adminUserId,
          verifiedAt: new Date(),
          notes: reason,
        },
        update: {
          status: DocumentStatus.REJECTED,
          verifiedBy: adminUserId,
          verifiedAt: new Date(),
          notes: reason,
        },
      });

      const next = await tx.pilot.update({
        where: { id: pilotId },
        data: {
          status: PilotStatus.REJECTED,
          sheEligible: false,
        },
        include: { verification: true, availability: true },
      });

      await tx.pilotAvailability.upsert({
        where: { pilotId },
        create: { pilotId, status: 'OFFLINE', lastOfflineAt: new Date() },
        update: { status: 'OFFLINE', lastOfflineAt: new Date() },
      });

      await tx.auditLog.create({
        data: {
          actorId: adminUserId,
          action: 'PILOT_REJECTED',
          entityType: 'Pilot',
          entityId: pilotId,
          metadata: { previous, reason },
        },
      });

      return next;
    });
  }

  async setPilotStatus(
    pilotId: string,
    status: 'ACTIVE' | 'SUSPENDED' | 'INACTIVE',
    adminUserId: string,
    reason?: string,
  ) {
    if (status === 'SUSPENDED' && !reason?.trim()) {
      throw AppError.validation('Suspension reason is required');
    }

    const pilot = await prisma.pilot.findUnique({ where: { id: pilotId } });
    if (!pilot) throw AppError.notFound('Pilot not found');

    const previous = { status: pilot.status };

    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.pilot.update({
        where: { id: pilotId },
        data: {
          status: status as PilotStatus,
          ...(status !== 'ACTIVE' ? { sheEligible: false } : {}),
        },
        include: { verification: true, availability: true, user: true },
      });

      if (status === 'SUSPENDED' || status === 'INACTIVE') {
        await tx.pilotAvailability.upsert({
          where: { pilotId },
          create: { pilotId, status: 'OFFLINE', lastOfflineAt: new Date() },
          update: { status: 'OFFLINE', lastOfflineAt: new Date() },
        });
        await tx.user.update({
          where: { id: pilot.userId },
          data: { status: status === 'SUSPENDED' ? UserStatus.SUSPENDED : UserStatus.ACTIVE },
        });
      } else {
        await tx.user.update({
          where: { id: pilot.userId },
          data: { status: UserStatus.ACTIVE },
        });
      }

      await tx.auditLog.create({
        data: {
          actorId: adminUserId,
          action: `PILOT_STATUS_${status}`,
          entityType: 'Pilot',
          entityId: pilotId,
          metadata: { previous, reason: reason ?? null },
        },
      });

      return next;
    });

    return updated;
  }

  async listCustomers(query: {
    page?: number;
    limit?: number;
    q?: string;
    status?: string;
  }) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    const where: Prisma.CustomerWhereInput = {};

    if (query.status) {
      where.user = { status: query.status.toUpperCase() as never };
    }
    if (query.q?.trim()) {
      const q = query.q.trim();
      where.OR = [
        { firstName: { contains: q, mode: 'insensitive' } },
        { lastName: { contains: q, mode: 'insensitive' } },
        { user: { phone: { contains: q } } },
        { user: { email: { contains: q, mode: 'insensitive' } } },
      ];
      if (/^[0-9a-f-]{36}$/i.test(q)) where.OR.push({ id: q });
    }

    const [items, total] = await Promise.all([
      prisma.customer.findMany({
        where,
        include: {
          user: { select: { phone: true, status: true, email: true } },
          modeEligibilities: true,
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.customer.count({ where }),
    ]);

    const customerIds = items.map((c) => c.id);
    const [rideCounts, spendAggs, lastRides] = await Promise.all([
      prisma.ride.groupBy({
        by: ['customerId', 'status'],
        where: { customerId: { in: customerIds } },
        _count: { _all: true },
      }),
      prisma.payment.groupBy({
        by: ['customerId'],
        where: {
          customerId: { in: customerIds },
          status: { in: ['CAPTURED', 'AUTHORIZED'] },
        },
        _sum: { amount: true },
      }),
      prisma.ride.findMany({
        where: { customerId: { in: customerIds } },
        orderBy: { createdAt: 'desc' },
        distinct: ['customerId'],
        select: { customerId: true, createdAt: true, completedAt: true },
      }),
    ]);

    const enriched = items.map((c) => {
      const stats = rideCounts.filter((r) => r.customerId === c.id);
      const totalRides = stats.reduce((n, r) => n + r._count._all, 0);
      const completedRides = stats
        .filter((r) =>
          ['COMPLETED', 'PAYMENT_PENDING', 'PAID', 'SETTLED'].includes(r.status),
        )
        .reduce((n, r) => n + r._count._all, 0);
      const cancelledRides = stats
        .filter((r) => r.status === 'CANCELLED')
        .reduce((n, r) => n + r._count._all, 0);
      const spend = spendAggs.find((s) => s.customerId === c.id);
      const last = lastRides.find((r) => r.customerId === c.id);
      return {
        ...c,
        email: c.user?.email ?? null,
        stats: {
          totalRides,
          completedRides,
          cancelledRides,
          lifetimeSpending: Number(spend?._sum.amount ?? 0),
          lastRideAt: last?.completedAt ?? last?.createdAt ?? null,
        },
      };
    });

    return { items: enriched, total, page, limit };
  }

  async getCustomerDetail(customerId: string) {
    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
      include: {
        user: { select: { id: true, phone: true, email: true, status: true, createdAt: true } },
        modeEligibilities: true,
        modeSetting: true,
        savedPlaces: {
          select: {
            id: true,
            kind: true,
            label: true,
            address: true,
            latitude: true,
            longitude: true,
            createdAt: true,
          },
        },
      },
    });
    if (!customer) throw AppError.notFound('Customer not found');

    const [rideStats, spend, recentRides, scheduledRides, payments, sosIncidents] =
      await Promise.all([
        prisma.ride.groupBy({
          by: ['status'],
          where: { customerId },
          _count: { _all: true },
        }),
        prisma.payment.aggregate({
          _sum: { amount: true },
          where: {
            customerId,
            status: { in: ['CAPTURED', 'AUTHORIZED'] },
          },
        }),
        prisma.ride.findMany({
          where: { customerId },
          include: {
            pilot: { select: { id: true, firstName: true, lastName: true } },
            payment: { select: { status: true, amount: true, method: true } },
            serviceCategory: { select: { code: true, name: true } },
            cancellation: true,
          },
          orderBy: { createdAt: 'desc' },
          take: 40,
        }),
        prisma.ride.findMany({
          where: {
            customerId,
            rideType: 'SCHEDULED',
            status: { in: ['SCHEDULED', 'REQUESTED', 'SEARCHING', 'OFFERED', 'ACCEPTED'] },
          },
          orderBy: { scheduledPickupAt: 'asc' },
          take: 20,
        }),
        prisma.payment.findMany({
          where: { customerId },
          orderBy: { createdAt: 'desc' },
          take: 40,
          include: { ride: { select: { rideNumber: true, status: true } } },
        }),
        prisma.sOSIncident.findMany({
          where: { customerId },
          orderBy: { createdAt: 'desc' },
          take: 20,
          select: {
            id: true,
            incidentNumber: true,
            status: true,
            severity: true,
            rideId: true,
            createdAt: true,
          },
        }),
      ]);

    return {
      ...customer,
      stats: {
        byStatus: Object.fromEntries(rideStats.map((r) => [r.status, r._count._all])),
        totalRides: rideStats.reduce((n, r) => n + r._count._all, 0),
        completedRides: rideStats
          .filter((r) =>
            ['COMPLETED', 'PAYMENT_PENDING', 'PAID', 'SETTLED'].includes(r.status),
          )
          .reduce((n, r) => n + r._count._all, 0),
        cancelledRides: rideStats
          .filter((r) => r.status === 'CANCELLED')
          .reduce((n, r) => n + r._count._all, 0),
        lifetimeSpending: Number(spend._sum.amount ?? 0),
      },
      recentRides,
      scheduledRides,
      payments,
      sosIncidents,
    };
  }

  async setCustomerStatus(
    customerId: string,
    status: 'ACTIVE' | 'SUSPENDED',
    adminUserId: string,
    reason?: string,
  ) {
    if (status === 'SUSPENDED' && !reason?.trim()) {
      throw AppError.validation('Suspension reason is required');
    }

    const customer = await prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw AppError.notFound('Customer not found');

    const previousUser = await prisma.user.findUnique({
      where: { id: customer.userId },
      select: { status: true },
    });

    const updated = await prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id: customer.userId },
        data: { status: status as UserStatus },
      });

      await tx.auditLog.create({
        data: {
          actorId: adminUserId,
          action: status === 'SUSPENDED' ? 'CUSTOMER_SUSPENDED' : 'CUSTOMER_REACTIVATED',
          entityType: 'Customer',
          entityId: customerId,
          metadata: {
            previous: previousUser?.status ?? null,
            reason: reason ?? null,
          },
        },
      });

      return user;
    });

    return {
      customerId,
      userId: updated.id,
      status: updated.status,
    };
  }

  async listPayments(query: { page?: number; limit?: number; status?: string; q?: string }) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    const where: Prisma.PaymentWhereInput = {};
    if (query.status) where.status = query.status.toUpperCase() as never;
    if (query.q?.trim()) {
      const q = query.q.trim();
      where.OR = [
        { ride: { rideNumber: { contains: q, mode: 'insensitive' } } },
        { id: /^[0-9a-f-]{36}$/i.test(q) ? q : undefined },
      ].filter(Boolean) as never;
    }

    const [items, total] = await Promise.all([
      prisma.payment.findMany({
        where,
        include: {
          ride: { select: { rideNumber: true, status: true } },
          customer: { select: { id: true, firstName: true, lastName: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.payment.count({ where }),
    ]);

    return {
      items: items.map((p) => ({ ...p, amount: Number(p.amount) })),
      total,
      page,
      limit,
    };
  }

  async listAuditLogs(query: {
    page?: number;
    limit?: number;
    entityType?: string;
    action?: string;
  }) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 50, 100);
    const where: Prisma.AuditLogWhereInput = {};
    if (query.entityType) where.entityType = query.entityType;
    if (query.action) where.action = { contains: query.action, mode: 'insensitive' };

    const [items, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        include: {
          actor: {
            select: {
              id: true,
              email: true,
              admin: { select: { firstName: true, lastName: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.auditLog.count({ where }),
    ]);

    return { items, total, page, limit };
  }

  async globalSearch(q: string) {
    const query = q.trim();
    if (query.length < 2) {
      return { customers: [], pilots: [], rides: [], sos: [] };
    }

    const isUuid = /^[0-9a-f-]{36}$/i.test(query);

    const [customers, pilots, rides, sos] = await Promise.all([
      prisma.customer.findMany({
        where: {
          OR: [
            ...(isUuid ? [{ id: query }] : []),
            { firstName: { contains: query, mode: 'insensitive' } },
            { lastName: { contains: query, mode: 'insensitive' } },
            { user: { phone: { contains: query } } },
          ],
        },
        take: 10,
        include: { user: { select: { phone: true } } },
      }),
      prisma.pilot.findMany({
        where: {
          OR: [
            ...(isUuid ? [{ id: query }] : []),
            { firstName: { contains: query, mode: 'insensitive' } },
            { lastName: { contains: query, mode: 'insensitive' } },
            { user: { phone: { contains: query } } },
            { vehicles: { some: { plateNumber: { contains: query, mode: 'insensitive' } } } },
          ],
        },
        take: 10,
        include: { user: { select: { phone: true } } },
      }),
      prisma.ride.findMany({
        where: {
          OR: [
            ...(isUuid ? [{ id: query }] : []),
            { rideNumber: { contains: query, mode: 'insensitive' } },
          ],
        },
        take: 10,
        select: {
          id: true,
          rideNumber: true,
          status: true,
          pickupAddress: true,
          dropAddress: true,
          createdAt: true,
        },
      }),
      prisma.sOSIncident.findMany({
        where: {
          OR: [
            ...(isUuid ? [{ id: query }] : []),
            { incidentNumber: { contains: query, mode: 'insensitive' } },
          ],
        },
        take: 10,
        select: {
          id: true,
          incidentNumber: true,
          status: true,
          severity: true,
          createdAt: true,
        },
      }),
    ]);

    return { customers, pilots, rides, sos };
  }

  async verifyCustomerDob(customerId: string, adminUserId: string) {
    const existing = await prisma.customer.findUnique({ where: { id: customerId } });
    if (!existing) throw AppError.notFound('Customer not found');
    if (!existing.dateOfBirth) {
      throw AppError.validation('Customer has no date of birth on file to verify');
    }

    const { modesService } = await import('../modes/modes.service');
    const age = modesService.ageInYears(existing.dateOfBirth);
    const customer = await prisma.customer.update({
      where: { id: customerId },
      data: { dobVerified: true },
    });

    await prisma.auditLog.create({
      data: {
        actorId: adminUserId,
        action: 'CUSTOMER_DOB_VERIFIED',
        entityType: 'Customer',
        entityId: customerId,
        metadata: {
          ageAtVerification: age,
          silverEligibleAfter: age >= modesService.silverMinAgeYears(),
        },
      },
    });

    return {
      ...customer,
      age,
      silverEligible: modesService.isSilverEligible({
        dateOfBirth: customer.dateOfBirth,
        dobVerified: customer.dobVerified,
      }),
    };
  }

  async getRideDetail(rideId: string) {
    const ride = await prisma.ride.findFirst({
      where: {
        OR: [{ id: rideId }, { rideNumber: rideId }],
      },
      include: {
        customer: {
          include: { user: { select: { phone: true, email: true, status: true } } },
        },
        pilot: {
          include: {
            user: { select: { phone: true, status: true } },
            location: true,
          },
        },
        vehicle: { include: { category: true } },
        serviceCategory: true,
        fareQuote: { include: { breakdown: true } },
        payment: { include: { refunds: true } },
        commission: true,
        cashCollection: true,
        offers: {
          include: {
            pilot: { select: { id: true, firstName: true, lastName: true } },
          },
          orderBy: { createdAt: 'asc' },
        },
        events: { orderBy: { createdAt: 'asc' } },
        cancellation: true,
        tracking: { orderBy: { recordedAt: 'desc' }, take: 50 },
        sosIncidents: {
          select: {
            id: true,
            incidentNumber: true,
            status: true,
            severity: true,
            createdAt: true,
          },
        },
      },
    });
    if (!ride) throw AppError.notFound('Ride not found');

    // Never expose OTP secrets
    const { startOtpHash: _otp, ...safe } = ride;
    void _otp;

    const staleBefore = new Date(Date.now() - GPS_STALE_MS);
    const loc = ride.pilot?.location;
    const stale = !loc?.recordedAt || loc.recordedAt < staleBefore;

    return {
      ...safe,
      startOtpPresent: Boolean(ride.startOtpHash),
      startOtpExpiresAt: ride.startOtpExpiresAt,
      pickupLat: Number(ride.pickupLat),
      pickupLng: Number(ride.pickupLng),
      dropLat: Number(ride.dropLat),
      dropLng: Number(ride.dropLng),
      estimatedFare: Number(ride.estimatedFare),
      finalFare: ride.finalFare != null ? Number(ride.finalFare) : null,
      distanceKm: ride.distanceKm != null ? Number(ride.distanceKm) : null,
      pilotLiveLocation:
        loc && !stale
          ? {
              latitude: Number(loc.latitude),
              longitude: Number(loc.longitude),
              heading: loc.heading != null ? Number(loc.heading) : null,
              speedMps: loc.speedMps != null ? Number(loc.speedMps) : null,
              recordedAt: loc.recordedAt,
              stale: false,
            }
          : loc
            ? {
                latitude: null,
                longitude: null,
                heading: null,
                speedMps: null,
                recordedAt: loc.recordedAt,
                stale: true,
              }
            : null,
    };
  }

  async getDispatchDiagnostics(rideId: string) {
    const { dispatchService } = await import('../dispatch/dispatch.service');
    return dispatchService.getDispatchDiagnostics(rideId);
  }

  /**
   * Admin-authoritative She Mode eligibility toggle.
   * Only verified ACTIVE FEMALE pilots may be marked sheEligible.
   * Never trust a Pilot self-declared gender alone for matching.
   */
  async setPilotSheEligibility(
    pilotId: string,
    sheEligible: boolean,
    adminUserId: string,
  ) {
    const pilot = await prisma.pilot.findUnique({
      where: { id: pilotId },
      include: { verification: true, availability: true, user: { select: { phone: true } } },
    });
    if (!pilot) throw AppError.notFound('Pilot not found');

    if (sheEligible) {
      if (pilot.gender !== Gender.FEMALE) {
        throw AppError.validation(
          'She Mode eligibility requires an admin-confirmed FEMALE gender on the Pilot profile',
        );
      }
      if (pilot.status !== 'ACTIVE') {
        throw AppError.validation('Pilot must be ACTIVE before granting She Mode eligibility');
      }
      if (pilot.verification?.status !== 'APPROVED') {
        throw AppError.validation('Pilot verification must be APPROVED before She Mode eligibility');
      }
    }

    const updated = await prisma.pilot.update({
      where: { id: pilotId },
      data: { sheEligible },
      include: { verification: true, availability: true },
    });

    await prisma.auditLog.create({
      data: {
        actorId: adminUserId,
        action: sheEligible ? 'PILOT_SHE_ELIGIBILITY_GRANTED' : 'PILOT_SHE_ELIGIBILITY_REVOKED',
        entityType: 'Pilot',
        entityId: pilotId,
        metadata: {
          gender: updated.gender,
          status: updated.status,
          verificationStatus: updated.verification?.status ?? null,
        },
      },
    });

    const eligibility = evaluateShePilotEligibility({
      gender: updated.gender,
      sheEligible: updated.sheEligible,
      status: updated.status,
      verificationStatus: updated.verification?.status ?? null,
      availabilityStatus: updated.availability?.status ?? null,
    });

    return {
      pilotId: updated.id,
      gender: updated.gender,
      status: updated.status,
      sheEligible: updated.sheEligible,
      verificationStatus: updated.verification?.status ?? null,
      currentlyEligibleForSheDispatch: eligibility.eligible,
      exclusionReason: eligibility.reason,
    };
  }

  async reviewPilotDocument(
    pilotId: string,
    documentId: string,
    decision: 'APPROVED' | 'REJECTED',
    adminUserId: string,
    reason?: string,
  ) {
    if (decision === 'REJECTED' && !reason?.trim()) {
      throw AppError.validation('Rejection reason is required');
    }

    const doc = await prisma.pilotDocument.findFirst({
      where: { id: documentId, pilotId },
    });
    if (!doc) throw AppError.notFound('Pilot document not found');

    const previous = { status: doc.status, rejectionReason: doc.rejectionReason };

    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.pilotDocument.update({
        where: { id: documentId },
        data: {
          status: decision === 'APPROVED' ? DocumentStatus.APPROVED : DocumentStatus.REJECTED,
          reviewedBy: adminUserId,
          reviewedAt: new Date(),
          rejectionReason: decision === 'REJECTED' ? reason!.trim() : null,
        },
        select: {
          id: true,
          type: true,
          status: true,
          fileName: true,
          mimeType: true,
          expiresAt: true,
          reviewedAt: true,
          rejectionReason: true,
          createdAt: true,
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: adminUserId,
          action: decision === 'APPROVED' ? 'PILOT_DOCUMENT_APPROVED' : 'PILOT_DOCUMENT_REJECTED',
          entityType: 'PilotDocument',
          entityId: documentId,
          metadata: { pilotId, previous, reason: reason ?? null, type: doc.type },
        },
      });

      return next;
    });

    return updated;
  }

  /**
   * Returns a same-origin uploads path for authorized admins.
   * Does not expose storage provider secrets; only relative media path.
   */
  async getPilotDocumentViewUrl(pilotId: string, documentId: string) {
    const doc = await prisma.pilotDocument.findFirst({
      where: { id: documentId, pilotId },
      select: { id: true, storageKey: true, fileName: true, mimeType: true, status: true },
    });
    if (!doc) throw AppError.notFound('Pilot document not found');
    if (!doc.storageKey) throw AppError.notFound('Document file is not available');

    const key = doc.storageKey.replace(/^\/+/, '');
    const viewPath = /^https?:\/\//i.test(doc.storageKey)
      ? doc.storageKey
      : `/uploads/${key}`;

    return {
      documentId: doc.id,
      fileName: doc.fileName,
      mimeType: doc.mimeType,
      status: doc.status,
      viewPath,
    };
  }

  async listScheduledRides(query: {
    attention?: string;
    from?: string;
    to?: string;
    q?: string;
    page?: number;
    limit?: number;
  }) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 50, 100);
    const now = new Date();
    const where: Prisma.RideWhereInput = { rideType: 'SCHEDULED' };

    if (query.q?.trim()) {
      const q = query.q.trim();
      where.OR = [
        { rideNumber: { contains: q, mode: 'insensitive' } },
        { pickupAddress: { contains: q, mode: 'insensitive' } },
        { dropAddress: { contains: q, mode: 'insensitive' } },
        { customer: { firstName: { contains: q, mode: 'insensitive' } } },
        { customer: { lastName: { contains: q, mode: 'insensitive' } } },
        { customer: { user: { phone: { contains: q } } } },
      ];
      if (/^[0-9a-f-]{36}$/i.test(q)) where.OR.push({ id: q });
    }

    if (query.from || query.to) {
      where.scheduledPickupAt = {};
      if (query.from) where.scheduledPickupAt.gte = new Date(query.from);
      if (query.to) where.scheduledPickupAt.lte = new Date(query.to);
    }

    const attention = (query.attention ?? 'upcoming').toLowerCase();
    switch (attention) {
      case 'today': {
        const start = startOfUtcDay(now);
        const end = endOfUtcDay(start);
        where.scheduledPickupAt = { gte: start, lte: end };
        where.status = {
          in: ['SCHEDULED', 'REQUESTED', 'SEARCHING', 'OFFERED', 'ACCEPTED', 'ARRIVED', 'IN_PROGRESS'],
        };
        break;
      }
      case 'unassigned':
        where.pilotId = null;
        where.status = { in: ['SCHEDULED', 'REQUESTED', 'SEARCHING', 'OFFERED'] };
        where.scheduledPickupAt = { gte: now };
        break;
      case 'late':
        where.scheduledPickupAt = { lt: now };
        where.status = { in: ['SCHEDULED', 'REQUESTED', 'SEARCHING', 'OFFERED', 'ACCEPTED'] };
        break;
      case 'dispatching':
        where.status = { in: ['SEARCHING', 'OFFERED', 'REQUESTED'] };
        where.scheduledDispatchAt = { lte: now };
        break;
      case 'failed':
        where.status = { in: ['NO_PILOT_FOUND', 'EXPIRED', 'CANCELLED'] };
        where.rideType = 'SCHEDULED';
        break;
      case 'completed':
        where.status = { in: ['COMPLETED', 'PAYMENT_PENDING', 'PAID', 'SETTLED'] };
        break;
      case 'cancelled':
        where.status = 'CANCELLED';
        break;
      case 'upcoming':
      default:
        where.scheduledPickupAt = { gte: now };
        where.status = {
          in: ['SCHEDULED', 'REQUESTED', 'SEARCHING', 'OFFERED', 'ACCEPTED', 'ARRIVED'],
        };
        break;
    }

    const [items, total, attentionCounts] = await Promise.all([
      prisma.ride.findMany({
        where,
        include: rideListInclude,
        orderBy: [{ scheduledPickupAt: 'asc' }, { createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.ride.count({ where }),
      this.scheduledAttentionCounts(now),
    ]);

    return { items, total, page, limit, attentionCounts };
  }

  async financeOverview(query: { from?: string; to?: string } = {}) {
    const { from, to } = resolveRange(query.from, query.to);

    const [
      grossAgg,
      pendingPayments,
      cashRides,
      onlinePayments,
      refundAgg,
      commissionAgg,
      pendingPayouts,
      completedPayouts,
      unsettledCash,
    ] = await Promise.all([
      prisma.payment.aggregate({
        _sum: { amount: true },
        _count: { _all: true },
        where: {
          status: { in: ['CAPTURED', 'AUTHORIZED'] },
          createdAt: { gte: from, lte: to },
        },
      }),
      prisma.payment.count({ where: { status: { in: ['PENDING', 'CREATED'] } } }),
      prisma.payment.count({
        where: {
          method: 'CASH',
          status: { in: ['CAPTURED', 'AUTHORIZED'] },
          createdAt: { gte: from, lte: to },
        },
      }),
      prisma.payment.count({
        where: {
          method: { not: 'CASH' },
          status: { in: ['CAPTURED', 'AUTHORIZED'] },
          createdAt: { gte: from, lte: to },
        },
      }),
      prisma.refund.aggregate({
        _sum: { amount: true },
        _count: { _all: true },
        where: {
          status: { in: ['PROCESSED', 'PENDING'] },
          createdAt: { gte: from, lte: to },
        },
      }),
      prisma.commission.aggregate({
        _sum: { commissionAmount: true, pilotPayable: true, fareAmount: true },
        where: { createdAt: { gte: from, lte: to } },
      }),
      prisma.pilotPayout.aggregate({
        _sum: { amount: true },
        _count: { _all: true },
        where: { status: { in: ['PENDING', 'PROCESSING'] } },
      }),
      prisma.pilotPayout.aggregate({
        _sum: { amount: true },
        _count: { _all: true },
        where: { status: 'PAID', processedAt: { gte: from, lte: to } },
      }),
      prisma.cashCollection.aggregate({
        _sum: { amountCollected: true, commissionDue: true },
        _count: { _all: true },
        where: { settled: false },
      }),
    ]);

    return {
      range: { from: from.toISOString(), to: to.toISOString() },
      grossRideValue: Number(grossAgg._sum.amount ?? 0),
      collectedPayments: Number(grossAgg._count._all),
      pendingPayments,
      cashRides,
      onlineRides: onlinePayments,
      refundsAmount: Number(refundAgg._sum.amount ?? 0),
      refundsCount: Number(refundAgg._count._all),
      flytCommission: Number(commissionAgg._sum.commissionAmount ?? 0),
      pilotEarnings: Number(commissionAgg._sum.pilotPayable ?? 0),
      fareVolume: Number(commissionAgg._sum.fareAmount ?? 0),
      pendingPayoutsAmount: Number(pendingPayouts._sum.amount ?? 0),
      pendingPayoutsCount: Number(pendingPayouts._count._all),
      completedPayoutsAmount: Number(completedPayouts._sum.amount ?? 0),
      completedPayoutsCount: Number(completedPayouts._count._all),
      unsettledCashAmount: Number(unsettledCash._sum.amountCollected ?? 0),
      unsettledCashCommissionDue: Number(unsettledCash._sum.commissionDue ?? 0),
      unsettledCashCount: Number(unsettledCash._count._all),
    };
  }

  async getPaymentDetail(paymentId: string) {
    const payment = await prisma.payment.findUnique({
      where: { id: paymentId },
      include: {
        refunds: { orderBy: { createdAt: 'desc' } },
        customer: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            user: { select: { phone: true } },
          },
        },
        ride: {
          include: {
            commission: true,
            cashCollection: true,
            pilot: { select: { id: true, firstName: true, lastName: true } },
            serviceCategory: { select: { code: true, name: true } },
          },
        },
      },
    });
    if (!payment) throw AppError.notFound('Payment not found');

    return {
      ...payment,
      amount: Number(payment.amount),
      refunds: payment.refunds.map((r) => ({
        ...r,
        amount: Number(r.amount),
      })),
      // Never expose provider secrets / signatures beyond needed IDs
      providerSignature: undefined,
    };
  }

  async listCommissions(query: { page?: number; limit?: number; from?: string; to?: string }) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 50, 100);
    const where: Prisma.CommissionWhereInput = {};
    if (query.from || query.to) {
      where.createdAt = {};
      if (query.from) where.createdAt.gte = new Date(query.from);
      if (query.to) where.createdAt.lte = new Date(query.to);
    }

    const [items, total] = await Promise.all([
      prisma.commission.findMany({
        where,
        include: {
          ride: {
            select: {
              id: true,
              rideNumber: true,
              status: true,
              mode: true,
              pilot: { select: { id: true, firstName: true, lastName: true } },
              customer: { select: { id: true, firstName: true, lastName: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.commission.count({ where }),
    ]);

    return {
      items: items.map((c) => ({
        ...c,
        fareAmount: Number(c.fareAmount),
        commissionPercent: Number(c.commissionPercent),
        commissionAmount: Number(c.commissionAmount),
        pilotPayable: Number(c.pilotPayable),
      })),
      total,
      page,
      limit,
    };
  }

  async listPayouts(query: { page?: number; limit?: number; status?: string }) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 50, 100);
    const where: Prisma.PilotPayoutWhereInput = {};
    if (query.status) where.status = query.status.toUpperCase() as never;

    const [items, total] = await Promise.all([
      prisma.pilotPayout.findMany({
        where,
        include: {
          pilot: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              user: { select: { phone: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.pilotPayout.count({ where }),
    ]);

    return {
      items: items.map((p) => ({ ...p, amount: Number(p.amount) })),
      total,
      page,
      limit,
    };
  }

  async markPayoutPaid(payoutId: string, adminUserId: string, reference?: string) {
    const existing = await prisma.pilotPayout.findUnique({ where: { id: payoutId } });
    if (!existing) throw AppError.notFound('Payout not found');
    if (existing.status === 'PAID') {
      throw AppError.conflict('Payout is already marked PAID');
    }
    if (existing.status === 'CANCELLED' || existing.status === 'FAILED') {
      throw AppError.validation(`Cannot mark ${existing.status} payout as PAID`);
    }

    const previous = { status: existing.status, reference: existing.reference };

    return prisma.$transaction(async (tx) => {
      const updated = await tx.pilotPayout.update({
        where: { id: payoutId },
        data: {
          status: 'PAID',
          processedAt: new Date(),
          reference: reference?.trim() || existing.reference || `ADMIN-${payoutId.slice(0, 8)}`,
        },
        include: {
          pilot: { select: { id: true, firstName: true, lastName: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: adminUserId,
          action: 'PILOT_PAYOUT_MARKED_PAID',
          entityType: 'PilotPayout',
          entityId: payoutId,
          metadata: { previous, reference: updated.reference },
        },
      });

      return { ...updated, amount: Number(updated.amount) };
    });
  }

  async listCashCollections(query: {
    page?: number;
    limit?: number;
    settled?: string;
  }) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 50, 100);
    const where: Prisma.CashCollectionWhereInput = {};
    if (query.settled === 'true') where.settled = true;
    if (query.settled === 'false') where.settled = false;

    const [items, total] = await Promise.all([
      prisma.cashCollection.findMany({
        where,
        include: {
          ride: { select: { id: true, rideNumber: true, status: true } },
          pilot: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              user: { select: { phone: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.cashCollection.count({ where }),
    ]);

    return {
      items: items.map((c) => ({
        ...c,
        amountCollected: Number(c.amountCollected),
        commissionDue: Number(c.commissionDue),
      })),
      total,
      page,
      limit,
    };
  }

  async settleCashCollection(collectionId: string, adminUserId: string) {
    const existing = await prisma.cashCollection.findUnique({ where: { id: collectionId } });
    if (!existing) throw AppError.notFound('Cash collection not found');
    if (existing.settled) throw AppError.conflict('Cash collection already settled');

    return prisma.$transaction(async (tx) => {
      const updated = await tx.cashCollection.update({
        where: { id: collectionId },
        data: { settled: true, settledAt: new Date() },
        include: {
          ride: { select: { rideNumber: true } },
          pilot: { select: { id: true, firstName: true, lastName: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: adminUserId,
          action: 'CASH_COLLECTION_SETTLED',
          entityType: 'CashCollection',
          entityId: collectionId,
          metadata: {
            rideId: existing.rideId,
            pilotId: existing.pilotId,
            amountCollected: Number(existing.amountCollected),
            commissionDue: Number(existing.commissionDue),
          },
        },
      });

      return {
        ...updated,
        amountCollected: Number(updated.amountCollected),
        commissionDue: Number(updated.commissionDue),
      };
    });
  }

  async listPricingConfigurations() {
    const items = await prisma.pricingConfiguration.findMany({
      include: {
        serviceCategory: { select: { id: true, code: true, name: true } },
        vehicleCategory: { select: { id: true, code: true, name: true } },
        zone: { select: { id: true, code: true, name: true } },
      },
      orderBy: [{ isActive: 'desc' }, { updatedAt: 'desc' }],
    });

    return items.map((c) => ({
      ...c,
      baseFare: Number(c.baseFare),
      perKmRate: Number(c.perKmRate),
      perMinuteRate: Number(c.perMinuteRate),
      waitingPerMinute: Number(c.waitingPerMinute),
      minimumFare: Number(c.minimumFare),
      cancellationFee: Number(c.cancellationFee),
      commissionPercent: Number(c.commissionPercent),
    }));
  }

  async updatePricingConfiguration(
    configId: string,
    patch: {
      baseFare?: number;
      perKmRate?: number;
      perMinuteRate?: number;
      waitingPerMinute?: number;
      minimumFare?: number;
      cancellationFee?: number;
      commissionPercent?: number;
      isActive?: boolean;
    },
    adminUserId: string,
  ) {
    const existing = await prisma.pricingConfiguration.findUnique({ where: { id: configId } });
    if (!existing) throw AppError.notFound('Pricing configuration not found');

    if (patch.commissionPercent != null && (patch.commissionPercent < 0 || patch.commissionPercent > 100)) {
      throw AppError.validation('commissionPercent must be between 0 and 100');
    }

    const previous = {
      baseFare: Number(existing.baseFare),
      perKmRate: Number(existing.perKmRate),
      perMinuteRate: Number(existing.perMinuteRate),
      waitingPerMinute: Number(existing.waitingPerMinute),
      minimumFare: Number(existing.minimumFare),
      cancellationFee: Number(existing.cancellationFee),
      commissionPercent: Number(existing.commissionPercent),
      isActive: existing.isActive,
    };

    const data: Prisma.PricingConfigurationUpdateInput = {};
    if (patch.baseFare != null) data.baseFare = patch.baseFare;
    if (patch.perKmRate != null) data.perKmRate = patch.perKmRate;
    if (patch.perMinuteRate != null) data.perMinuteRate = patch.perMinuteRate;
    if (patch.waitingPerMinute != null) data.waitingPerMinute = patch.waitingPerMinute;
    if (patch.minimumFare != null) data.minimumFare = patch.minimumFare;
    if (patch.cancellationFee != null) data.cancellationFee = patch.cancellationFee;
    if (patch.commissionPercent != null) data.commissionPercent = patch.commissionPercent;
    if (patch.isActive != null) data.isActive = patch.isActive;

    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.pricingConfiguration.update({
        where: { id: configId },
        data,
        include: {
          serviceCategory: { select: { id: true, code: true, name: true } },
          vehicleCategory: { select: { id: true, code: true, name: true } },
          zone: { select: { id: true, code: true, name: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: adminUserId,
          action: 'PRICING_CONFIGURATION_UPDATED',
          entityType: 'PricingConfiguration',
          entityId: configId,
          metadata: { previous, next: patch },
        },
      });

      return next;
    });

    return {
      ...updated,
      baseFare: Number(updated.baseFare),
      perKmRate: Number(updated.perKmRate),
      perMinuteRate: Number(updated.perMinuteRate),
      waitingPerMinute: Number(updated.waitingPerMinute),
      minimumFare: Number(updated.minimumFare),
      cancellationFee: Number(updated.cancellationFee),
      commissionPercent: Number(updated.commissionPercent),
    };
  }

  async listVehicles(query: {
    page?: number;
    limit?: number;
    status?: string;
    q?: string;
    category?: string;
  }) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 50, 100);
    const where: Prisma.VehicleWhereInput = {};
    if (query.status) where.status = query.status.toUpperCase() as never;
    if (query.category?.trim()) {
      const code = query.category.trim().toUpperCase();
      where.category = {
        OR: [
          { code: { equals: code, mode: 'insensitive' } },
          { code: { contains: code, mode: 'insensitive' } },
          { name: { contains: query.category.trim(), mode: 'insensitive' } },
        ],
      };
    }
    if (query.q?.trim()) {
      const q = query.q.trim();
      where.OR = [
        { plateNumber: { contains: q, mode: 'insensitive' } },
        { make: { contains: q, mode: 'insensitive' } },
        { model: { contains: q, mode: 'insensitive' } },
        ...( /^[0-9a-f-]{36}$/i.test(q) ? [{ id: q }] : []),
        {
          pilot: {
            OR: [
              { firstName: { contains: q, mode: 'insensitive' } },
              { lastName: { contains: q, mode: 'insensitive' } },
              { user: { phone: { contains: q } } },
            ],
          },
        },
      ];
    }

    const [items, total, statusCounts] = await Promise.all([
      prisma.vehicle.findMany({
        where,
        include: {
          category: { select: { id: true, code: true, name: true } },
          pilot: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              city: true,
              status: true,
              user: { select: { phone: true } },
            },
          },
        },
        orderBy: { updatedAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.vehicle.count({ where }),
      prisma.vehicle.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
    ]);

    const counts = {
      total: await prisma.vehicle.count(),
      pending: 0,
      active: 0,
      inactive: 0,
      rejected: 0,
    };
    for (const row of statusCounts) {
      const key = row.status.toLowerCase() as keyof typeof counts;
      if (key in counts) counts[key] = row._count._all;
    }

    return { items, total, page, limit, counts };
  }

  async getVehicleDetail(vehicleId: string) {
    const vehicle = await prisma.vehicle.findUnique({
      where: { id: vehicleId },
      include: {
        category: { select: { id: true, code: true, name: true, capacity: true } },
        pilot: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            city: true,
            status: true,
            ratingAvg: true,
            totalTrips: true,
            user: { select: { phone: true } },
            documents: {
              where: {
                type: {
                  in: ['VEHICLE_RC', 'VEHICLE_INSURANCE', 'VEHICLE_PERMIT'],
                },
              },
              select: {
                id: true,
                type: true,
                status: true,
                reviewedAt: true,
                rejectionReason: true,
                createdAt: true,
              },
              orderBy: { createdAt: 'desc' },
            },
          },
        },
        rides: {
          take: 20,
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            rideNumber: true,
            status: true,
            mode: true,
            pickupAddress: true,
            dropAddress: true,
            estimatedFare: true,
            finalFare: true,
            createdAt: true,
            customer: { select: { id: true, firstName: true, lastName: true } },
          },
        },
      },
    });
    if (!vehicle) throw AppError.notFound('Vehicle not found');

    return {
      ...vehicle,
      rides: vehicle.rides.map((r) => ({
        ...r,
        estimatedFare: r.estimatedFare != null ? Number(r.estimatedFare) : null,
        finalFare: r.finalFare != null ? Number(r.finalFare) : null,
        pilot: vehicle.pilot
          ? {
              id: vehicle.pilot.id,
              firstName: vehicle.pilot.firstName,
              lastName: vehicle.pilot.lastName,
              ratingAvg:
                vehicle.pilot.ratingAvg != null ? Number(vehicle.pilot.ratingAvg) : null,
            }
          : null,
      })),
      pilot: vehicle.pilot
        ? {
            ...vehicle.pilot,
            ratingAvg: vehicle.pilot.ratingAvg != null ? Number(vehicle.pilot.ratingAvg) : null,
          }
        : null,
    };
  }

  async setVehicleStatus(
    vehicleId: string,
    status: 'PENDING' | 'ACTIVE' | 'INACTIVE' | 'REJECTED',
    adminUserId: string,
    reason?: string,
  ) {
    const existing = await prisma.vehicle.findUnique({ where: { id: vehicleId } });
    if (!existing) throw AppError.notFound('Vehicle not found');

    const previous = existing.status;

    return prisma.$transaction(async (tx) => {
      const updated = await tx.vehicle.update({
        where: { id: vehicleId },
        data: { status },
        include: {
          category: { select: { id: true, code: true, name: true } },
          pilot: { select: { id: true, firstName: true, lastName: true, city: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: adminUserId,
          action: 'VEHICLE_STATUS_UPDATED',
          entityType: 'Vehicle',
          entityId: vehicleId,
          metadata: { previous, status, reason: reason?.trim() || null },
        },
      });

      return updated;
    });
  }

  async listSupportTickets(query: {
    page?: number;
    limit?: number;
    status?: string;
    q?: string;
  }) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 50, 100);
    const where: Prisma.SupportTicketWhereInput = {};
    if (query.status) where.status = query.status.toUpperCase() as never;
    if (query.q?.trim()) {
      const q = query.q.trim();
      where.OR = [
        { subject: { contains: q, mode: 'insensitive' } },
        { body: { contains: q, mode: 'insensitive' } },
        ...( /^[0-9a-f-]{36}$/i.test(q) ? [{ id: q }, { customerId: q }] : []),
        {
          customer: {
            OR: [
              { firstName: { contains: q, mode: 'insensitive' } },
              { lastName: { contains: q, mode: 'insensitive' } },
              { user: { phone: { contains: q } } },
            ],
          },
        },
      ];
    }

    const [items, total, statusGroups] = await Promise.all([
      prisma.supportTicket.findMany({
        where,
        include: {
          customer: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              user: { select: { phone: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.supportTicket.count({ where }),
      prisma.supportTicket.groupBy({ by: ['status'], _count: { _all: true } }),
    ]);

    const assigneeIds = [...new Set(items.map((t) => t.assignedTo).filter(Boolean))] as string[];
    const assignees =
      assigneeIds.length === 0
        ? []
        : await prisma.admin.findMany({
            where: { userId: { in: assigneeIds } },
            select: { userId: true, firstName: true, lastName: true },
          });
    const assigneeMap = new Map(
      assignees.map((a) => [
        a.userId,
        [a.firstName, a.lastName].filter(Boolean).join(' ').trim() || 'Admin',
      ]),
    );

    const counts = { open: 0, inProgress: 0, resolved: 0, closed: 0, total: await prisma.supportTicket.count() };
    for (const row of statusGroups) {
      if (row.status === 'OPEN') counts.open = row._count._all;
      if (row.status === 'IN_PROGRESS') counts.inProgress = row._count._all;
      if (row.status === 'RESOLVED') counts.resolved = row._count._all;
      if (row.status === 'CLOSED') counts.closed = row._count._all;
    }

    return {
      items: items.map((t) => ({
        ...t,
        agentName: t.assignedTo ? assigneeMap.get(t.assignedTo) ?? null : null,
      })),
      total,
      page,
      limit,
      counts,
    };
  }

  async getSupportTicketDetail(ticketId: string) {
    const ticket = await prisma.supportTicket.findUnique({
      where: { id: ticketId },
      include: {
        customer: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            experience: true,
            user: { select: { phone: true, email: true } },
          },
        },
      },
    });
    if (!ticket) throw AppError.notFound('Support ticket not found');

    let agentName: string | null = null;
    if (ticket.assignedTo) {
      const admin = await prisma.admin.findUnique({
        where: { userId: ticket.assignedTo },
        select: { firstName: true, lastName: true },
      });
      agentName = admin
        ? [admin.firstName, admin.lastName].filter(Boolean).join(' ').trim() || 'Admin'
        : null;
    }

    return { ...ticket, agentName };
  }

  async updateSupportTicket(
    ticketId: string,
    patch: {
      status?: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED';
      assignedTo?: string | null;
      assignToSelf?: boolean;
    },
    adminUserId: string,
  ) {
    const existing = await prisma.supportTicket.findUnique({ where: { id: ticketId } });
    if (!existing) throw AppError.notFound('Support ticket not found');

    const data: Prisma.SupportTicketUpdateInput = {};
    if (patch.status) data.status = patch.status;
    if (patch.assignToSelf) {
      data.assignedTo = adminUserId;
      if (!patch.status && existing.status === 'OPEN') data.status = 'IN_PROGRESS';
    } else if (patch.assignedTo !== undefined) {
      data.assignedTo = patch.assignedTo;
    }

    const previous = { status: existing.status, assignedTo: existing.assignedTo };

    return prisma.$transaction(async (tx) => {
      const updated = await tx.supportTicket.update({
        where: { id: ticketId },
        data,
        include: {
          customer: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              user: { select: { phone: true } },
            },
          },
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: adminUserId,
          action: 'SUPPORT_TICKET_UPDATED',
          entityType: 'SupportTicket',
          entityId: ticketId,
          metadata: { previous, next: patch },
        },
      });

      let agentName: string | null = null;
      if (updated.assignedTo) {
        const admin = await tx.admin.findUnique({
          where: { userId: updated.assignedTo },
          select: { firstName: true, lastName: true },
        });
        agentName = admin
          ? [admin.firstName, admin.lastName].filter(Boolean).join(' ').trim() || 'Admin'
          : null;
      }

      return { ...updated, agentName };
    });
  }

  async listPromotions(query: { page?: number; limit?: number; active?: string } = {}) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 50, 100);
    const where: Prisma.PromotionWhereInput = {};
    if (query.active === 'true') where.isActive = true;
    if (query.active === 'false') where.isActive = false;

    const [items, total] = await Promise.all([
      prisma.promotion.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.promotion.count({ where }),
    ]);

    return {
      items: items.map((p) => ({
        ...p,
        discountValue: Number(p.discountValue),
      })),
      total,
      page,
      limit,
    };
  }

  async createPromotion(
    input: {
      code: string;
      description?: string;
      discountType: string;
      discountValue: number;
      maxUses?: number | null;
      startsAt: string;
      endsAt: string;
      isActive?: boolean;
    },
    adminUserId: string,
  ) {
    const code = input.code.trim().toUpperCase();
    if (!code) throw AppError.validation('Promo code is required');
    if (input.discountValue < 0) throw AppError.validation('discountValue must be >= 0');
    if (input.discountType === 'percent' && input.discountValue > 100) {
      throw AppError.validation('Percent discount cannot exceed 100');
    }
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (!(startsAt < endsAt)) throw AppError.validation('startsAt must be before endsAt');

    const existing = await prisma.promotion.findUnique({ where: { code } });
    if (existing) throw AppError.conflict('Promo code already exists');

    return prisma.$transaction(async (tx) => {
      const created = await tx.promotion.create({
        data: {
          code,
          description: input.description?.trim() || null,
          discountType: input.discountType.trim().toLowerCase(),
          discountValue: input.discountValue,
          maxUses: input.maxUses ?? null,
          startsAt,
          endsAt,
          isActive: input.isActive ?? true,
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: adminUserId,
          action: 'PROMOTION_CREATED',
          entityType: 'Promotion',
          entityId: created.id,
          metadata: { code: created.code },
        },
      });

      return { ...created, discountValue: Number(created.discountValue) };
    });
  }

  async updatePromotion(
    promotionId: string,
    patch: {
      description?: string | null;
      discountType?: string;
      discountValue?: number;
      maxUses?: number | null;
      startsAt?: string;
      endsAt?: string;
      isActive?: boolean;
    },
    adminUserId: string,
  ) {
    const existing = await prisma.promotion.findUnique({ where: { id: promotionId } });
    if (!existing) throw AppError.notFound('Promotion not found');

    if (patch.discountValue != null && patch.discountValue < 0) {
      throw AppError.validation('discountValue must be >= 0');
    }
    const nextType = patch.discountType ?? existing.discountType;
    const nextValue = patch.discountValue ?? Number(existing.discountValue);
    if (nextType === 'percent' && nextValue > 100) {
      throw AppError.validation('Percent discount cannot exceed 100');
    }

    const startsAt = patch.startsAt ? new Date(patch.startsAt) : existing.startsAt;
    const endsAt = patch.endsAt ? new Date(patch.endsAt) : existing.endsAt;
    if (!(startsAt < endsAt)) throw AppError.validation('startsAt must be before endsAt');

    const previous = {
      description: existing.description,
      discountType: existing.discountType,
      discountValue: Number(existing.discountValue),
      maxUses: existing.maxUses,
      startsAt: existing.startsAt,
      endsAt: existing.endsAt,
      isActive: existing.isActive,
    };

    return prisma.$transaction(async (tx) => {
      const updated = await tx.promotion.update({
        where: { id: promotionId },
        data: {
          description: patch.description === undefined ? undefined : patch.description,
          discountType: patch.discountType?.trim().toLowerCase(),
          discountValue: patch.discountValue,
          maxUses: patch.maxUses === undefined ? undefined : patch.maxUses,
          startsAt: patch.startsAt ? startsAt : undefined,
          endsAt: patch.endsAt ? endsAt : undefined,
          isActive: patch.isActive,
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: adminUserId,
          action: 'PROMOTION_UPDATED',
          entityType: 'Promotion',
          entityId: promotionId,
          metadata: { previous, next: patch },
        },
      });

      return { ...updated, discountValue: Number(updated.discountValue) };
    });
  }

  private async scheduledAttentionCounts(now: Date) {
    const start = startOfUtcDay(now);
    const end = endOfUtcDay(start);
    const [upcoming, today, unassigned, late, dispatching, failed] = await Promise.all([
      prisma.ride.count({
        where: {
          rideType: 'SCHEDULED',
          scheduledPickupAt: { gte: now },
          status: { in: ['SCHEDULED', 'REQUESTED', 'SEARCHING', 'OFFERED', 'ACCEPTED', 'ARRIVED'] },
        },
      }),
      prisma.ride.count({
        where: {
          rideType: 'SCHEDULED',
          scheduledPickupAt: { gte: start, lte: end },
          status: {
            in: ['SCHEDULED', 'REQUESTED', 'SEARCHING', 'OFFERED', 'ACCEPTED', 'ARRIVED', 'IN_PROGRESS'],
          },
        },
      }),
      prisma.ride.count({
        where: {
          rideType: 'SCHEDULED',
          pilotId: null,
          scheduledPickupAt: { gte: now },
          status: { in: ['SCHEDULED', 'REQUESTED', 'SEARCHING', 'OFFERED'] },
        },
      }),
      prisma.ride.count({
        where: {
          rideType: 'SCHEDULED',
          scheduledPickupAt: { lt: now },
          status: { in: ['SCHEDULED', 'REQUESTED', 'SEARCHING', 'OFFERED', 'ACCEPTED'] },
        },
      }),
      prisma.ride.count({
        where: {
          rideType: 'SCHEDULED',
          status: { in: ['SEARCHING', 'OFFERED', 'REQUESTED'] },
          scheduledDispatchAt: { lte: now },
        },
      }),
      prisma.ride.count({
        where: {
          rideType: 'SCHEDULED',
          status: { in: ['NO_PILOT_FOUND', 'EXPIRED'] },
        },
      }),
    ]);

    return { upcoming, today, unassigned, late, dispatching, failed };
  }
}

function startOfUtcDay(d = new Date()): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function endOfUtcDay(dayStart: Date): Date {
  return new Date(dayStart.getTime() + 24 * 60 * 60 * 1000 - 1);
}

function resolveRange(from?: string, to?: string): { from: Date; to: Date } {
  if (from && to) {
    const f = new Date(from);
    const t = new Date(to);
    if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime())) {
      throw AppError.validation('Invalid from/to date range');
    }
    return { from: f, to: t };
  }
  const start = startOfUtcDay();
  return { from: start, to: endOfUtcDay(start) };
}

async function buildRegistrationSeries(from: Date, to: Date) {
  const rows = await prisma.$queryRaw<
    Array<{ day: Date; customers: bigint; pilots: bigint }>
  >`
    SELECT day,
           COALESCE(c.cnt, 0)::bigint AS customers,
           COALESCE(p.cnt, 0)::bigint AS pilots
    FROM (
      SELECT generate_series(
        date_trunc('day', ${from}::timestamptz),
        date_trunc('day', ${to}::timestamptz),
        interval '1 day'
      ) AS day
    ) days
    LEFT JOIN (
      SELECT date_trunc('day', created_at) AS d, COUNT(*) AS cnt
      FROM customers
      WHERE created_at >= ${from} AND created_at <= ${to}
      GROUP BY 1
    ) c ON c.d = days.day
    LEFT JOIN (
      SELECT date_trunc('day', created_at) AS d, COUNT(*) AS cnt
      FROM pilots
      WHERE created_at >= ${from} AND created_at <= ${to}
      GROUP BY 1
    ) p ON p.d = days.day
    ORDER BY day
  `;

  return rows.map((r) => ({
    day: new Date(r.day).toISOString(),
    customers: Number(r.customers),
    pilots: Number(r.pilots),
  }));
}

export const adminService = new AdminService();

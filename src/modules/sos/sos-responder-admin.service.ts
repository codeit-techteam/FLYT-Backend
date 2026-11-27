import {
  AvailabilityStatus,
  DocumentStatus,
  Prisma,
  RideStatus,
  SosAssignmentStatus,
  SosOfferStatus,
  SosResponderParticipationAction,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { getSocketGateway } from '../../config/socket';
import { AppError } from '../../common/errors/AppError';
import { getSosConfig } from './sos.config';
import {
  ACTIVE_SOS_ASSIGNMENT_STATUSES,
  CONFLICTING_RIDE_STATUSES,
  computeResponderEligibility,
  maskPhoneForAdmin,
  type SosResponderOpsStatus,
} from './sos-eligibility';
import { findRankedSosResponders } from './algorithms/sos-matching';

export type SosResponderListFilters = {
  status?: SosResponderOpsStatus | 'ALL';
  city?: string;
  accountStatus?: string;
  q?: string;
  sort?:
    | 'recently_active'
    | 'gps_freshness'
    | 'availability'
    | 'response_count'
    | 'response_rate';
  includeOptedOut?: boolean;
  limit?: number;
  offset?: number;
  /** When set, include approximate distance from this point. */
  relativeToLat?: number;
  relativeToLng?: number;
};

function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function personName(first?: string | null, last?: string | null): string {
  return [first, last].filter(Boolean).join(' ').trim() || '—';
}

async function loadOperationalContext(pilotIds: string[]) {
  if (!pilotIds.length) {
    return {
      assignments: new Map<string, { id: string; incidentId: string; status: SosAssignmentStatus; incidentNumber: string }>(),
      rides: new Set<string>(),
      cooldowns: new Set<string>(),
    };
  }

  const [assignments, rides, cooldowns] = await Promise.all([
    prisma.sosResponderAssignment.findMany({
      where: {
        pilotId: { in: pilotIds },
        status: { in: ACTIVE_SOS_ASSIGNMENT_STATUSES },
      },
      select: {
        id: true,
        pilotId: true,
        incidentId: true,
        status: true,
        incident: { select: { incidentNumber: true } },
      },
    }),
    prisma.ride.findMany({
      where: {
        pilotId: { in: pilotIds },
        status: { in: CONFLICTING_RIDE_STATUSES },
      },
      select: { pilotId: true, id: true, status: true },
    }),
    prisma.sosResponderCooldown.findMany({
      where: {
        pilotId: { in: pilotIds },
        status: 'ACTIVE',
        endsAt: { gt: new Date() },
      },
      select: { pilotId: true },
    }),
  ]);

  const assignmentMap = new Map<
    string,
    { id: string; incidentId: string; status: SosAssignmentStatus; incidentNumber: string }
  >();
  for (const a of assignments) {
    assignmentMap.set(a.pilotId, {
      id: a.id,
      incidentId: a.incidentId,
      status: a.status,
      incidentNumber: a.incident.incidentNumber,
    });
  }

  return {
    assignments: assignmentMap,
    rides: new Set(rides.map((r) => r.pilotId!).filter(Boolean)),
    rideRows: rides,
    cooldowns: new Set(cooldowns.map((c) => c.pilotId)),
  };
}

function mapResponderRow(
  profile: {
    id: string;
    pilotId: string;
    optedIn: boolean;
    optedInAt: Date | null;
    optedOutAt: Date | null;
    pausedByPilot: boolean;
    pausedAt: Date | null;
    pauseReason: string | null;
    adminDisabled: boolean;
    adminDisabledAt: Date | null;
    adminDisableReason: string | null;
    totalResponses: number;
    verifiedCompletions: number;
    reliabilityScore: Prisma.Decimal | number;
    createdAt: Date;
    updatedAt: Date;
    pilot: {
      id: string;
      firstName: string | null;
      lastName: string | null;
      status: string;
      avatarUrl: string | null;
      city: string | null;
      user: { phone: string };
      availability: { status: AvailabilityStatus; updatedAt: Date; lastOnlineAt: Date | null } | null;
      location: {
        latitude: Prisma.Decimal | number;
        longitude: Prisma.Decimal | number;
        accuracyM: Prisma.Decimal | number | null;
        recordedAt?: Date;
        updatedAt: Date;
      } | null;
      verification: { status: DocumentStatus } | null;
      vehicles: Array<{
        make: string | null;
        model: string | null;
        plateNumber: string | null;
        color: string | null;
        status: string;
      }>;
    };
  },
  ctx: Awaited<ReturnType<typeof loadOperationalContext>>,
  staleLocationSeconds: number,
  relativeTo?: { lat: number; lng: number },
) {
  const assignment = ctx.assignments.get(profile.pilotId);
  const locationAt =
    profile.pilot.location?.recordedAt ?? profile.pilot.location?.updatedAt ?? null;
  const accuracyRaw = profile.pilot.location?.accuracyM;
  const accuracyM =
    accuracyRaw == null ? null : Number(accuracyRaw);
  const eligibility = computeResponderEligibility({
    optedIn: profile.optedIn,
    pausedByPilot: profile.pausedByPilot,
    adminDisabled: profile.adminDisabled,
    pilotStatus: profile.pilot.status,
    availabilityStatus: profile.pilot.availability?.status,
    locationUpdatedAt: locationAt,
    locationAccuracyM: accuracyM,
    verificationStatus: profile.pilot.verification?.status ?? null,
    hasActiveSosAssignment: Boolean(assignment),
    hasConflictingRide: ctx.rides.has(profile.pilotId),
    hasActiveCooldown: ctx.cooldowns.has(profile.pilotId),
    staleLocationSeconds,
  });

  const lat = profile.pilot.location ? Number(profile.pilot.location.latitude) : null;
  const lng = profile.pilot.location ? Number(profile.pilot.location.longitude) : null;
  const distanceMeters =
    relativeTo && lat != null && lng != null
      ? Math.round(haversineMeters(relativeTo.lat, relativeTo.lng, lat, lng))
      : null;

  const activeRide = ctx.rideRows?.find((r) => r.pilotId === profile.pilotId);

  return {
    id: profile.id,
    pilotId: profile.pilotId,
    optedIn: profile.optedIn,
    optedInAt: profile.optedInAt?.toISOString() ?? null,
    optedOutAt: profile.optedOutAt?.toISOString() ?? null,
    pausedByPilot: profile.pausedByPilot,
    pausedAt: profile.pausedAt?.toISOString() ?? null,
    pauseReason: profile.pauseReason,
    adminDisabled: profile.adminDisabled,
    adminDisabledAt: profile.adminDisabledAt?.toISOString() ?? null,
    adminDisableReason: profile.adminDisableReason,
    totalResponses: profile.totalResponses,
    verifiedCompletions: profile.verifiedCompletions,
    reliabilityScore: Number(profile.reliabilityScore),
    createdAt: profile.createdAt.toISOString(),
    updatedAt: profile.updatedAt.toISOString(),
    opsStatus: eligibility.status,
    assignable: eligibility.assignable,
    unavailableReason: eligibility.reason,
    locationFresh: eligibility.locationFresh,
    online: eligibility.online,
    distanceMeters,
    activeRide: activeRide
      ? { id: activeRide.id, status: activeRide.status }
      : null,
    sosResponse: assignment
      ? {
          assignmentId: assignment.id,
          incidentId: assignment.incidentId,
          incidentNumber: assignment.incidentNumber,
          status: assignment.status,
        }
      : null,
    pilot: {
      id: profile.pilot.id,
      firstName: profile.pilot.firstName,
      lastName: profile.pilot.lastName,
      name: personName(profile.pilot.firstName, profile.pilot.lastName),
      status: profile.pilot.status,
      avatarUrl: profile.pilot.avatarUrl,
      city: profile.pilot.city,
      phoneMasked: maskPhoneForAdmin(profile.pilot.user.phone),
      availability: profile.pilot.availability?.status ?? AvailabilityStatus.OFFLINE,
      availabilityUpdatedAt: profile.pilot.availability?.updatedAt?.toISOString() ?? null,
      lastOnlineAt: profile.pilot.availability?.lastOnlineAt?.toISOString() ?? null,
      verificationStatus: profile.pilot.verification?.status ?? null,
      vehicle: profile.pilot.vehicles[0]
        ? {
            make: profile.pilot.vehicles[0].make,
            model: profile.pilot.vehicles[0].model,
            plateNumber: profile.pilot.vehicles[0].plateNumber,
            color: profile.pilot.vehicles[0].color,
            status: profile.pilot.vehicles[0].status,
          }
        : null,
      location: profile.pilot.location
        ? {
            latitude: lat,
            longitude: lng,
            accuracyM,
            updatedAt: (locationAt ?? profile.pilot.location.updatedAt).toISOString(),
            label: profile.pilot.city,
          }
        : null,
    },
  };
}

const pilotInclude = {
  user: { select: { phone: true } },
  availability: true,
  location: true,
  verification: { select: { status: true } },
  vehicles: {
    where: { status: 'ACTIVE' as const },
    take: 1,
    orderBy: { updatedAt: 'desc' as const },
    select: {
      make: true,
      model: true,
      plateNumber: true,
      color: true,
      status: true,
    },
  },
} satisfies Prisma.PilotInclude;

export class SosResponderAdminService {
  async getMetrics() {
    const cfg = await getSosConfig();

    const profiles = await prisma.sosResponderProfile.findMany({
      where: { optedIn: true },
      select: {
        pilotId: true,
        adminDisabled: true,
        pausedByPilot: true,
        pilot: {
          select: {
            status: true,
            availability: { select: { status: true } },
            location: { select: { updatedAt: true, recordedAt: true, accuracyM: true } },
            verification: { select: { status: true } },
          },
        },
      },
    });

    const pilotIds = profiles.map((p) => p.pilotId);
    const ctx = await loadOperationalContext(pilotIds);

    const counts = {
      totalOptedIn: profiles.length,
      availableNow: 0,
      responding: 0,
      busy: 0,
      offline: 0,
      staleLocation: 0,
      ineligible: 0,
      paused: 0,
    };

    for (const p of profiles) {
      const accuracy =
        p.pilot.location?.accuracyM == null ? null : Number(p.pilot.location.accuracyM);
      const eligibility = computeResponderEligibility({
        optedIn: true,
        pausedByPilot: p.pausedByPilot,
        adminDisabled: p.adminDisabled,
        pilotStatus: p.pilot.status,
        availabilityStatus: p.pilot.availability?.status,
        locationUpdatedAt:
          p.pilot.location?.recordedAt ?? p.pilot.location?.updatedAt ?? null,
        locationAccuracyM: accuracy,
        verificationStatus: p.pilot.verification?.status ?? null,
        hasActiveSosAssignment: ctx.assignments.has(p.pilotId),
        hasConflictingRide: ctx.rides.has(p.pilotId),
        hasActiveCooldown: ctx.cooldowns.has(p.pilotId),
        staleLocationSeconds: cfg.staleLocationSeconds,
      });
      switch (eligibility.status) {
        case 'AVAILABLE':
          counts.availableNow += 1;
          break;
        case 'RESPONDING':
          counts.responding += 1;
          break;
        case 'BUSY':
          counts.busy += 1;
          break;
        case 'OFFLINE':
          counts.offline += 1;
          break;
        case 'LOCATION_STALE':
          counts.staleLocation += 1;
          break;
        case 'PAUSED':
          counts.paused += 1;
          break;
        case 'INELIGIBLE':
        case 'OPTED_OUT':
          counts.ineligible += 1;
          break;
        default:
          break;
      }
    }

    return {
      ...counts,
      staleLocationThresholdSeconds: cfg.staleLocationSeconds,
      generatedAt: new Date().toISOString(),
    };
  }

  async listResponders(filters: SosResponderListFilters = {}) {
    const cfg = await getSosConfig();
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 100);
    const offset = Math.max(filters.offset ?? 0, 0);
    const statusFilter = (filters.status ?? 'ALL') as SosResponderOpsStatus | 'ALL';

    const where: Prisma.SosResponderProfileWhereInput = {};
    if (!filters.includeOptedOut) {
      where.optedIn = true;
    }
    if (filters.city?.trim()) {
      where.pilot = {
        ...(where.pilot as Prisma.PilotWhereInput | undefined),
        city: { equals: filters.city.trim(), mode: 'insensitive' },
      };
    }
    if (filters.accountStatus?.trim()) {
      where.pilot = {
        ...(where.pilot as Prisma.PilotWhereInput | undefined),
        status: filters.accountStatus.trim().toUpperCase() as never,
      };
    }
    if (filters.q?.trim()) {
      const q = filters.q.trim();
      const digits = q.replace(/\D/g, '');
      const pilotOr: Prisma.PilotWhereInput[] = [
        { firstName: { contains: q, mode: 'insensitive' } },
        { lastName: { contains: q, mode: 'insensitive' } },
      ];
      if (q.length === 36) {
        pilotOr.push({ id: q });
        where.OR = [{ pilotId: q }, { pilot: { OR: pilotOr } }];
      } else {
        if (digits.length >= 4) {
          pilotOr.push({ user: { phone: { contains: digits } } });
        }
        where.pilot = {
          ...(where.pilot as Prisma.PilotWhereInput | undefined),
          OR: pilotOr,
        };
      }
    }

    const profiles = await prisma.sosResponderProfile.findMany({
      where,
      include: { pilot: { include: pilotInclude } },
      orderBy: { updatedAt: 'desc' },
      take: 500,
    });

    const ctx = await loadOperationalContext(profiles.map((p) => p.pilotId));
    const relativeTo =
      filters.relativeToLat != null && filters.relativeToLng != null
        ? { lat: filters.relativeToLat, lng: filters.relativeToLng }
        : undefined;

    let rows = profiles.map((p) =>
      mapResponderRow(p, ctx, cfg.staleLocationSeconds, relativeTo),
    );

    if (statusFilter !== 'ALL') {
      rows = rows.filter((r) => r.opsStatus === statusFilter);
    }

    switch (filters.sort) {
      case 'gps_freshness':
        rows.sort((a, b) => {
          const at = a.pilot.location?.updatedAt
            ? new Date(a.pilot.location.updatedAt).getTime()
            : 0;
          const bt = b.pilot.location?.updatedAt
            ? new Date(b.pilot.location.updatedAt).getTime()
            : 0;
          return bt - at;
        });
        break;
      case 'availability':
        rows.sort((a, b) => {
          const rank = (s: string) =>
            s === 'AVAILABLE' ? 0 : s === 'RESPONDING' ? 1 : s === 'BUSY' ? 2 : 3;
          return rank(a.opsStatus) - rank(b.opsStatus);
        });
        break;
      case 'response_count':
        rows.sort((a, b) => b.totalResponses - a.totalResponses);
        break;
      case 'response_rate':
        rows.sort((a, b) => {
          const ar = a.totalResponses ? a.verifiedCompletions / a.totalResponses : -1;
          const br = b.totalResponses ? b.verifiedCompletions / b.totalResponses : -1;
          return br - ar;
        });
        break;
      case 'recently_active':
      default:
        rows.sort((a, b) => {
          const at = a.pilot.availabilityUpdatedAt
            ? new Date(a.pilot.availabilityUpdatedAt).getTime()
            : new Date(a.updatedAt).getTime();
          const bt = b.pilot.availabilityUpdatedAt
            ? new Date(b.pilot.availabilityUpdatedAt).getTime()
            : new Date(b.updatedAt).getTime();
          return bt - at;
        });
        break;
    }

    const total = rows.length;
    const items = rows.slice(offset, offset + limit);
    return { total, limit, offset, items, staleLocationThresholdSeconds: cfg.staleLocationSeconds };
  }

  /** Backward-compatible flat list used by older Admin clients. */
  async listRespondersLegacy() {
    const result = await this.listResponders({ limit: 100, offset: 0 });
    return result.items;
  }

  async getResponder(pilotId: string) {
    const cfg = await getSosConfig();
    const profile = await prisma.sosResponderProfile.findUnique({
      where: { pilotId },
      include: { pilot: { include: pilotInclude } },
    });
    if (!profile) throw AppError.notFound('SOS responder profile not found');

    const ctx = await loadOperationalContext([pilotId]);
    const mapped = mapResponderRow(profile, ctx, cfg.staleLocationSeconds);

    const participationHistory = await prisma.sosResponderParticipationEvent.findMany({
      where: { pilotId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    return {
      ...mapped,
      participationHistory: participationHistory.map((e) => ({
        id: e.id,
        action: e.action,
        actorType: e.actorType,
        actorId: e.actorId,
        reason: e.reason,
        createdAt: e.createdAt.toISOString(),
      })),
      staleLocationThresholdSeconds: cfg.staleLocationSeconds,
    };
  }

  async getResponderHistory(pilotId: string) {
    const profile = await prisma.sosResponderProfile.findUnique({ where: { pilotId } });
    if (!profile) throw AppError.notFound('SOS responder profile not found');

    const [offers, assignments] = await Promise.all([
      prisma.sosResponderOffer.findMany({
        where: { pilotId },
        orderBy: { offeredAt: 'desc' },
        take: 100,
        select: {
          id: true,
          incidentId: true,
          offerStatus: true,
          distanceMeters: true,
          estimatedEtaSeconds: true,
          offeredAt: true,
          respondedAt: true,
          expiresAt: true,
          rejectionReason: true,
        },
      }),
      prisma.sosResponderAssignment.findMany({
        where: { pilotId },
        orderBy: { assignedAt: 'desc' },
        take: 50,
        include: {
          incident: {
            select: {
              id: true,
              incidentNumber: true,
              status: true,
              severity: true,
              createdAt: true,
              resolvedAt: true,
            },
          },
        },
      }),
    ]);

    const notified = offers.filter((o) =>
      ['ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED'].includes(o.offerStatus),
    );
    const accepted = offers.filter((o) => o.offerStatus === SosOfferStatus.ACCEPTED);
    const rejected = offers.filter((o) => o.offerStatus === SosOfferStatus.REJECTED);
    const timedOut = offers.filter((o) => o.offerStatus === SosOfferStatus.EXPIRED);
    const completed = assignments.filter(
      (a) => a.status === SosAssignmentStatus.COMPLETED || a.assistanceCompletedAt,
    );
    const cancelled = assignments.filter((a) => a.status === SosAssignmentStatus.CANCELLED);

    const acceptanceTimes = accepted
      .map((o) =>
        o.respondedAt && o.offeredAt
          ? (o.respondedAt.getTime() - o.offeredAt.getTime()) / 1000
          : null,
      )
      .filter((n): n is number => n != null && n >= 0);

    const arrivalTimes = assignments
      .map((a) =>
        a.arrivedAt && a.acceptedAt
          ? (a.arrivedAt.getTime() - a.acceptedAt.getTime()) / 1000
          : null,
      )
      .filter((n): n is number => n != null && n >= 0);

    const distances = offers
      .map((o) => Number(o.distanceMeters))
      .filter((n) => Number.isFinite(n));

    const avg = (nums: number[]) =>
      nums.length ? Math.round(nums.reduce((s, n) => s + n, 0) / nums.length) : null;

    const hasHistory = offers.length > 0 || assignments.length > 0;

    return {
      hasHistory,
      summary: hasHistory
        ? {
            totalAssignments: assignments.length,
            accepted: accepted.length,
            rejected: rejected.length,
            timedOut: timedOut.length,
            completed: completed.length,
            cancelled: cancelled.length,
            acceptanceRate:
              notified.length > 0 ? accepted.length / notified.length : null,
            completionRate: accepted.length > 0 ? completed.length / accepted.length : null,
            timeoutRate: notified.length > 0 ? timedOut.length / notified.length : null,
            cancellationRate:
              assignments.length > 0 ? cancelled.length / assignments.length : null,
            averageAcceptanceTimeSeconds: avg(acceptanceTimes),
            averageArrivalTimeSeconds: avg(arrivalTimes),
            averageDistanceMeters: avg(distances),
          }
        : null,
      offers: offers.map((o) => ({
        id: o.id,
        incidentId: o.incidentId,
        offerStatus: o.offerStatus,
        distanceMeters: Number(o.distanceMeters),
        estimatedEtaSeconds: o.estimatedEtaSeconds,
        offeredAt: o.offeredAt.toISOString(),
        respondedAt: o.respondedAt?.toISOString() ?? null,
        expiresAt: o.expiresAt.toISOString(),
        rejectionReason: o.rejectionReason,
      })),
      assignments: assignments.map((a) => ({
        id: a.id,
        incidentId: a.incidentId,
        status: a.status,
        assignedAt: a.assignedAt.toISOString(),
        acceptedAt: a.acceptedAt?.toISOString() ?? null,
        enRouteAt: a.enRouteAt?.toISOString() ?? null,
        arrivedAt: a.arrivedAt?.toISOString() ?? null,
        assistanceCompletedAt: a.assistanceCompletedAt?.toISOString() ?? null,
        incident: a.incident,
      })),
    };
  }

  async setParticipation(
    pilotId: string,
    adminUserId: string,
    input: { action: 'enable' | 'disable'; reason?: string },
  ) {
    const profile = await prisma.sosResponderProfile.findUnique({ where: { pilotId } });
    if (!profile) throw AppError.notFound('SOS responder profile not found');
    if (!profile.optedIn && input.action === 'enable') {
      throw AppError.badRequest(
        'Cannot enable participation for a pilot who has not opted into the programme',
      );
    }

    const reason = input.reason?.trim() || null;
    if (input.action === 'disable' && !reason) {
      throw AppError.badRequest('A reason is required to disable responder participation');
    }

    const updated =
      input.action === 'disable'
        ? await prisma.sosResponderProfile.update({
            where: { pilotId },
            data: {
              adminDisabled: true,
              adminDisabledAt: new Date(),
              adminDisableReason: reason,
              adminDisabledBy: adminUserId,
            },
          })
        : await prisma.sosResponderProfile.update({
            where: { pilotId },
            data: {
              adminDisabled: false,
              adminDisabledAt: null,
              adminDisableReason: null,
              adminDisabledBy: null,
            },
          });

    await prisma.sosResponderParticipationEvent.create({
      data: {
        pilotId,
        actorType: 'ADMIN',
        actorId: adminUserId,
        action:
          input.action === 'disable'
            ? SosResponderParticipationAction.ADMIN_DISABLE
            : SosResponderParticipationAction.ADMIN_ENABLE,
        reason,
        metadata: {
          previous: {
            adminDisabled: profile.adminDisabled,
            adminDisableReason: profile.adminDisableReason,
          },
        } as Prisma.InputJsonValue,
      },
    });

    getSocketGateway()?.emitToAdmin('admin:sos:responder', {
      event: input.action === 'disable' ? 'disabled' : 'enabled',
      pilotId,
      at: new Date().toISOString(),
    });
    getSocketGateway()?.emitToPilot(pilotId, 'sos:responder', {
      event: input.action === 'disable' ? 'admin_disabled' : 'admin_enabled',
      reason,
    });

    return this.getResponder(pilotId).catch(() => updated);
  }

  async listEligibleForIncident(incidentId: string, opts?: { radiusMeters?: number }) {
    const incident = await prisma.sOSIncident.findUnique({ where: { id: incidentId } });
    if (!incident) throw AppError.notFound('SOS incident not found');

    const lat = incident.lastLatitude ?? incident.triggerLatitude;
    const lng = incident.lastLongitude ?? incident.triggerLongitude;
    if (lat == null || lng == null) {
      return {
        incidentId,
        eligible: [],
        unavailableSummary: {
          optedIn: 0,
          online: 0,
          freshGps: 0,
          busy: 0,
          outsideRadius: 0,
          reason: 'Incident has no usable location for responder matching',
        },
      };
    }

    const cfg = await getSosConfig();
    const radius =
      opts?.radiusMeters ??
      incident.searchRadiusMeters ??
      cfg.searchRadiiMeters[incident.searchStage] ??
      cfg.searchRadiiMeters.at(-1) ??
      10000;

    const exclude: string[] = [];
    if (incident.pilotId && incident.triggeredByRole === 'PILOT') {
      exclude.push(incident.pilotId);
    }

    const ranked = await findRankedSosResponders({
      latitude: Number(lat),
      longitude: Number(lng),
      radiusMeters: radius,
      excludePilotIds: exclude,
      limit: 40,
    });

    // Enrich with admin roster fields for assign UI.
    const roster = await this.listResponders({
      status: 'AVAILABLE',
      limit: 100,
      relativeToLat: Number(lat),
      relativeToLng: Number(lng),
    });

    const byId = new Map(roster.items.map((r) => [r.pilotId, r]));
    const eligible = ranked
      .map((c) => {
        const row = byId.get(c.pilotId);
        if (!row?.assignable) return null;
        return {
          ...row,
          distanceMeters: Math.round(c.distanceMeters),
          estimatedEtaSeconds: c.estimatedEtaSeconds,
          score: c.score,
        };
      })
      .filter(Boolean);

    // Funnel diagnostics for "no responder available" UX.
    const allOptedIn = await prisma.sosResponderProfile.count({ where: { optedIn: true } });
    const online = await prisma.pilotAvailability.count({
      where: {
        status: { in: [AvailabilityStatus.ONLINE, AvailabilityStatus.BUSY] },
        pilot: { sosResponderProfile: { optedIn: true } },
      },
    });
    const freshGps = await prisma.pilotLocation.count({
      where: {
        updatedAt: { gte: new Date(Date.now() - cfg.staleLocationSeconds * 1000) },
        pilot: { sosResponderProfile: { optedIn: true } },
      },
    });

    return {
      incidentId,
      radiusMeters: radius,
      eligible,
      unavailableSummary: {
        optedIn: allOptedIn,
        online,
        freshGps,
        busy: roster.items.filter((r) => r.opsStatus === 'BUSY').length,
        outsideRadius: Math.max(0, allOptedIn - ranked.length),
        reason: eligible.length ? null : 'No eligible responders currently available',
      },
    };
  }

  /**
   * Assert a pilot is currently assignable. Throws AppError when not.
   * Used by admin assign/reassign paths.
   */
  async assertAssignable(pilotId: string, opts?: { excludeIncidentId?: string }) {
    const cfg = await getSosConfig();
    const profile = await prisma.sosResponderProfile.findUnique({
      where: { pilotId },
      include: {
        pilot: {
          include: {
            availability: true,
            location: true,
            verification: { select: { status: true } },
          },
        },
      },
    });
    if (!profile?.optedIn) {
      throw AppError.badRequest('Pilot must be opted into SOS responder programme');
    }

    const [assignment, ride, cooldown] = await Promise.all([
      prisma.sosResponderAssignment.findFirst({
        where: {
          pilotId,
          status: { in: ACTIVE_SOS_ASSIGNMENT_STATUSES },
          ...(opts?.excludeIncidentId
            ? { NOT: { incidentId: opts.excludeIncidentId } }
            : {}),
        },
      }),
      prisma.ride.findFirst({
        where: { pilotId, status: { in: CONFLICTING_RIDE_STATUSES } },
        select: { id: true },
      }),
      prisma.sosResponderCooldown.findFirst({
        where: { pilotId, status: 'ACTIVE', endsAt: { gt: new Date() } },
      }),
    ]);

    const locationAt =
      profile.pilot.location?.recordedAt ?? profile.pilot.location?.updatedAt ?? null;
    const accuracy =
      profile.pilot.location?.accuracyM == null
        ? null
        : Number(profile.pilot.location.accuracyM);

    const eligibility = computeResponderEligibility({
      optedIn: profile.optedIn,
      pausedByPilot: profile.pausedByPilot,
      adminDisabled: profile.adminDisabled,
      pilotStatus: profile.pilot.status,
      availabilityStatus: profile.pilot.availability?.status,
      locationUpdatedAt: locationAt,
      locationAccuracyM: accuracy,
      verificationStatus: profile.pilot.verification?.status ?? null,
      hasActiveSosAssignment: Boolean(assignment),
      hasConflictingRide: Boolean(ride),
      hasActiveCooldown: Boolean(cooldown),
      staleLocationSeconds: cfg.staleLocationSeconds,
    });

    if (!eligibility.assignable) {
      throw AppError.badRequest(
        eligibility.reason ?? `Responder is not assignable (${eligibility.status})`,
      );
    }

    return { profile, eligibility };
  }
}

export const sosResponderAdminService = new SosResponderAdminService();

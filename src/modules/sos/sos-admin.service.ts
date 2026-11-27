import {
  Prisma,
  SosAssignmentStatus,
  SosOperatorActionType,
  SosSeverity,
  SosStatus,
  SosVerificationStatus,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { getSocketGateway } from '../../config/socket';
import { AppError } from '../../common/errors/AppError';
import { recordSosEvent } from './sos.audit';
import { toSosIncidentDto } from './sos.mapper';
import { sosCompensationService } from './sos-compensation.service';
import { ACTIVE_SOS_STATUSES, TERMINAL_SOS_STATUSES } from './sos.types';
import { sosDispatchService } from './sos-dispatch.service';
import { sosResponderAdminService } from './sos-responder-admin.service';
import { ACTIVE_SOS_ASSIGNMENT_STATUSES } from './sos-eligibility';

const UNASSIGNED_STATUSES: SosStatus[] = [
  'NO_RESPONDER_AVAILABLE',
  'RESPONDER_SEARCHING',
  'RESPONDER_OFFERED',
  'ADMIN_ALERTED',
  'TRIGGERED',
  'CONTACTS_NOTIFIED',
  'INCIDENT_CREATED',
  'OPEN',
  'ACKNOWLEDGED',
];

const INTERVENTION_STATUSES: SosStatus[] = [
  'NO_RESPONDER_AVAILABLE',
  'NO_LOCATION',
  'FALSE_ALARM_REVIEW',
  'EMERGENCY_HANDOVER',
];

const AWAITING_RESPONSE_STATUSES: SosStatus[] = [
  'TRIGGERED',
  'INCIDENT_CREATED',
  'CONTACTS_NOTIFIED',
  'ADMIN_ALERTED',
  'ACKNOWLEDGED',
  'RESPONDER_SEARCHING',
  'RESPONDER_OFFERED',
];

function startOfLocalDay(timeZone = 'Asia/Kolkata'): Date {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const y = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  // Asia/Kolkata is UTC+5:30 with no DST.
  return new Date(`${y}-${m}-${d}T00:00:00+05:30`);
}

function formatDurationSeconds(seconds: number | null): string | null {
  if (seconds == null || !Number.isFinite(seconds)) return null;
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  if (mins < 60) return `${mins}m ${s % 60}s`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m`;
}

export type SosIncidentListQuery = {
  status?: SosStatus;
  statuses?: SosStatus[];
  severity?: SosSeverity;
  triggeredByRole?: string;
  unassigned?: boolean;
  needsIntervention?: boolean;
  activeOnly?: boolean;
  q?: string;
  rideId?: string;
  incidentId?: string;
  city?: string;
  cityId?: string;
  assignedResponderPilotId?: string;
  dateFrom?: string;
  dateTo?: string;
  sort?: 'createdAt_desc' | 'createdAt_asc' | 'severity_desc' | 'age_desc';
  limit?: number;
  offset?: number;
};

export class SosAdminService {
  async getDashboardKpis() {
    const dayStart = startOfLocalDay();
    const [
      active,
      critical,
      customerOriginated,
      pilotOriginated,
      unassigned,
      searching,
      accepted,
      enRoute,
      awaitingArrival,
      awaitingResponse,
      intervention,
      completed,
      resolvedToday,
      pendingCompensation,
      avgResponseRows,
      avgResolutionRows,
    ] = await Promise.all([
      prisma.sOSIncident.count({ where: { status: { in: ACTIVE_SOS_STATUSES } } }),
      prisma.sOSIncident.count({
        where: {
          severity: 'CRITICAL',
          status: { in: ACTIVE_SOS_STATUSES },
        },
      }),
      prisma.sOSIncident.count({
        where: { triggeredByRole: 'CUSTOMER', status: { in: ACTIVE_SOS_STATUSES } },
      }),
      prisma.sOSIncident.count({
        where: { triggeredByRole: 'PILOT', status: { in: ACTIVE_SOS_STATUSES } },
      }),
      prisma.sOSIncident.count({
        where: {
          status: { in: UNASSIGNED_STATUSES },
          responderAssignment: null,
        },
      }),
      prisma.sOSIncident.count({
        where: { status: { in: ['RESPONDER_SEARCHING', 'RESPONDER_OFFERED'] } },
      }),
      prisma.sOSIncident.count({
        where: { status: { in: ['RESPONDER_ACCEPTED', 'RESPONDER_EN_ROUTE', 'RESPONDER_ARRIVED', 'ASSISTANCE_ACTIVE'] } },
      }),
      prisma.sOSIncident.count({
        where: { status: 'RESPONDER_EN_ROUTE' },
      }),
      prisma.sOSIncident.count({
        where: { status: { in: ['RESPONDER_ACCEPTED', 'RESPONDER_EN_ROUTE'] } },
      }),
      prisma.sOSIncident.count({
        where: { status: { in: AWAITING_RESPONSE_STATUSES } },
      }),
      prisma.sOSIncident.count({
        where: { status: { in: INTERVENTION_STATUSES } },
      }),
      prisma.sOSIncident.count({
        where: { status: { in: ['RESOLVED', 'CLOSED'] } },
      }),
      prisma.sOSIncident.count({
        where: {
          status: { in: ['RESOLVED', 'CLOSED'] },
          resolvedAt: { gte: dayStart },
        },
      }),
      prisma.sosCompensation.count({
        where: { approvalStatus: 'PENDING_APPROVAL' },
      }),
      prisma.$queryRaw<Array<{ avg_seconds: number | null }>>`
        SELECT AVG(EXTRACT(EPOCH FROM (a.accepted_at - i.created_at))) AS avg_seconds
        FROM sos_responder_assignments a
        INNER JOIN sos_incidents i ON i.id = a.incident_id
        WHERE a.accepted_at IS NOT NULL
          AND a.status NOT IN ('CANCELLED', 'REASSIGNED')
      `,
      prisma.$queryRaw<Array<{ avg_seconds: number | null }>>`
        SELECT AVG(EXTRACT(EPOCH FROM (i.resolved_at - i.created_at))) AS avg_seconds
        FROM sos_incidents i
        WHERE i.resolved_at IS NOT NULL
          AND i.status IN ('RESOLVED', 'CLOSED')
      `,
    ]);

    const avgResponseSeconds = avgResponseRows[0]?.avg_seconds != null
      ? Number(avgResponseRows[0].avg_seconds)
      : null;
    const avgResolutionSeconds = avgResolutionRows[0]?.avg_seconds != null
      ? Number(avgResolutionRows[0].avg_seconds)
      : null;

    return {
      activeSosIncidents: active,
      criticalIncidents: critical,
      customerOriginated,
      pilotOriginated,
      unassignedEmergencies: unassigned,
      respondersSearching: searching,
      respondersAccepted: accepted,
      respondersEnRoute: enRoute,
      incidentsAwaitingArrival: awaitingArrival,
      awaitingResponse,
      requiringAdminIntervention: intervention,
      completedIncidents: completed,
      resolvedToday,
      pendingCompensationApprovals: pendingCompensation,
      averageResponseTimeSeconds: avgResponseSeconds,
      averageResolutionTimeSeconds: avgResolutionSeconds,
      averageResponseTimeLabel: formatDurationSeconds(avgResponseSeconds),
      averageResolutionTimeLabel: formatDurationSeconds(avgResolutionSeconds),
    };
  }

  private buildListWhere(query: SosIncidentListQuery): Prisma.SOSIncidentWhereInput {
    const and: Prisma.SOSIncidentWhereInput[] = [];

    if (query.incidentId) {
      and.push({
        OR: [
          { id: query.incidentId },
          { incidentNumber: { equals: query.incidentId, mode: 'insensitive' } },
        ],
      });
    }

    if (query.status) {
      and.push({ status: query.status });
    } else if (query.statuses?.length) {
      and.push({ status: { in: query.statuses } });
    } else if (query.activeOnly) {
      and.push({ status: { in: ACTIVE_SOS_STATUSES } });
    }

    if (query.severity) {
      and.push({ severity: query.severity });
    }

    if (query.triggeredByRole) {
      and.push({
        triggeredByRole: query.triggeredByRole as 'CUSTOMER' | 'PILOT' | 'ADMIN' | 'SYSTEM',
      });
    }

    if (query.unassigned) {
      and.push({
        responderAssignment: null,
        status: { in: ACTIVE_SOS_STATUSES },
      });
    }

    if (query.needsIntervention) {
      and.push({ status: { in: INTERVENTION_STATUSES } });
    }

    if (query.rideId) {
      and.push({ rideId: query.rideId });
    }

    if (query.assignedResponderPilotId) {
      and.push({
        responderAssignment: { pilotId: query.assignedResponderPilotId },
      });
    }

    if (query.dateFrom || query.dateTo) {
      and.push({
        createdAt: {
          ...(query.dateFrom ? { gte: new Date(query.dateFrom) } : {}),
          ...(query.dateTo ? { lte: new Date(query.dateTo) } : {}),
        },
      });
    }

    if (query.cityId) {
      and.push({ ride: { zone: { cityId: query.cityId } } });
    } else if (query.city) {
      and.push({
        ride: {
          zone: {
            OR: [
              { cityId: { equals: query.city, mode: 'insensitive' } },
              { city: { contains: query.city, mode: 'insensitive' } },
            ],
          },
        },
      });
    }

    if (query.q?.trim()) {
      const q = query.q.trim();
      and.push({
        OR: [
          { incidentNumber: { contains: q, mode: 'insensitive' } },
          { id: { equals: q } },
          { rideId: { equals: q } },
          {
            customer: {
              OR: [
                { firstName: { contains: q, mode: 'insensitive' } },
                { lastName: { contains: q, mode: 'insensitive' } },
                { user: { phone: { contains: q } } },
              ],
            },
          },
          {
            pilot: {
              OR: [
                { firstName: { contains: q, mode: 'insensitive' } },
                { lastName: { contains: q, mode: 'insensitive' } },
                { id: { equals: q } },
              ],
            },
          },
          {
            responderAssignment: {
              pilot: {
                OR: [
                  { firstName: { contains: q, mode: 'insensitive' } },
                  { lastName: { contains: q, mode: 'insensitive' } },
                  { id: { equals: q } },
                ],
              },
            },
          },
        ],
      });
    }

    return and.length ? { AND: and } : {};
  }

  async listIncidents(query: SosIncidentListQuery) {
    const limit = Math.min(Math.max(query.limit ?? 25, 1), 100);
    const offset = Math.max(query.offset ?? 0, 0);
    const where = this.buildListWhere(query);

    const orderBy: Prisma.SOSIncidentOrderByWithRelationInput[] =
      query.sort === 'createdAt_asc'
        ? [{ createdAt: 'asc' }]
        : query.sort === 'severity_desc'
          ? [{ severity: 'desc' }, { createdAt: 'desc' }]
          : query.sort === 'age_desc'
            ? [{ createdAt: 'asc' }]
            : [{ createdAt: 'desc' }];

    // Priority sort for ops: critical unassigned first when no explicit sort.
    const usePrioritySort = !query.sort;

    const [rows, total] = await Promise.all([
      prisma.sOSIncident.findMany({
        where,
        orderBy: usePrioritySort
          ? [{ severity: 'desc' }, { createdAt: 'asc' }]
          : orderBy,
        take: limit,
        skip: offset,
        include: {
          customer: {
            include: { user: { select: { phone: true } } },
          },
          pilot: {
            include: { user: { select: { phone: true } } },
          },
          ride: {
            select: {
              id: true,
              rideNumber: true,
              pickupAddress: true,
              dropAddress: true,
              zone: { select: { city: true, cityId: true } },
            },
          },
          responderAssignment: {
            include: {
              pilot: { select: { id: true, firstName: true, lastName: true } },
            },
          },
          _count: { select: { responderOffers: true, notifications: true } },
        },
      }),
      prisma.sOSIncident.count({ where }),
    ]);

    const now = Date.now();

    return {
      total,
      limit,
      offset,
      items: rows.map((r) => {
        const acceptedAt = r.responderAssignment?.acceptedAt ?? null;
        const responseSeconds = acceptedAt
          ? Math.max(0, Math.round((acceptedAt.getTime() - r.createdAt.getTime()) / 1000))
          : null;
        const ageSeconds = Math.max(0, Math.round((now - r.createdAt.getTime()) / 1000));
        const city = r.ride?.zone?.city ?? r.ride?.zone?.cityId ?? null;

        return {
          id: r.id,
          incidentNumber: r.incidentNumber,
          status: r.status,
          incidentType: r.incidentType,
          severity: r.severity,
          triggeredByRole: r.triggeredByRole,
          rideId: r.rideId,
          rideNumber: r.ride?.rideNumber ?? null,
          city,
          customer: r.customer
            ? {
                id: r.customer.id,
                name: [r.customer.firstName, r.customer.lastName].filter(Boolean).join(' ') || null,
                phone: r.customer.user.phone,
              }
            : null,
          pilot: r.pilot
            ? {
                id: r.pilot.id,
                name: [r.pilot.firstName, r.pilot.lastName].filter(Boolean).join(' ') || null,
                phone: r.pilot.user.phone,
              }
            : null,
          triggerTime: r.createdAt.toISOString(),
          lastLatitude: r.lastLatitude ? Number(r.lastLatitude) : null,
          lastLongitude: r.lastLongitude ? Number(r.lastLongitude) : null,
          lastLocationAt: r.lastLocationAt?.toISOString() ?? null,
          locationStale: r.locationStale,
          respondersContacted: r._count.responderOffers,
          assignedResponder: r.responderAssignment
            ? {
                pilotId: r.responderAssignment.pilotId,
                name: [r.responderAssignment.pilot.firstName, r.responderAssignment.pilot.lastName]
                  .filter(Boolean)
                  .join(' '),
                status: r.responderAssignment.status,
                acceptedAt: acceptedAt?.toISOString() ?? null,
              }
            : null,
          adminAcknowledged: Boolean(r.acknowledgedAt),
          acknowledgedAt: r.acknowledgedAt?.toISOString() ?? null,
          ageSeconds,
          ageLabel: formatDurationSeconds(ageSeconds),
          responseTimeSeconds: responseSeconds,
          responseTimeLabel: formatDurationSeconds(responseSeconds),
          needsIntervention: INTERVENTION_STATUSES.includes(r.status),
        };
      }),
    };
  }

  async getIncident(incidentId: string) {
    const incident = await prisma.sOSIncident.findUnique({
      where: { id: incidentId },
      include: {
        responderAssignment: {
          include: {
            pilot: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                location: true,
              },
            },
          },
        },
        events: { orderBy: { createdAt: 'asc' } },
        notifications: { orderBy: { createdAt: 'desc' }, take: 50 },
        operatorActions: { orderBy: { createdAt: 'desc' }, take: 50 },
        responderOffers: {
          orderBy: { offeredAt: 'desc' },
          include: { pilot: { select: { id: true, firstName: true, lastName: true } } },
        },
        compensation: true,
        locationHistory: { orderBy: { recordedAt: 'desc' }, take: 100 },
        customer: { include: { user: { select: { phone: true } } } },
        pilot: { include: { user: { select: { phone: true } } } },
        ride: {
          select: {
            id: true,
            rideNumber: true,
            pickupAddress: true,
            dropAddress: true,
            pickupLat: true,
            pickupLng: true,
            dropLat: true,
            dropLng: true,
            status: true,
            zone: { select: { city: true, cityId: true } },
          },
        },
      },
    });
    if (!incident) throw AppError.notFound('SOS incident not found');

    const dto = await toSosIncidentDto(incident, { includeEvents: true });
    const ageSeconds = Math.max(
      0,
      Math.round((Date.now() - incident.createdAt.getTime()) / 1000),
    );
    const acceptedAt = incident.responderAssignment?.acceptedAt ?? null;
    const responseSeconds = acceptedAt
      ? Math.max(0, Math.round((acceptedAt.getTime() - incident.createdAt.getTime()) / 1000))
      : null;
    const responderLoc = incident.responderAssignment?.pilot.location;

    return {
      ...dto,
      ageSeconds,
      ageLabel: formatDurationSeconds(ageSeconds),
      responseTimeSeconds: responseSeconds,
      responseTimeLabel: formatDurationSeconds(responseSeconds),
      needsIntervention: INTERVENTION_STATUSES.includes(incident.status),
      city: incident.ride?.zone?.city ?? incident.ride?.zone?.cityId ?? null,
      ride: incident.ride
        ? {
            id: incident.ride.id,
            rideNumber: incident.ride.rideNumber,
            pickupAddress: incident.ride.pickupAddress,
            dropAddress: incident.ride.dropAddress,
            pickupLat: Number(incident.ride.pickupLat),
            pickupLng: Number(incident.ride.pickupLng),
            dropLat: Number(incident.ride.dropLat),
            dropLng: Number(incident.ride.dropLng),
            status: incident.ride.status,
            city: incident.ride.zone?.city ?? incident.ride.zone?.cityId ?? null,
          }
        : null,
      customer: incident.customer
        ? {
            id: incident.customer.id,
            name: [incident.customer.firstName, incident.customer.lastName].filter(Boolean).join(' '),
            phone: incident.customer.user.phone,
          }
        : null,
      pilot: incident.pilot
        ? {
            id: incident.pilot.id,
            name: [incident.pilot.firstName, incident.pilot.lastName].filter(Boolean).join(' '),
            phone: incident.pilot.user.phone,
          }
        : null,
      responderLocation: responderLoc
        ? {
            latitude: Number(responderLoc.latitude),
            longitude: Number(responderLoc.longitude),
            updatedAt: responderLoc.updatedAt.toISOString(),
            freshnessSeconds: Math.max(
              0,
              Math.round((Date.now() - responderLoc.updatedAt.getTime()) / 1000),
            ),
          }
        : null,
      notifications: incident.notifications,
      operatorActions: incident.operatorActions,
      offers: incident.responderOffers,
      compensation: incident.compensation,
      locationHistory: incident.locationHistory.map((l) => ({
        latitude: Number(l.latitude),
        longitude: Number(l.longitude),
        accuracy: l.accuracy ? Number(l.accuracy) : null,
        recordedAt: l.recordedAt.toISOString(),
        source: l.source,
      })),
    };
  }

  async acknowledge(incidentId: string, adminUserId: string, notes?: string) {
    const incident = await prisma.sOSIncident.findUnique({ where: { id: incidentId } });
    if (!incident) throw AppError.notFound('SOS incident not found');

    const updated = await prisma.sOSIncident.update({
      where: { id: incidentId },
      data: {
        acknowledgedAt: new Date(),
        acknowledgedByAdminId: adminUserId,
        status:
          incident.status === SosStatus.TRIGGERED ||
          incident.status === SosStatus.ADMIN_ALERTED ||
          incident.status === SosStatus.CONTACTS_NOTIFIED ||
          incident.status === SosStatus.OPEN
            ? SosStatus.ACKNOWLEDGED
            : incident.status,
      },
    });

    await this.logAction(incidentId, adminUserId, SosOperatorActionType.ACKNOWLEDGE, notes);
    await recordSosEvent({
      incidentId,
      eventType: 'ADMIN_ACKNOWLEDGED',
      actorId: adminUserId,
      actorRole: 'ADMIN',
      metadata: { notes },
    });
    getSocketGateway()?.emitToAdmin('admin:sos:update', {
      incidentId,
      status: updated.status,
      acknowledged: true,
    });
    return updated;
  }

  async addNote(incidentId: string, adminUserId: string, notes: string) {
    await this.requireIncident(incidentId);
    await this.logAction(incidentId, adminUserId, SosOperatorActionType.ADD_NOTE, notes);
    await recordSosEvent({
      incidentId,
      eventType: 'ADMIN_NOTE',
      actorId: adminUserId,
      actorRole: 'ADMIN',
      metadata: { notes },
    });
    return { ok: true };
  }

  async escalate(
    incidentId: string,
    adminUserId: string,
    input: { notes?: string; externalReference?: string },
  ) {
    await this.requireIncident(incidentId);
    const updated = await prisma.sOSIncident.update({
      where: { id: incidentId },
      data: {
        status: SosStatus.EMERGENCY_HANDOVER,
        emergencyHandoverAt: new Date(),
        emergencyHandoverRef: input.externalReference,
        escalationNotes: input.notes,
      },
    });
    await this.logAction(
      incidentId,
      adminUserId,
      SosOperatorActionType.ESCALATE_EMERGENCY_SERVICES,
      input.notes,
      { externalReference: input.externalReference },
    );
    await recordSosEvent({
      incidentId,
      eventType: 'EMERGENCY_HANDOVER',
      actorId: adminUserId,
      actorRole: 'ADMIN',
      metadata: input,
    });
    getSocketGateway()?.emitToAdmin('admin:sos:update', {
      incidentId,
      status: SosStatus.EMERGENCY_HANDOVER,
    });
    return updated;
  }

  async resolve(
    incidentId: string,
    adminUserId: string,
    input: { reason?: string; close?: boolean },
  ) {
    await this.requireIncident(incidentId);
    const updated = await prisma.sOSIncident.update({
      where: { id: incidentId },
      data: {
        status: input.close ? SosStatus.CLOSED : SosStatus.RESOLVED,
        resolvedAt: new Date(),
        closedAt: input.close ? new Date() : undefined,
        resolutionReason: input.reason,
      },
    });
    await this.logAction(
      incidentId,
      adminUserId,
      input.close ? SosOperatorActionType.CLOSE : SosOperatorActionType.RESOLVE,
      input.reason,
    );
    await recordSosEvent({
      incidentId,
      eventType: input.close ? 'CLOSED' : 'RESOLVED',
      actorId: adminUserId,
      actorRole: 'ADMIN',
      metadata: input,
    });
    getSocketGateway()?.emitToRoom(`sos:incident:${incidentId}`, 'sos:incident', {
      incidentId,
      status: updated.status,
    });
    return updated;
  }

  async assignResponder(
    incidentId: string,
    adminUserId: string,
    pilotId: string,
    notes?: string,
  ) {
    const incident = await this.requireIncident(incidentId);
    await sosResponderAdminService.assertAssignable(pilotId);

    const assignment = await prisma.$transaction(async (tx) => {
      const existing = await tx.sosResponderAssignment.findUnique({ where: { incidentId } });
      if (existing && existing.status !== SosAssignmentStatus.CANCELLED) {
        throw AppError.conflict('Incident already has an assigned responder — use reassign');
      }
      if (existing?.status === SosAssignmentStatus.CANCELLED) {
        await tx.sosResponderAssignment.delete({ where: { id: existing.id } });
      }

      // Prevent the same Pilot being assigned to two active SOS incidents concurrently.
      const pilotBusy = await tx.sosResponderAssignment.findFirst({
        where: {
          pilotId,
          status: { in: ACTIVE_SOS_ASSIGNMENT_STATUSES },
        },
        select: { id: true, incidentId: true },
      });
      if (pilotBusy) {
        throw AppError.conflict('Pilot is already responding to another SOS incident');
      }

      const created = await tx.sosResponderAssignment.create({
        data: {
          incidentId,
          pilotId,
          status: SosAssignmentStatus.ASSIGNED,
          verificationStatus: SosVerificationStatus.UNVERIFIED,
          acceptedAt: new Date(),
        },
      });

      await tx.sOSIncident.update({
        where: { id: incidentId },
        data: { status: SosStatus.RESPONDER_ACCEPTED },
      });

      return created;
    });

    await this.logAction(
      incidentId,
      adminUserId,
      SosOperatorActionType.ASSIGN_RESPONDER,
      notes,
      { pilotId },
    );
    await recordSosEvent({
      incidentId,
      eventType: 'ADMIN_ASSIGNED_RESPONDER',
      actorId: adminUserId,
      actorRole: 'ADMIN',
      metadata: { pilotId, notes },
    });

    getSocketGateway()?.emitToPilot(pilotId, 'sos:responder:assigned', {
      assignmentId: assignment.id,
      incidentId,
      incidentNumber: incident.incidentNumber,
      latitude: incident.lastLatitude ? Number(incident.lastLatitude) : null,
      longitude: incident.lastLongitude ? Number(incident.lastLongitude) : null,
      assignedByAdmin: true,
      safetyNotice:
        'Your safety comes first. Stop at a safe location, contact FLYT Admin and emergency services when necessary. Do not confront or pursue anyone.',
    });
    getSocketGateway()?.emitToAdmin('admin:sos:responder', {
      event: 'assigned',
      incidentId,
      pilotId,
      assignmentId: assignment.id,
      at: new Date().toISOString(),
    });
    getSocketGateway()?.emitToRoom(`sos:incident:${incidentId}`, 'sos:incident', {
      incidentId,
      status: SosStatus.RESPONDER_ACCEPTED,
      assignedPilotId: pilotId,
    });

    return assignment;
  }

  async reassignResponder(
    incidentId: string,
    adminUserId: string,
    pilotId: string,
    notes?: string,
  ) {
    await sosResponderAdminService.assertAssignable(pilotId, { excludeIncidentId: incidentId });

    const existing = await prisma.sosResponderAssignment.findUnique({ where: { incidentId } });
    const previousPilotId = existing?.pilotId ?? null;

    await prisma.$transaction(async (tx) => {
      if (existing) {
        await tx.sosResponderAssignment.update({
          where: { id: existing.id },
          data: { status: SosAssignmentStatus.REASSIGNED },
        });
        await tx.sosResponderAssignment.delete({ where: { id: existing.id } });
      }

      const pilotBusy = await tx.sosResponderAssignment.findFirst({
        where: {
          pilotId,
          status: { in: ACTIVE_SOS_ASSIGNMENT_STATUSES },
        },
        select: { id: true },
      });
      if (pilotBusy) {
        throw AppError.conflict('Pilot is already responding to another SOS incident');
      }

      await tx.sosResponderAssignment.create({
        data: {
          incidentId,
          pilotId,
          status: SosAssignmentStatus.ASSIGNED,
          verificationStatus: SosVerificationStatus.UNVERIFIED,
          acceptedAt: new Date(),
        },
      });

      await tx.sOSIncident.update({
        where: { id: incidentId },
        data: { status: SosStatus.RESPONDER_ACCEPTED },
      });
    });

    await this.logAction(
      incidentId,
      adminUserId,
      SosOperatorActionType.REASSIGN_RESPONDER,
      notes,
      { previousPilotId, pilotId },
    );
    await recordSosEvent({
      incidentId,
      eventType: 'ADMIN_REASSIGNED_RESPONDER',
      actorId: adminUserId,
      actorRole: 'ADMIN',
      metadata: { previousPilotId, pilotId, notes },
    });

    const incident = await this.requireIncident(incidentId);
    getSocketGateway()?.emitToPilot(pilotId, 'sos:responder:assigned', {
      incidentId,
      incidentNumber: incident.incidentNumber,
      latitude: incident.lastLatitude ? Number(incident.lastLatitude) : null,
      longitude: incident.lastLongitude ? Number(incident.lastLongitude) : null,
      assignedByAdmin: true,
      reassigned: true,
      safetyNotice:
        'Your safety comes first. Stop at a safe location, contact FLYT Admin and emergency services when necessary. Do not confront or pursue anyone.',
    });
    if (previousPilotId && previousPilotId !== pilotId) {
      getSocketGateway()?.emitToPilot(previousPilotId, 'sos:responder', {
        event: 'assignment_cancelled',
        incidentId,
        reason: 'reassigned',
      });
    }
    getSocketGateway()?.emitToAdmin('admin:sos:responder', {
      event: 'reassigned',
      incidentId,
      pilotId,
      previousPilotId,
      at: new Date().toISOString(),
    });

    return prisma.sosResponderAssignment.findUnique({ where: { incidentId } });
  }

  async cancelResponderAssignment(
    incidentId: string,
    adminUserId: string,
    input?: { reason?: string },
  ) {
    const existing = await prisma.sosResponderAssignment.findUnique({ where: { incidentId } });
    if (!existing || existing.status === SosAssignmentStatus.CANCELLED) {
      throw AppError.badRequest('No active responder assignment to cancel');
    }

    const updated = await prisma.sosResponderAssignment.update({
      where: { id: existing.id },
      data: { status: SosAssignmentStatus.CANCELLED },
    });

    await prisma.sOSIncident.update({
      where: { id: incidentId },
      data: { status: SosStatus.ACKNOWLEDGED },
    });

    await this.logAction(
      incidentId,
      adminUserId,
      SosOperatorActionType.CANCEL_RESPONDER,
      input?.reason,
      { previousPilotId: existing.pilotId, previousStatus: existing.status },
    );
    await recordSosEvent({
      incidentId,
      eventType: 'ADMIN_CANCELLED_RESPONDER',
      actorId: adminUserId,
      actorRole: 'ADMIN',
      metadata: { pilotId: existing.pilotId, reason: input?.reason },
    });

    getSocketGateway()?.emitToPilot(existing.pilotId, 'sos:responder', {
      event: 'assignment_cancelled',
      incidentId,
      reason: input?.reason ?? 'cancelled_by_admin',
    });
    getSocketGateway()?.emitToAdmin('admin:sos:responder', {
      event: 'assignment_cancelled',
      incidentId,
      pilotId: existing.pilotId,
      at: new Date().toISOString(),
    });
    getSocketGateway()?.emitToRoom(`sos:incident:${incidentId}`, 'sos:incident', {
      incidentId,
      status: SosStatus.ACKNOWLEDGED,
      assignedPilotId: null,
    });

    return updated;
  }

  async verifyAssistanceAndEstimateCompensation(incidentId: string, adminUserId: string) {
    await this.logAction(incidentId, adminUserId, SosOperatorActionType.RECORD_ASSISTANCE);
    return sosCompensationService.createEstimateForVerifiedAssignment(incidentId, adminUserId);
  }

  async listResponders(filters?: Parameters<typeof sosResponderAdminService.listResponders>[0]) {
    if (filters && Object.keys(filters).length > 0) {
      return sosResponderAdminService.listResponders(filters);
    }
    // Legacy flat array for older Admin clients.
    return sosResponderAdminService.listRespondersLegacy();
  }

  async expandSearch(incidentId: string, adminUserId: string) {
    const incident = await this.requireIncident(incidentId);
    await this.logAction(incidentId, adminUserId, SosOperatorActionType.MANUAL_OFFER);
    await sosDispatchService.searchAndOffer(incidentId, incident.searchStage);
    return { ok: true };
  }

  async reopen(
    incidentId: string,
    adminUserId: string,
    input?: { reason?: string },
  ) {
    const incident = await this.requireIncident(incidentId);
    const reopenable: SosStatus[] = [
      SosStatus.RESOLVED,
      SosStatus.CLOSED,
      SosStatus.FALSE_ALARM,
      SosStatus.CANCELLED,
    ];
    if (!reopenable.includes(incident.status)) {
      throw AppError.badRequest(`Cannot reopen incident in status ${incident.status}`);
    }

    const updated = await prisma.sOSIncident.update({
      where: { id: incidentId },
      data: {
        status: SosStatus.ACKNOWLEDGED,
        resolvedAt: null,
        closedAt: null,
        resolutionReason: null,
        acknowledgedAt: new Date(),
        acknowledgedByAdminId: adminUserId,
      },
    });

    await this.logAction(incidentId, adminUserId, SosOperatorActionType.ACKNOWLEDGE, input?.reason, {
      action: 'REOPEN',
      previousStatus: incident.status,
    });
    await recordSosEvent({
      incidentId,
      eventType: 'ADMIN_REOPENED',
      actorId: adminUserId,
      actorRole: 'ADMIN',
      metadata: { reason: input?.reason, previousStatus: incident.status },
    });
    getSocketGateway()?.emitToAdmin('admin:sos:update', {
      incidentId,
      status: updated.status,
      reopened: true,
    });
    getSocketGateway()?.emitToRoom(`sos:incident:${incidentId}`, 'sos:incident', {
      incidentId,
      status: updated.status,
    });
    return updated;
  }

  async markFalseAlarm(
    incidentId: string,
    adminUserId: string,
    input?: { reason?: string },
  ) {
    const incident = await this.requireIncident(incidentId);
    if (TERMINAL_SOS_STATUSES.includes(incident.status) && incident.status !== SosStatus.FALSE_ALARM) {
      throw AppError.badRequest(`Cannot mark false alarm from status ${incident.status}`);
    }

    const updated = await prisma.sOSIncident.update({
      where: { id: incidentId },
      data: {
        status: SosStatus.FALSE_ALARM,
        resolvedAt: new Date(),
        closedAt: new Date(),
        resolutionReason: input?.reason ?? 'Marked false alarm by admin',
      },
    });

    await this.logAction(
      incidentId,
      adminUserId,
      SosOperatorActionType.MARK_FALSE_ALARM,
      input?.reason,
    );
    await recordSosEvent({
      incidentId,
      eventType: 'FALSE_ALARM_CONFIRMED',
      actorId: adminUserId,
      actorRole: 'ADMIN',
      metadata: { reason: input?.reason },
    });
    getSocketGateway()?.emitToAdmin('admin:sos:update', {
      incidentId,
      status: SosStatus.FALSE_ALARM,
    });
    getSocketGateway()?.emitToRoom(`sos:incident:${incidentId}`, 'sos:incident', {
      incidentId,
      status: SosStatus.FALSE_ALARM,
    });
    return updated;
  }

  async getAnalytics(query?: { dateFrom?: string; dateTo?: string }) {
    const dateFrom = query?.dateFrom ? new Date(query.dateFrom) : new Date(Date.now() - 30 * 86_400_000);
    const dateTo = query?.dateTo ? new Date(query.dateTo) : new Date();

    const where: Prisma.SOSIncidentWhereInput = {
      createdAt: { gte: dateFrom, lte: dateTo },
    };

    const [
      total,
      bySeverity,
      byRole,
      byStatus,
      escalated,
      intervention,
      offerStats,
      avgResponseRows,
      avgArrivalRows,
      avgResolutionRows,
      byCityRows,
      byDayRows,
    ] = await Promise.all([
      prisma.sOSIncident.count({ where }),
      prisma.sOSIncident.groupBy({
        by: ['severity'],
        where,
        _count: { _all: true },
      }),
      prisma.sOSIncident.groupBy({
        by: ['triggeredByRole'],
        where,
        _count: { _all: true },
      }),
      prisma.sOSIncident.groupBy({
        by: ['status'],
        where,
        _count: { _all: true },
      }),
      prisma.sOSIncident.count({
        where: { ...where, status: SosStatus.EMERGENCY_HANDOVER },
      }),
      prisma.sOSIncident.count({
        where: { ...where, status: { in: INTERVENTION_STATUSES } },
      }),
      prisma.sosResponderOffer.groupBy({
        by: ['offerStatus'],
        where: { incident: where },
        _count: { _all: true },
      }),
      prisma.$queryRaw<Array<{ avg_seconds: number | null }>>`
        SELECT AVG(EXTRACT(EPOCH FROM (a.accepted_at - i.created_at))) AS avg_seconds
        FROM sos_responder_assignments a
        INNER JOIN sos_incidents i ON i.id = a.incident_id
        WHERE a.accepted_at IS NOT NULL
          AND i.created_at >= ${dateFrom}
          AND i.created_at <= ${dateTo}
      `,
      prisma.$queryRaw<Array<{ avg_seconds: number | null }>>`
        SELECT AVG(EXTRACT(EPOCH FROM (a.arrived_at - a.accepted_at))) AS avg_seconds
        FROM sos_responder_assignments a
        INNER JOIN sos_incidents i ON i.id = a.incident_id
        WHERE a.arrived_at IS NOT NULL
          AND a.accepted_at IS NOT NULL
          AND i.created_at >= ${dateFrom}
          AND i.created_at <= ${dateTo}
      `,
      prisma.$queryRaw<Array<{ avg_seconds: number | null }>>`
        SELECT AVG(EXTRACT(EPOCH FROM (i.resolved_at - i.created_at))) AS avg_seconds
        FROM sos_incidents i
        WHERE i.resolved_at IS NOT NULL
          AND i.created_at >= ${dateFrom}
          AND i.created_at <= ${dateTo}
      `,
      prisma.$queryRaw<Array<{ city: string | null; count: bigint }>>`
        SELECT COALESCE(z.city, z.city_id, 'Unknown') AS city, COUNT(*)::bigint AS count
        FROM sos_incidents i
        LEFT JOIN rides r ON r.id = i.ride_id
        LEFT JOIN service_zones z ON z.id = r.zone_id
        WHERE i.created_at >= ${dateFrom}
          AND i.created_at <= ${dateTo}
        GROUP BY 1
        ORDER BY count DESC
        LIMIT 20
      `,
      prisma.$queryRaw<Array<{ day: Date; count: bigint }>>`
        SELECT date_trunc('day', i.created_at AT TIME ZONE 'Asia/Kolkata') AS day,
               COUNT(*)::bigint AS count
        FROM sos_incidents i
        WHERE i.created_at >= ${dateFrom}
          AND i.created_at <= ${dateTo}
        GROUP BY 1
        ORDER BY 1 ASC
      `,
    ]);

    const offerAccepted = offerStats.find((o) => o.offerStatus === 'ACCEPTED')?._count._all ?? 0;
    const offerRejected = offerStats.find((o) => o.offerStatus === 'REJECTED')?._count._all ?? 0;
    const offerExpired = offerStats.find((o) => o.offerStatus === 'EXPIRED')?._count._all ?? 0;
    const offerTotal = offerStats.reduce((sum, o) => sum + o._count._all, 0);
    const noResponder = byStatus.find((s) => s.status === 'NO_RESPONDER_AVAILABLE')?._count._all ?? 0;

    const avg = (rows: Array<{ avg_seconds: number | null }>) =>
      rows[0]?.avg_seconds != null ? Number(rows[0].avg_seconds) : null;

    return {
      range: { from: dateFrom.toISOString(), to: dateTo.toISOString() },
      totalIncidents: total,
      customerOriginated:
        byRole.find((r) => r.triggeredByRole === 'CUSTOMER')?._count._all ?? 0,
      pilotOriginated: byRole.find((r) => r.triggeredByRole === 'PILOT')?._count._all ?? 0,
      bySeverity: Object.fromEntries(
        bySeverity.map((s) => [s.severity, s._count._all]),
      ),
      byStatus: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])),
      byCity: byCityRows.map((r) => ({ city: r.city ?? 'Unknown', count: Number(r.count) })),
      byDay: byDayRows.map((r) => ({
        day: r.day instanceof Date ? r.day.toISOString() : String(r.day),
        count: Number(r.count),
      })),
      escalationRate: total > 0 ? escalated / total : 0,
      interventionRate: total > 0 ? intervention / total : 0,
      noResponderRate: total > 0 ? noResponder / total : 0,
      responderAcceptanceRate: offerTotal > 0 ? offerAccepted / offerTotal : null,
      offerStats: {
        accepted: offerAccepted,
        rejected: offerRejected,
        expired: offerExpired,
        total: offerTotal,
      },
      averageResponseTimeSeconds: avg(avgResponseRows),
      averageArrivalTimeSeconds: avg(avgArrivalRows),
      averageResolutionTimeSeconds: avg(avgResolutionRows),
      averageResponseTimeLabel: formatDurationSeconds(avg(avgResponseRows)),
      averageArrivalTimeLabel: formatDurationSeconds(avg(avgArrivalRows)),
      averageResolutionTimeLabel: formatDurationSeconds(avg(avgResolutionRows)),
    };
  }

  private async requireIncident(incidentId: string) {
    const incident = await prisma.sOSIncident.findUnique({ where: { id: incidentId } });
    if (!incident) throw AppError.notFound('SOS incident not found');
    return incident;
  }

  private async logAction(
    incidentId: string,
    adminUserId: string,
    actionType: SosOperatorActionType,
    notes?: string,
    metadata?: Prisma.InputJsonValue,
  ) {
    await prisma.sosOperatorAction.create({
      data: {
        incidentId,
        adminUserId,
        actionType,
        notes,
        metadata,
      },
    });
  }
}

export const sosAdminService = new SosAdminService();

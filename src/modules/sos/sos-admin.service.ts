import {
  Prisma,
  SosAssignmentStatus,
  SosOperatorActionType,
  SosStatus,
  SosVerificationStatus,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { getSocketGateway } from '../../config/socket';
import { AppError } from '../../common/errors/AppError';
import { recordSosEvent } from './sos.audit';
import { toSosIncidentDto } from './sos.mapper';
import { sosCompensationService } from './sos-compensation.service';
import { ACTIVE_SOS_STATUSES } from './sos.types';
import { sosDispatchService } from './sos-dispatch.service';

export class SosAdminService {
  async getDashboardKpis() {
    const [
      active,
      customerOriginated,
      pilotOriginated,
      unassigned,
      searching,
      accepted,
      awaitingArrival,
      intervention,
      completed,
      pendingCompensation,
    ] = await Promise.all([
      prisma.sOSIncident.count({ where: { status: { in: ACTIVE_SOS_STATUSES } } }),
      prisma.sOSIncident.count({
        where: { triggeredByRole: 'CUSTOMER', status: { in: ACTIVE_SOS_STATUSES } },
      }),
      prisma.sOSIncident.count({
        where: { triggeredByRole: 'PILOT', status: { in: ACTIVE_SOS_STATUSES } },
      }),
      prisma.sOSIncident.count({
        where: {
          status: { in: ['NO_RESPONDER_AVAILABLE', 'RESPONDER_SEARCHING', 'RESPONDER_OFFERED', 'ADMIN_ALERTED', 'TRIGGERED', 'CONTACTS_NOTIFIED'] },
          responderAssignment: null,
        },
      }),
      prisma.sOSIncident.count({
        where: { status: { in: ['RESPONDER_SEARCHING', 'RESPONDER_OFFERED'] } },
      }),
      prisma.sOSIncident.count({
        where: { status: { in: ['RESPONDER_ACCEPTED', 'RESPONDER_EN_ROUTE'] } },
      }),
      prisma.sOSIncident.count({
        where: { status: { in: ['RESPONDER_ACCEPTED', 'RESPONDER_EN_ROUTE'] } },
      }),
      prisma.sOSIncident.count({
        where: {
          status: {
            in: ['NO_RESPONDER_AVAILABLE', 'NO_LOCATION', 'FALSE_ALARM_REVIEW', 'EMERGENCY_HANDOVER'],
          },
        },
      }),
      prisma.sOSIncident.count({
        where: { status: { in: ['RESOLVED', 'CLOSED'] } },
      }),
      prisma.sosCompensation.count({
        where: { approvalStatus: 'PENDING_APPROVAL' },
      }),
    ]);

    return {
      activeSosIncidents: active,
      customerOriginated,
      pilotOriginated,
      unassignedEmergencies: unassigned,
      respondersSearching: searching,
      respondersAccepted: accepted,
      incidentsAwaitingArrival: awaitingArrival,
      requiringAdminIntervention: intervention,
      completedIncidents: completed,
      pendingCompensationApprovals: pendingCompensation,
    };
  }

  async listIncidents(query: {
    status?: SosStatus;
    triggeredByRole?: string;
    unassigned?: boolean;
    limit?: number;
    offset?: number;
  }) {
    const limit = Math.min(query.limit ?? 50, 100);
    const offset = query.offset ?? 0;

    const where = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.triggeredByRole
        ? { triggeredByRole: query.triggeredByRole as 'CUSTOMER' | 'PILOT' | 'ADMIN' | 'SYSTEM' }
        : {}),
      ...(query.unassigned ? { responderAssignment: null, status: { in: ACTIVE_SOS_STATUSES } } : {}),
    };

    const [rows, total] = await Promise.all([
      prisma.sOSIncident.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
        include: {
          customer: {
            include: { user: { select: { phone: true } } },
          },
          pilot: {
            include: { user: { select: { phone: true } } },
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

    return {
      total,
      items: rows.map((r) => ({
        id: r.id,
        incidentNumber: r.incidentNumber,
        status: r.status,
        incidentType: r.incidentType,
        severity: r.severity,
        triggeredByRole: r.triggeredByRole,
        rideId: r.rideId,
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
            }
          : null,
        adminAcknowledged: Boolean(r.acknowledgedAt),
        acknowledgedAt: r.acknowledgedAt?.toISOString() ?? null,
      })),
    };
  }

  async getIncident(incidentId: string) {
    const incident = await prisma.sOSIncident.findUnique({
      where: { id: incidentId },
      include: {
        responderAssignment: {
          include: { pilot: { select: { id: true, firstName: true, lastName: true } } },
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
      },
    });
    if (!incident) throw AppError.notFound('SOS incident not found');

    const dto = await toSosIncidentDto(incident, { includeEvents: true });
    return {
      ...dto,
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
    const profile = await prisma.sosResponderProfile.findUnique({ where: { pilotId } });
    if (!profile?.optedIn) {
      throw AppError.badRequest('Pilot must be opted into SOS responder programme');
    }

    const existing = await prisma.sosResponderAssignment.findUnique({ where: { incidentId } });
    if (existing && existing.status !== SosAssignmentStatus.CANCELLED) {
      throw AppError.conflict('Incident already has an assigned responder — use reassign');
    }

    const assignment = await prisma.sosResponderAssignment.create({
      data: {
        incidentId,
        pilotId,
        status: SosAssignmentStatus.ASSIGNED,
        verificationStatus: SosVerificationStatus.UNVERIFIED,
        acceptedAt: new Date(),
      },
    });

    await prisma.sOSIncident.update({
      where: { id: incidentId },
      data: { status: SosStatus.RESPONDER_ACCEPTED },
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

    return assignment;
  }

  async reassignResponder(
    incidentId: string,
    adminUserId: string,
    pilotId: string,
    notes?: string,
  ) {
    const existing = await prisma.sosResponderAssignment.findUnique({ where: { incidentId } });
    if (existing) {
      await prisma.sosResponderAssignment.update({
        where: { id: existing.id },
        data: { status: SosAssignmentStatus.REASSIGNED },
      });
    }
    // Delete unique constraint row then create new — or update in place
    if (existing) {
      await prisma.sosResponderAssignment.delete({ where: { id: existing.id } });
    }
    await this.logAction(
      incidentId,
      adminUserId,
      SosOperatorActionType.REASSIGN_RESPONDER,
      notes,
      { previousPilotId: existing?.pilotId, pilotId },
    );
    return this.assignResponder(incidentId, adminUserId, pilotId, notes);
  }

  async verifyAssistanceAndEstimateCompensation(incidentId: string, adminUserId: string) {
    await this.logAction(incidentId, adminUserId, SosOperatorActionType.RECORD_ASSISTANCE);
    return sosCompensationService.createEstimateForVerifiedAssignment(incidentId, adminUserId);
  }

  async listResponders() {
    const rows = await prisma.sosResponderProfile.findMany({
      where: { optedIn: true },
      include: {
        pilot: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            status: true,
            availability: true,
            location: true,
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });

    // Normalize availability to a status string for admin UI consumers.
    return rows.map((r) => ({
      ...r,
      pilot: {
        ...r.pilot,
        availability: r.pilot.availability?.status ?? 'OFFLINE',
        location: r.pilot.location
          ? {
              latitude: Number(r.pilot.location.latitude),
              longitude: Number(r.pilot.location.longitude),
              updatedAt: r.pilot.location.updatedAt.toISOString(),
            }
          : null,
      },
    }));
  }

  async expandSearch(incidentId: string, adminUserId: string) {
    const incident = await this.requireIncident(incidentId);
    await this.logAction(incidentId, adminUserId, SosOperatorActionType.MANUAL_OFFER);
    await sosDispatchService.searchAndOffer(incidentId, incident.searchStage);
    return { ok: true };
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

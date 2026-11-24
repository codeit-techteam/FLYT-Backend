import {
  NotificationChannel,
  Prisma,
  RideStatus,
  SosDeliveryStatus,
  SosIncidentType,
  SosNotificationType,
  SosOfferStatus,
  SosSeverity,
  SosStatus,
  SosTriggeredByRole,
  UserType,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { getRedis } from '../../config/redis';
import { getSocketGateway } from '../../config/socket';
import { AppError } from '../../common/errors/AppError';
import { generateSecureToken } from '../../common/utils/crypto';
import { logger } from '../../config/logger';
import { enqueueSosJob } from '../../infrastructure/queues/sos.queue';
import { recordSosEvent } from './sos.audit';
import { getSosConfig } from './sos.config';
import { generateIncidentNumber, toSosIncidentDto } from './sos.mapper';
import {
  ACTIVE_SOS_STATUSES,
  TERMINAL_SOS_STATUSES,
  type SosLocationUpdateInput,
  type SosTriggerInput,
} from './sos.types';

function parseDate(value?: Date | string): Date | undefined {
  if (!value) return undefined;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

const sosIncidentDetailInclude = {
  responderAssignment: true,
  events: { orderBy: { createdAt: 'asc' as const }, take: 100 },
  notifications: {
    where: { notificationType: SosNotificationType.CONTACT_ALERT },
    include: { emergencyContact: { select: { id: true, name: true } } },
    orderBy: { createdAt: 'asc' as const },
  },
} satisfies Prisma.SOSIncidentInclude;

function validateCoordinates(lat?: number, lng?: number): void {
  if (lat == null && lng == null) return;
  if (lat == null || lng == null) {
    throw AppError.badRequest('Both latitude and longitude are required');
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw AppError.badRequest('Invalid coordinates');
  }
}

export class SosService {
  async trigger(input: SosTriggerInput) {
    validateCoordinates(input.latitude, input.longitude);

    if (input.idempotencyKey) {
      const existing = await prisma.sOSIncident.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
        include: sosIncidentDetailInclude,
      });
      if (existing) {
        return {
          incident: await toSosIncidentDto(existing, { includeEvents: true }),
          duplicated: true,
        };
      }
    }

    const open = await prisma.sOSIncident.findFirst({
      where: {
        triggeredByUserId: input.userId,
        status: { in: ACTIVE_SOS_STATUSES },
      },
      orderBy: { createdAt: 'desc' },
      include: sosIncidentDetailInclude,
    });
    if (open) {
      return {
        incident: await toSosIncidentDto(open, { includeEvents: true }),
        duplicated: true,
      };
    }

    let rideId = input.activeRideId;
    let linkedCustomerId = input.customerId ?? null;
    let linkedPilotId = input.pilotId ?? null;

    if (rideId) {
      const ride = await prisma.ride.findUnique({ where: { id: rideId } });
      if (!ride) throw AppError.notFound('Ride not found');

      const ownsRide =
        (input.userType === UserType.CUSTOMER && ride.customerId === input.customerId) ||
        (input.userType === UserType.PILOT && ride.pilotId === input.pilotId) ||
        input.userType === UserType.ADMIN;
      if (!ownsRide) throw AppError.forbidden('Ride does not belong to authenticated user');

      linkedCustomerId = ride.customerId;
      linkedPilotId = ride.pilotId;
    } else if (input.userType === UserType.CUSTOMER && input.customerId) {
      const activeRide = await prisma.ride.findFirst({
        where: {
          customerId: input.customerId,
          status: {
            in: [
              RideStatus.ACCEPTED,
              RideStatus.ARRIVED,
              RideStatus.IN_PROGRESS,
              RideStatus.OFFERED,
              RideStatus.SEARCHING,
            ],
          },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (activeRide) {
        rideId = activeRide.id;
        linkedPilotId = activeRide.pilotId;
      }
    } else if (input.userType === UserType.PILOT && input.pilotId) {
      const activeRide = await prisma.ride.findFirst({
        where: {
          pilotId: input.pilotId,
          status: {
            in: [RideStatus.ACCEPTED, RideStatus.ARRIVED, RideStatus.IN_PROGRESS],
          },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (activeRide) {
        rideId = activeRide.id;
        linkedCustomerId = activeRide.customerId;
      }
    }

    const triggeredByRole: SosTriggeredByRole =
      input.userType === UserType.PILOT
        ? SosTriggeredByRole.PILOT
        : input.userType === UserType.ADMIN
          ? SosTriggeredByRole.ADMIN
          : SosTriggeredByRole.CUSTOMER;

    const incidentType: SosIncidentType =
      input.incidentType ??
      (triggeredByRole === SosTriggeredByRole.PILOT
        ? SosIncidentType.PILOT_SOS
        : SosIncidentType.CUSTOMER_SOS);

    const cfg = await getSosConfig();
    const recordedAt = parseDate(input.recordedAt) ?? new Date();
    const hasLocation = input.latitude != null && input.longitude != null;
    const shareToken = generateSecureToken(24);
    const shareExpires = new Date(
      Date.now() + cfg.locationShareTtlMinutes * 60 * 1000,
    );

    // If the pilot is currently an SOS responder, flag conflict for Admin.
    let responderConflict = false;
    if (input.pilotId) {
      const assignment = await prisma.sosResponderAssignment.findFirst({
        where: {
          pilotId: input.pilotId,
          status: { in: ['ASSIGNED', 'EN_ROUTE', 'ARRIVED', 'ASSISTANCE_ACTIVE'] },
        },
      });
      responderConflict = Boolean(assignment);
    }

    const incident = await prisma.$transaction(async (tx) => {
      const created = await tx.sOSIncident.create({
        data: {
          incidentNumber: generateIncidentNumber(),
          triggeredByUserId: input.userId,
          triggeredByRole,
          customerId: linkedCustomerId,
          pilotId: linkedPilotId,
          rideId: rideId ?? null,
          assistanceSessionId: input.assistanceSessionId,
          incidentType,
          severity: input.severity ?? SosSeverity.CRITICAL,
          // OPEN kept as legacy alias; TRIGGERED is the canonical active SOS state.
          status: hasLocation ? SosStatus.TRIGGERED : SosStatus.NO_LOCATION,
          triggerLatitude: input.latitude,
          triggerLongitude: input.longitude,
          triggerAccuracy: input.accuracy,
          triggerLocationAt: hasLocation ? recordedAt : null,
          lastLatitude: input.latitude,
          lastLongitude: input.longitude,
          lastLocationAccuracy: input.accuracy,
          lastLocationAt: hasLocation ? recordedAt : null,
          latitude: input.latitude,
          longitude: input.longitude,
          locationShareToken: shareToken,
          locationShareExpiresAt: shareExpires,
          notes: input.notes,
          idempotencyKey: input.idempotencyKey,
          searchRadiusMeters: cfg.searchRadiiMeters[0] ?? 2000,
          searchStage: 0,
        },
      });

      await recordSosEvent({
        tx,
        incidentId: created.id,
        eventType: 'INCIDENT_CREATED',
        actorId: input.userId,
        actorRole: triggeredByRole,
        metadata: {
          source: input.source ?? 'app',
          hasLocation,
          rideId: rideId ?? null,
          responderConflict,
        },
      });

      if (hasLocation) {
        await tx.sosLocationHistory.create({
          data: {
            incidentId: created.id,
            userId: input.userId,
            latitude: input.latitude!,
            longitude: input.longitude!,
            accuracy: input.accuracy,
            recordedAt,
            source: input.source ?? 'device',
          },
        });
      }

      if (rideId) {
        await tx.safetyEvent.create({
          data: {
            rideId,
            type: 'SOS_TRIGGERED',
            payload: { incidentId: created.id, triggeredByRole },
          },
        });
      }

      return created;
    });

    // Background: contacts + admin + responder search must not block response.
    await Promise.allSettled([
      enqueueSosJob(
        'notify-contacts',
        { incidentId: incident.id },
        { jobId: `sos-contacts:${incident.id}` },
      ),
      enqueueSosJob(
        'notify-admin',
        { incidentId: incident.id, responderConflict },
        { jobId: `sos-admin:${incident.id}` },
      ),
      hasLocation
        ? enqueueSosJob(
            'search-responders',
            { incidentId: incident.id, stage: 0 },
            { jobId: `sos-search:${incident.id}:0` },
          )
        : Promise.resolve(),
      enqueueSosJob(
        'stale-location-check',
        { incidentId: incident.id },
        {
          jobId: `sos-stale:${incident.id}:${Date.now()}`,
          delay: cfg.staleLocationSeconds * 1000,
        },
      ),
    ]);

    // Immediate admin socket (also re-emitted by worker for reliability).
    try {
      getSocketGateway()?.emitToAdmin('admin:sos:alert', {
        incidentId: incident.id,
        incidentNumber: incident.incidentNumber,
        triggeredByRole,
        incidentType,
        rideId: rideId ?? null,
        customerId: linkedCustomerId,
        pilotId: linkedPilotId,
        latitude: input.latitude,
        longitude: input.longitude,
        responderConflict,
        createdAt: incident.createdAt.toISOString(),
      });
      getSocketGateway()?.emitToRoom(`sos:incident:${incident.id}`, 'sos:incident', {
        incidentId: incident.id,
        status: incident.status,
      });
      if (linkedCustomerId) {
        getSocketGateway()?.emitToRoom(`sos:customer:${input.userId}`, 'sos:incident', {
          incidentId: incident.id,
          status: incident.status,
        });
      }
      if (input.pilotId) {
        getSocketGateway()?.emitToRoom(`sos:pilot:${input.pilotId}`, 'sos:incident', {
          incidentId: incident.id,
          status: incident.status,
        });
      }
    } catch (err) {
      logger.warn({ err, incidentId: incident.id }, 'SOS realtime emit failed (non-fatal)');
    }

    const full = await prisma.sOSIncident.findUniqueOrThrow({
      where: { id: incident.id },
      include: sosIncidentDetailInclude,
    });

    return {
      incident: await toSosIncidentDto(full, { includeEvents: true }),
      duplicated: false,
      responderConflict,
    };
  }

  async getIncidentForActor(
    incidentId: string,
    actor: { userId: string; userType: UserType; customerId?: string; pilotId?: string },
  ) {
    const incident = await prisma.sOSIncident.findUnique({
      where: { id: incidentId },
      include: sosIncidentDetailInclude,
    });
    if (!incident) throw AppError.notFound('SOS incident not found');

    this.assertIncidentAccess(incident, actor);
    return toSosIncidentDto(incident, { includeEvents: true });
  }

  async getActiveForUser(userId: string) {
    const incident = await prisma.sOSIncident.findFirst({
      where: {
        triggeredByUserId: userId,
        status: { in: ACTIVE_SOS_STATUSES },
      },
      orderBy: { createdAt: 'desc' },
      include: sosIncidentDetailInclude,
    });
    if (!incident) return null;
    return toSosIncidentDto(incident, { includeEvents: true });
  }

  async listForUser(userId: string, limit = 20) {
    const rows = await prisma.sOSIncident.findMany({
      where: { triggeredByUserId: userId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: { responderAssignment: true },
    });
    return Promise.all(rows.map((r) => toSosIncidentDto(r)));
  }

  async cancel(
    incidentId: string,
    actor: { userId: string; userType: UserType; customerId?: string; pilotId?: string },
    reason?: string,
  ) {
    const incident = await this.requireMutableIncident(incidentId, actor);
    const updated = await prisma.sOSIncident.update({
      where: { id: incident.id },
      data: {
        status: SosStatus.CANCELLED,
        closedAt: new Date(),
        resolutionReason: reason ?? 'Cancelled by user',
      },
      include: sosIncidentDetailInclude,
    });
    await recordSosEvent({
      incidentId,
      eventType: 'CANCELLED',
      actorId: actor.userId,
      actorRole: actor.userType,
      metadata: { reason },
    });
    await this.cancelPendingOffers(incidentId);
    this.broadcastIncident(updated.id, updated.status, updated.pilotId);
    return toSosIncidentDto(updated, { includeEvents: true });
  }

  async falseAlarm(
    incidentId: string,
    actor: { userId: string; userType: UserType; customerId?: string; pilotId?: string },
    reason?: string,
  ) {
    const incident = await this.requireMutableIncident(incidentId, actor);
    const updated = await prisma.sOSIncident.update({
      where: { id: incident.id },
      data: {
        status: SosStatus.FALSE_ALARM_REVIEW,
        resolutionReason: reason ?? 'Marked false alarm by user',
      },
      include: sosIncidentDetailInclude,
    });
    await recordSosEvent({
      incidentId,
      eventType: 'FALSE_ALARM_REVIEW',
      actorId: actor.userId,
      actorRole: actor.userType,
      metadata: { reason },
    });
    await this.cancelPendingOffers(incidentId);
    getSocketGateway()?.emitToAdmin('admin:sos:update', {
      incidentId,
      status: updated.status,
      falseAlarm: true,
    });
    this.broadcastIncident(updated.id, updated.status, updated.pilotId);
    return toSosIncidentDto(updated, { includeEvents: true });
  }

  async updateLocation(input: SosLocationUpdateInput) {
    validateCoordinates(input.latitude, input.longitude);
    const incident = await prisma.sOSIncident.findUnique({ where: { id: input.incidentId } });
    if (!incident) throw AppError.notFound('SOS incident not found');
    if (TERMINAL_SOS_STATUSES.includes(incident.status)) {
      throw AppError.badRequest('Incident is closed');
    }
    if (incident.triggeredByUserId !== input.userId) {
      // Assigned responder may also stream location into the same incident room,
      // but authoritative victim location comes from the triggerer.
      const assignment = await prisma.sosResponderAssignment.findUnique({
        where: { incidentId: input.incidentId },
      });
      const pilot = await prisma.pilot.findFirst({
        where: { userId: input.userId },
        select: { id: true },
      });
      const isResponder = assignment && pilot && assignment.pilotId === pilot.id;
      if (!isResponder) throw AppError.forbidden();
      // Responder location is stored separately in Redis, not as victim last location.
      const redis = getRedis();
      await redis.setex(
        `sos:responder-location:${input.incidentId}`,
        120,
        JSON.stringify({
          latitude: input.latitude,
          longitude: input.longitude,
          accuracy: input.accuracy,
          heading: input.heading,
          speed: input.speed,
          recordedAt: new Date().toISOString(),
          userId: input.userId,
        }),
      );
      getSocketGateway()?.emitToRoom(`sos:incident:${input.incidentId}`, 'sos:location', {
        incidentId: input.incidentId,
        role: 'responder',
        latitude: input.latitude,
        longitude: input.longitude,
        recordedAt: new Date().toISOString(),
      });
      return { ok: true, role: 'responder' as const };
    }

    const recordedAt = parseDate(input.recordedAt) ?? new Date();

    // Reject impossible jumps (> 5 km in < 5 seconds) unless first fix was missing.
    if (incident.lastLatitude != null && incident.lastLongitude != null && incident.lastLocationAt) {
      const dtSec = (recordedAt.getTime() - incident.lastLocationAt.getTime()) / 1000;
      if (dtSec > 0 && dtSec < 5) {
        const dist = haversineMeters(
          Number(incident.lastLatitude),
          Number(incident.lastLongitude),
          input.latitude,
          input.longitude,
        );
        if (dist > 5000) {
          throw AppError.badRequest('Implausible location jump rejected');
        }
      }
    }

    await prisma.$transaction([
      prisma.sOSIncident.update({
        where: { id: input.incidentId },
        data: {
          lastLatitude: input.latitude,
          lastLongitude: input.longitude,
          lastLocationAccuracy: input.accuracy,
          lastLocationAt: recordedAt,
          locationStale: false,
          latitude: input.latitude,
          longitude: input.longitude,
          status:
            incident.status === SosStatus.NO_LOCATION ? SosStatus.TRIGGERED : incident.status,
        },
      }),
      prisma.sosLocationHistory.create({
        data: {
          incidentId: input.incidentId,
          userId: input.userId,
          latitude: input.latitude,
          longitude: input.longitude,
          accuracy: input.accuracy,
          heading: input.heading,
          speed: input.speed,
          recordedAt,
          source: input.source ?? 'device',
        },
      }),
    ]);

    const redis = getRedis();
    await redis.setex(
      `sos:location:${input.incidentId}`,
      120,
      JSON.stringify({
        latitude: input.latitude,
        longitude: input.longitude,
        accuracy: input.accuracy,
        heading: input.heading,
        speed: input.speed,
        recordedAt: recordedAt.toISOString(),
      }),
    );

    getSocketGateway()?.emitToRoom(`sos:incident:${input.incidentId}`, 'sos:location', {
      incidentId: input.incidentId,
      role: 'subject',
      latitude: input.latitude,
      longitude: input.longitude,
      accuracy: input.accuracy,
      recordedAt: recordedAt.toISOString(),
      stale: false,
    });
    getSocketGateway()?.emitToAdmin('admin:sos:location', {
      incidentId: input.incidentId,
      latitude: input.latitude,
      longitude: input.longitude,
      recordedAt: recordedAt.toISOString(),
    });

    return { ok: true, role: 'subject' as const };
  }

  async getLatestLocation(incidentId: string) {
    const incident = await prisma.sOSIncident.findUnique({ where: { id: incidentId } });
    if (!incident) throw AppError.notFound('SOS incident not found');

    const redis = getRedis();
    const cached = await redis.get(`sos:location:${incidentId}`);
    if (cached) {
      return { ...JSON.parse(cached), stale: incident.locationStale, source: 'redis' };
    }

    return {
      latitude: incident.lastLatitude ? Number(incident.lastLatitude) : null,
      longitude: incident.lastLongitude ? Number(incident.lastLongitude) : null,
      accuracy: incident.lastLocationAccuracy ? Number(incident.lastLocationAccuracy) : null,
      recordedAt: incident.lastLocationAt?.toISOString() ?? null,
      stale: incident.locationStale,
      source: 'postgres',
    };
  }

  // ── Emergency contacts (user-scoped) ───────────────────────────────────────

  async listEmergencyContacts(userId: string) {
    return prisma.emergencyContact.findMany({
      where: { userId },
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
    });
  }

  async addEmergencyContact(
    userId: string,
    input: {
      name: string;
      phone: string;
      relationship?: string;
      relation?: string;
      isPrimary?: boolean;
      notifyOnSos?: boolean;
      customerId?: string;
    },
  ) {
    const cfg = await getSosConfig();
    const phone = normalizeIndianPhone(input.phone);
    if (!phone) throw AppError.badRequest('Invalid Indian mobile number');

    const count = await prisma.emergencyContact.count({ where: { userId } });
    if (count >= cfg.maxEmergencyContacts) {
      throw AppError.badRequest(`Maximum ${cfg.maxEmergencyContacts} emergency contacts allowed`);
    }

    const dup = await prisma.emergencyContact.findFirst({ where: { userId, phone } });
    if (dup) throw AppError.conflict('Contact with this phone already exists');

    if (input.isPrimary || count === 0) {
      await prisma.emergencyContact.updateMany({
        where: { userId },
        data: { isPrimary: false },
      });
    }

    const relationship = input.relationship ?? input.relation ?? null;
    return prisma.emergencyContact.create({
      data: {
        userId,
        customerId: input.customerId,
        name: input.name.trim(),
        phone,
        relationship,
        relation: relationship,
        isPrimary: input.isPrimary ?? count === 0,
        notifyOnSos: input.notifyOnSos ?? true,
      },
    });
  }

  async updateEmergencyContact(
    userId: string,
    contactId: string,
    input: Partial<{
      name: string;
      phone: string;
      relationship: string;
      isPrimary: boolean;
      notifyOnSos: boolean;
      allowLiveLink: boolean;
    }>,
  ) {
    const contact = await prisma.emergencyContact.findFirst({
      where: { id: contactId, userId },
    });
    if (!contact) throw AppError.notFound('Emergency contact not found');

    let phone = contact.phone;
    if (input.phone) {
      const normalized = normalizeIndianPhone(input.phone);
      if (!normalized) throw AppError.badRequest('Invalid Indian mobile number');
      const dup = await prisma.emergencyContact.findFirst({
        where: { userId, phone: normalized, NOT: { id: contactId } },
      });
      if (dup) throw AppError.conflict('Contact with this phone already exists');
      phone = normalized;
    }

    if (input.isPrimary) {
      await prisma.emergencyContact.updateMany({
        where: { userId },
        data: { isPrimary: false },
      });
    }

    const relationship = input.relationship ?? contact.relationship;
    return prisma.emergencyContact.update({
      where: { id: contactId },
      data: {
        name: input.name?.trim() ?? contact.name,
        phone,
        relationship,
        relation: relationship,
        isPrimary: input.isPrimary ?? contact.isPrimary,
        notifyOnSos: input.notifyOnSos ?? contact.notifyOnSos,
        allowLiveLink: input.allowLiveLink ?? contact.allowLiveLink,
        // Changing phone resets verification
        isVerified: input.phone && input.phone !== contact.phone ? false : contact.isVerified,
        verifiedAt:
          input.phone && input.phone !== contact.phone ? null : contact.verifiedAt,
      },
    });
  }

  async deleteEmergencyContact(userId: string, contactId: string) {
    const contact = await prisma.emergencyContact.findFirst({
      where: { id: contactId, userId },
    });
    if (!contact) throw AppError.notFound('Emergency contact not found');
    await prisma.emergencyContact.delete({ where: { id: contactId } });
    if (contact.isPrimary) {
      const next = await prisma.emergencyContact.findFirst({
        where: { userId },
        orderBy: { createdAt: 'asc' },
      });
      if (next) {
        await prisma.emergencyContact.update({
          where: { id: next.id },
          data: { isPrimary: true },
        });
      }
    }
    return { ok: true };
  }

  async requestContactVerification(userId: string, contactId: string) {
    const contact = await prisma.emergencyContact.findFirst({
      where: { id: contactId, userId },
    });
    if (!contact) throw AppError.notFound('Emergency contact not found');

    const { generateOtp, hashOtp } = await import('../../common/utils/crypto');
    const { env } = await import('../../config/env');
    const { getSmsProvider } = await import('../../infrastructure/sms');

    const otp = generateOtp(env().OTP_LENGTH);
    const expiresAt = new Date(Date.now() + env().OTP_EXPIRY_SECONDS * 1000);

    await prisma.otpVerification.create({
      data: {
        userId,
        phone: contact.phone,
        purpose: `sos-contact:${contactId}`,
        codeHash: hashOtp(otp, contact.phone),
        expiresAt,
        maxAttempts: env().OTP_MAX_ATTEMPTS,
      },
    });

    await getSmsProvider().sendOtp({ phone: contact.phone, otp });
    return { sent: true, expiresAt: expiresAt.toISOString() };
  }

  async verifyEmergencyContact(userId: string, contactId: string, otp: string) {
    const contact = await prisma.emergencyContact.findFirst({
      where: { id: contactId, userId },
    });
    if (!contact) throw AppError.notFound('Emergency contact not found');

    const { hashOtp } = await import('../../common/utils/crypto');
    const record = await prisma.otpVerification.findFirst({
      where: {
        userId,
        phone: contact.phone,
        purpose: `sos-contact:${contactId}`,
        consumedAt: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!record) throw AppError.badRequest('OTP expired or not found');
    if (record.attempts >= record.maxAttempts) {
      throw AppError.badRequest('Too many OTP attempts');
    }

    const ok = record.codeHash === hashOtp(otp, contact.phone);
    await prisma.otpVerification.update({
      where: { id: record.id },
      data: {
        attempts: { increment: 1 },
        verifiedAt: ok ? new Date() : undefined,
        consumedAt: ok ? new Date() : undefined,
      },
    });
    if (!ok) throw AppError.badRequest('Invalid OTP');

    return prisma.emergencyContact.update({
      where: { id: contactId },
      data: {
        isVerified: true,
        verifiedAt: new Date(),
        allowLiveLink: true,
      },
    });
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  private assertIncidentAccess(
    incident: { triggeredByUserId: string; customerId: string | null; pilotId: string | null },
    actor: { userId: string; userType: UserType; customerId?: string; pilotId?: string },
  ): void {
    if (actor.userType === UserType.ADMIN) return;
    if (incident.triggeredByUserId === actor.userId) return;
    if (actor.customerId && incident.customerId === actor.customerId) return;
    if (actor.pilotId && incident.pilotId === actor.pilotId) return;
    throw AppError.forbidden();
  }

  private async requireMutableIncident(
    incidentId: string,
    actor: { userId: string; userType: UserType; customerId?: string; pilotId?: string },
  ) {
    const incident = await prisma.sOSIncident.findUnique({ where: { id: incidentId } });
    if (!incident) throw AppError.notFound('SOS incident not found');
    this.assertIncidentAccess(incident, actor);
    if (TERMINAL_SOS_STATUSES.includes(incident.status)) {
      throw AppError.badRequest('Incident is already closed');
    }
    return incident;
  }

  private async cancelPendingOffers(incidentId: string): Promise<void> {
    await prisma.sosResponderOffer.updateMany({
      where: { incidentId, offerStatus: SosOfferStatus.PENDING },
      data: { offerStatus: SosOfferStatus.CANCELLED, respondedAt: new Date() },
    });
  }

  private broadcastIncident(
    incidentId: string,
    status: SosStatus,
    pilotId?: string | null,
  ): void {
    const payload = { incidentId, status };
    getSocketGateway()?.emitToRoom(`sos:incident:${incidentId}`, 'sos:incident', payload);
    if (pilotId) {
      getSocketGateway()?.emitToRoom(`sos:pilot:${pilotId}`, 'sos:incident', payload);
    }
    getSocketGateway()?.emitToAdmin('admin:sos:update', payload);
  }
}

export function normalizeIndianPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  if (/^[6-9]\d{9}$/.test(digits)) return `+91${digits}`;
  if (/^91[6-9]\d{9}$/.test(digits)) return `+${digits}`;
  if (/^\+91[6-9]\d{9}$/.test(raw.replace(/\s/g, ''))) return raw.replace(/\s/g, '');
  return null;
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export const sosService = new SosService();

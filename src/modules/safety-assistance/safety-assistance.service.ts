import {
  ExperienceMode,
  Gender,
  RideStatus,
  SafetyAssistanceClosedReason,
  SafetyAssistanceStatus,
  SafetyCallStatus,
  SafetyOperatorStatus,
  UserType,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';
import { env } from '../../config/env';
import { getSocketGateway } from '../../config/socket';
import { getSafetyCallProvider } from '../../infrastructure/voice';
import { logger } from '../../config/logger';
import { sessionInclude, toOperatorDto, toSessionDto } from './safety-assistance.mapper';
import {
  ACTIVE_ASSISTANCE_STATUSES,
  ELIGIBLE_RIDE_STATUSES,
} from './safety-assistance.types';

export class SafetyAssistanceService {
  async requestAssistance(customerId: string, rideId: string) {
    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
      include: { user: true, modeSetting: true },
    });
    if (!customer) throw AppError.notFound('Customer not found');

    if (customer.gender !== Gender.FEMALE) {
      throw new AppError(
        'Live safety assistance is only available for verified female customers',
        403,
        'ELIGIBILITY_DENIED',
      );
    }

    const ride = await prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride || ride.customerId !== customerId) {
      throw AppError.notFound('Ride not found');
    }

    if (ride.mode !== ExperienceMode.SHE) {
      throw new AppError(
        'Live safety assistance is only available during She Mode rides',
        403,
        'ELIGIBILITY_DENIED',
      );
    }

    if (!ELIGIBLE_RIDE_STATUSES.includes(ride.status as (typeof ELIGIBLE_RIDE_STATUSES)[number])) {
      throw AppError.badRequest('Live ride assistance is only available during an active ride');
    }

    const existing = await prisma.safetyAssistanceSession.findFirst({
      where: {
        rideId,
        status: { in: ACTIVE_ASSISTANCE_STATUSES },
      },
      include: sessionInclude,
    });
    if (existing) {
      return toSessionDto(existing);
    }

    const session = await prisma.$transaction(async (tx) => {
      const created = await tx.safetyAssistanceSession.create({
        data: {
          rideId,
          customerId,
          pilotId: ride.pilotId,
          status: SafetyAssistanceStatus.REQUESTED,
        },
      });

      await tx.safetyAssistanceEvent.create({
        data: {
          sessionId: created.id,
          eventType: 'REQUESTED',
          actorId: customer.userId,
          eventMetadata: { rideId, mode: ride.mode },
        },
      });

      await tx.safetyEvent.create({
        data: {
          rideId,
          type: 'SAFETY_ASSISTANCE_REQUESTED',
          payload: { sessionId: created.id },
        },
      });

      return created;
    });

    const assigned = await this.tryAssignOperator(session.id);

    getSocketGateway()?.emitToAdmin('admin:safety:request', {
      sessionId: session.id,
      rideId,
      customerId,
      status: assigned.status,
    });
    getSocketGateway()?.emitToCustomer(customerId, 'safety:session', {
      sessionId: session.id,
      status: assigned.status,
    });

    const full = await prisma.safetyAssistanceSession.findUniqueOrThrow({
      where: { id: session.id },
      include: sessionInclude,
    });
    return toSessionDto(full);
  }

  async tryAssignOperator(sessionId: string) {
    const queueWhenBusy = env().SAFETY_ASSISTANCE_QUEUE_WHEN_BUSY === 'true';

    return prisma.$transaction(async (tx) => {
      const session = await tx.safetyAssistanceSession.findUnique({ where: { id: sessionId } });
      if (!session || !ACTIVE_ASSISTANCE_STATUSES.includes(session.status)) {
        throw AppError.badRequest('Session is not assignable');
      }

      // Atomic claim: only one available operator without an active session
      const candidates = await tx.safetyOperator.findMany({
        where: {
          isAvailable: true,
          operatorStatus: SafetyOperatorStatus.AVAILABLE,
          activeSessionId: null,
        },
        orderBy: { updatedAt: 'asc' },
        take: 5,
      });

      for (const candidate of candidates) {
        const claimed = await tx.safetyOperator.updateMany({
          where: {
            id: candidate.id,
            isAvailable: true,
            operatorStatus: SafetyOperatorStatus.AVAILABLE,
            activeSessionId: null,
          },
          data: {
            operatorStatus: SafetyOperatorStatus.BUSY,
            isAvailable: false,
            activeSessionId: sessionId,
          },
        });

        if (claimed.count === 0) continue;

        const updated = await tx.safetyAssistanceSession.update({
          where: { id: sessionId },
          data: {
            assignedOperatorId: candidate.id,
            status: SafetyAssistanceStatus.ASSIGNED,
            assignedAt: new Date(),
          },
        });

        await tx.safetyAssistanceEvent.create({
          data: {
            sessionId,
            eventType: 'ASSIGNED',
            actorId: candidate.userId,
            eventMetadata: { operatorId: candidate.id },
          },
        });

        return updated;
      }

      const queued = await tx.safetyAssistanceSession.update({
        where: { id: sessionId },
        data: {
          status: queueWhenBusy
            ? SafetyAssistanceStatus.QUEUED
            : SafetyAssistanceStatus.FAILED,
          closedAt: queueWhenBusy ? null : new Date(),
          closedReason: queueWhenBusy ? null : SafetyAssistanceClosedReason.NO_OPERATOR,
        },
      });

      await tx.safetyAssistanceEvent.create({
        data: {
          sessionId,
          eventType: queueWhenBusy ? 'QUEUED' : 'FAILED_NO_OPERATOR',
          eventMetadata: { queueWhenBusy },
        },
      });

      return queued;
    });
  }

  async initiateCall(sessionId: string, actorUserId?: string) {
    const session = await prisma.safetyAssistanceSession.findUnique({
      where: { id: sessionId },
      include: {
        assignedOperator: true,
        customer: { include: { user: true } },
      },
    });
    if (!session) throw AppError.notFound('Assistance session not found');
    if (!session.assignedOperator) {
      throw AppError.badRequest('No operator assigned');
    }
    const callAllowed: SafetyAssistanceStatus[] = [
      SafetyAssistanceStatus.ASSIGNED,
      SafetyAssistanceStatus.CALL_INITIATED,
      SafetyAssistanceStatus.FAILED,
    ];
    if (!callAllowed.includes(session.status)) {
      throw AppError.badRequest('Call cannot be initiated in the current session state');
    }

    const customerPhone = session.customer.user.phone;
    const operatorPhone = session.assignedOperator.phone;
    const provider = getSafetyCallProvider();

    const result = await provider.initiateCustomerOperatorCall({
      sessionId,
      customerPhone,
      operatorPhone,
    });

    const call = await prisma.$transaction(async (tx) => {
      const created = await tx.safetyCall.create({
        data: {
          sessionId,
          provider: result.provider,
          providerCallId: result.providerCallId,
          status: result.connected ? SafetyCallStatus.CONNECTED : SafetyCallStatus.RINGING,
          startedAt: new Date(),
          connectedAt: result.connected ? new Date() : null,
        },
      });

      await tx.safetyAssistanceSession.update({
        where: { id: sessionId },
        data: {
          status: result.connected
            ? SafetyAssistanceStatus.CONNECTED
            : SafetyAssistanceStatus.CALL_INITIATED,
          callInitiatedAt: new Date(),
          callConnectedAt: result.connected ? new Date() : null,
        },
      });

      await tx.safetyAssistanceEvent.create({
        data: {
          sessionId,
          eventType: result.connected ? 'CALL_CONNECTED' : 'CALL_INITIATED',
          actorId: actorUserId,
          eventMetadata: {
            provider: result.provider,
            providerCallId: result.providerCallId,
            isProductionVoice: provider.isProductionReady,
          },
        },
      });

      return created;
    });

    this.emitSessionUpdate(session.customerId, sessionId, session.assignedOperatorId);

    const full = await prisma.safetyAssistanceSession.findUniqueOrThrow({
      where: { id: sessionId },
      include: sessionInclude,
    });

    return { session: toSessionDto(full), call, voiceProviderReady: provider.isProductionReady };
  }

  async getActiveForCustomer(customerId: string) {
    const session = await prisma.safetyAssistanceSession.findFirst({
      where: { customerId, status: { in: ACTIVE_ASSISTANCE_STATUSES } },
      include: sessionInclude,
      orderBy: { requestedAt: 'desc' },
    });
    return session ? toSessionDto(session) : null;
  }

  async getSession(sessionId: string, actor?: { customerId?: string; adminId?: string; userId?: string }) {
    const session = await prisma.safetyAssistanceSession.findUnique({
      where: { id: sessionId },
      include: sessionInclude,
    });
    if (!session) throw AppError.notFound('Assistance session not found');

    if (actor?.customerId && session.customerId !== actor.customerId) {
      throw AppError.forbidden();
    }

    if (actor?.userId && !actor.adminId && !actor.customerId) {
      const operator = await prisma.safetyOperator.findUnique({ where: { userId: actor.userId } });
      if (!operator || operator.id !== session.assignedOperatorId) {
        throw AppError.forbidden();
      }
    }

    const includeSensitive = Boolean(actor?.adminId);
    return toSessionDto(session, { includeSensitive });
  }

  async listSessions(filters?: { status?: SafetyAssistanceStatus; limit?: number }) {
    const sessions = await prisma.safetyAssistanceSession.findMany({
      where: filters?.status ? { status: filters.status } : undefined,
      include: sessionInclude,
      orderBy: { requestedAt: 'desc' },
      take: filters?.limit ?? 50,
    });
    return sessions.map((s) => toSessionDto(s, { includeSensitive: true }));
  }

  async cancelByCustomer(customerId: string, sessionId: string) {
    const session = await prisma.safetyAssistanceSession.findUnique({ where: { id: sessionId } });
    if (!session || session.customerId !== customerId) throw AppError.notFound('Assistance session not found');
    if (!ACTIVE_ASSISTANCE_STATUSES.includes(session.status)) {
      throw AppError.badRequest('Session is already closed');
    }
    return this.closeSession(sessionId, SafetyAssistanceClosedReason.CUSTOMER_ENDED, SafetyAssistanceStatus.CANCELLED);
  }

  async endByOperatorOrAdmin(
    sessionId: string,
    reason: SafetyAssistanceClosedReason,
    actorUserId?: string,
  ) {
    return this.closeSession(sessionId, reason, SafetyAssistanceStatus.COMPLETED, actorUserId);
  }

  async closeSession(
    sessionId: string,
    closedReason: SafetyAssistanceClosedReason,
    status: SafetyAssistanceStatus = SafetyAssistanceStatus.COMPLETED,
    actorUserId?: string,
  ) {
    const session = await prisma.safetyAssistanceSession.findUnique({
      where: { id: sessionId },
      include: { calls: { orderBy: { createdAt: 'desc' }, take: 1 } },
    });
    if (!session) throw AppError.notFound('Assistance session not found');
    if (session.closedAt) return toSessionDto(await prisma.safetyAssistanceSession.findUniqueOrThrow({
      where: { id: sessionId },
      include: sessionInclude,
    }));

    const latestCall = session.calls[0];
    const provider = getSafetyCallProvider();
    if (latestCall?.providerCallId && !['ENDED', 'FAILED'].includes(latestCall.status)) {
      try {
        await provider.endCall({ providerCallId: latestCall.providerCallId });
      } catch (error) {
        logger.warn({ error, sessionId }, 'Failed to end provider call during session close');
      }
    }

    await prisma.$transaction(async (tx) => {
      await tx.safetyAssistanceSession.update({
        where: { id: sessionId },
        data: {
          status,
          closedAt: new Date(),
          closedReason,
          callEndedAt: new Date(),
        },
      });

      if (latestCall && !['ENDED', 'FAILED'].includes(latestCall.status)) {
        await tx.safetyCall.update({
          where: { id: latestCall.id },
          data: { status: SafetyCallStatus.ENDED, endedAt: new Date() },
        });
      }

      if (session.assignedOperatorId) {
        await tx.safetyOperator.updateMany({
          where: { id: session.assignedOperatorId, activeSessionId: sessionId },
          data: {
            activeSessionId: null,
            isAvailable: true,
            operatorStatus: SafetyOperatorStatus.AVAILABLE,
          },
        });
      }

      await tx.safetyAssistanceEvent.create({
        data: {
          sessionId,
          eventType: 'SESSION_CLOSED',
          actorId: actorUserId,
          eventMetadata: { closedReason, status },
        },
      });
    });

    this.emitSessionUpdate(session.customerId, sessionId, session.assignedOperatorId);

    // Drain queue: assign next waiting session to freed operator capacity
    await this.drainQueue();

    return toSessionDto(
      await prisma.safetyAssistanceSession.findUniqueOrThrow({
        where: { id: sessionId },
        include: sessionInclude,
      }),
    );
  }

  async closeSessionsForRide(rideId: string, reason: SafetyAssistanceClosedReason) {
    const open = await prisma.safetyAssistanceSession.findMany({
      where: { rideId, status: { in: ACTIVE_ASSISTANCE_STATUSES } },
    });
    for (const session of open) {
      await this.closeSession(session.id, reason);
    }
  }

  async drainQueue() {
    const next = await prisma.safetyAssistanceSession.findFirst({
      where: { status: SafetyAssistanceStatus.QUEUED },
      orderBy: { requestedAt: 'asc' },
    });
    if (!next) return;
    const assigned = await this.tryAssignOperator(next.id);
    if (assigned.status === SafetyAssistanceStatus.ASSIGNED) {
      try {
        await this.initiateCall(next.id);
      } catch (error) {
        logger.warn({ error, sessionId: next.id }, 'Auto call initiation after queue drain failed');
      }
    }
  }

  async retryCall(sessionId: string, actorUserId?: string) {
    return this.initiateCall(sessionId, actorUserId);
  }

  async acceptSession(sessionId: string, operatorUserId: string) {
    const operator = await prisma.safetyOperator.findUnique({ where: { userId: operatorUserId } });
    if (!operator) throw AppError.forbidden('Not a registered safety operator');

    const session = await prisma.$transaction(async (tx) => {
      const current = await tx.safetyAssistanceSession.findUnique({ where: { id: sessionId } });
      if (!current) throw AppError.notFound('Assistance session not found');
      const acceptAllowed: SafetyAssistanceStatus[] = [
        SafetyAssistanceStatus.REQUESTED,
        SafetyAssistanceStatus.QUEUED,
      ];
      if (!acceptAllowed.includes(current.status) && current.assignedOperatorId !== operator.id) {
        throw AppError.conflict('Session already assigned', 'DUPLICATE_ASSIGNMENT');
      }

      if (operator.activeSessionId && operator.activeSessionId !== sessionId) {
        throw AppError.conflict('Operator already has an active session', 'DUPLICATE_ASSIGNMENT');
      }

      await tx.safetyOperator.update({
        where: { id: operator.id },
        data: {
          activeSessionId: sessionId,
          isAvailable: false,
          operatorStatus: SafetyOperatorStatus.BUSY,
        },
      });

      const updated = await tx.safetyAssistanceSession.update({
        where: { id: sessionId },
        data: {
          assignedOperatorId: operator.id,
          status: SafetyAssistanceStatus.ASSIGNED,
          assignedAt: new Date(),
        },
      });

      await tx.safetyAssistanceEvent.create({
        data: {
          sessionId,
          eventType: 'OPERATOR_ACCEPTED',
          actorId: operatorUserId,
          eventMetadata: { operatorId: operator.id },
        },
      });

      return updated;
    });

    const callResult = await this.initiateCall(sessionId, operatorUserId);
    this.emitSessionUpdate(session.customerId, sessionId, operator.id);
    return callResult.session;
  }

  async reassign(sessionId: string, newOperatorId: string, actorUserId: string) {
    const session = await prisma.safetyAssistanceSession.findUnique({
      where: { id: sessionId },
      include: { calls: { where: { status: SafetyCallStatus.CONNECTED }, take: 1 } },
    });
    if (!session) throw AppError.notFound('Assistance session not found');
    if (session.calls.length > 0) {
      throw AppError.badRequest('Cannot reassign while a call is connected — use transfer instead');
    }

    const newOperator = await prisma.safetyOperator.findUnique({ where: { id: newOperatorId } });
    if (!newOperator || !newOperator.isAvailable) {
      throw AppError.badRequest('Target operator is not available');
    }

    await prisma.$transaction(async (tx) => {
      if (session.assignedOperatorId) {
        await tx.safetyOperator.updateMany({
          where: { id: session.assignedOperatorId, activeSessionId: sessionId },
          data: {
            activeSessionId: null,
            isAvailable: true,
            operatorStatus: SafetyOperatorStatus.AVAILABLE,
          },
        });
      }

      const claimed = await tx.safetyOperator.updateMany({
        where: {
          id: newOperatorId,
          isAvailable: true,
          activeSessionId: null,
        },
        data: {
          activeSessionId: sessionId,
          isAvailable: false,
          operatorStatus: SafetyOperatorStatus.BUSY,
        },
      });
      if (claimed.count === 0) {
        throw AppError.conflict('Operator became unavailable', 'DUPLICATE_ASSIGNMENT');
      }

      await tx.safetyAssistanceSession.update({
        where: { id: sessionId },
        data: {
          assignedOperatorId: newOperatorId,
          status: SafetyAssistanceStatus.ASSIGNED,
          assignedAt: new Date(),
        },
      });

      await tx.safetyAssistanceEvent.create({
        data: {
          sessionId,
          eventType: 'REASSIGNED',
          actorId: actorUserId,
          eventMetadata: { from: session.assignedOperatorId, to: newOperatorId },
        },
      });
    });

    return this.getSession(sessionId, { adminId: 'admin' });
  }

  async addNote(sessionId: string, note: string, actorUserId: string) {
    await prisma.safetyAssistanceEvent.create({
      data: {
        sessionId,
        eventType: 'NOTE',
        actorId: actorUserId,
        eventMetadata: { note },
      },
    });
    await prisma.safetyAssistanceSession.update({
      where: { id: sessionId },
      data: { notes: note },
    });
    return this.getSession(sessionId, { adminId: 'admin' });
  }

  async escalateToSos(sessionId: string, actorUserId: string, notes?: string) {
    const session = await prisma.safetyAssistanceSession.findUnique({
      where: { id: sessionId },
      include: { customer: true },
    });
    if (!session) throw AppError.notFound('Assistance session not found');

    const { sosService } = await import('../sos/sos.service');
    const result = await sosService.trigger({
      userId: session.customer.userId,
      userType: 'CUSTOMER',
      customerId: session.customerId,
      pilotId: session.pilotId ?? undefined,
      activeRideId: session.rideId,
      assistanceSessionId: sessionId,
      incidentType: 'ASSISTANCE_ESCALATION',
      notes: notes ?? 'Escalated from live safety assistance',
      source: 'safety-assistance-escalation',
      idempotencyKey: `assist-escalate:${sessionId}`,
    });

    await prisma.safetyAssistanceSession.update({
      where: { id: sessionId },
      data: { status: SafetyAssistanceStatus.ESCALATED },
    });

    await prisma.safetyAssistanceEvent.create({
      data: {
        sessionId,
        eventType: 'ESCALATED_TO_SOS',
        actorId: actorUserId,
        eventMetadata: { incidentId: result.incident.id },
      },
    });

    await prisma.safetyEvent.create({
      data: {
        rideId: session.rideId,
        type: 'SAFETY_ASSISTANCE_ESCALATED',
        payload: { sessionId, incidentId: result.incident.id },
      },
    });

    this.emitSessionUpdate(session.customerId, sessionId, session.assignedOperatorId);

    return {
      session: await this.getSession(sessionId, { adminId: 'admin' }),
      incident: result.incident,
    };
  }

  async handleCallWebhook(headers: Record<string, string | string[] | undefined>, body: unknown) {
    const provider = getSafetyCallProvider();
    const result = await provider.handleWebhook(headers, body);

    const existingEvent = result.rawEventId
      ? await prisma.webhookEvent.findUnique({
          where: {
            provider_eventId: { provider: provider.name, eventId: result.rawEventId },
          },
        })
      : null;
    if (existingEvent?.processedAt) {
      return { idempotent: true };
    }

    if (result.rawEventId) {
      await prisma.webhookEvent.upsert({
        where: {
          provider_eventId: { provider: provider.name, eventId: result.rawEventId },
        },
        create: {
          provider: provider.name,
          eventId: result.rawEventId,
          eventType: result.status,
          payload: body as object,
        },
        update: {},
      });
    }

    const call = await prisma.safetyCall.findFirst({
      where: { providerCallId: result.providerCallId },
      include: { session: true },
    });
    if (!call) {
      logger.warn({ providerCallId: result.providerCallId }, 'Webhook for unknown safety call');
      return { ignored: true };
    }

    const statusMap: Record<string, SafetyCallStatus> = {
      PENDING: SafetyCallStatus.PENDING,
      RINGING: SafetyCallStatus.RINGING,
      CONNECTED: SafetyCallStatus.CONNECTED,
      ENDED: SafetyCallStatus.ENDED,
      FAILED: SafetyCallStatus.FAILED,
      BUSY: SafetyCallStatus.BUSY,
      NO_ANSWER: SafetyCallStatus.NO_ANSWER,
    };

    await prisma.$transaction(async (tx) => {
      await tx.safetyCall.update({
        where: { id: call.id },
        data: {
          status: statusMap[result.status] ?? SafetyCallStatus.PENDING,
          connectedAt:
            result.status === 'CONNECTED' ? (call.connectedAt ?? new Date()) : call.connectedAt,
          endedAt: ['ENDED', 'FAILED', 'BUSY', 'NO_ANSWER'].includes(result.status)
            ? new Date()
            : call.endedAt,
          durationSeconds: result.durationSeconds ?? call.durationSeconds,
          failureReason: result.failureReason ?? call.failureReason,
        },
      });

      if (result.status === 'CONNECTED') {
        await tx.safetyAssistanceSession.update({
          where: { id: call.sessionId },
          data: {
            status: SafetyAssistanceStatus.CONNECTED,
            callConnectedAt: call.session.callConnectedAt ?? new Date(),
          },
        });
      } else if (['ENDED'].includes(result.status)) {
        await tx.safetyAssistanceSession.update({
          where: { id: call.sessionId },
          data: {
            status:
              call.session.status === SafetyAssistanceStatus.ESCALATED
                ? SafetyAssistanceStatus.ESCALATED
                : SafetyAssistanceStatus.MONITORING,
            callEndedAt: new Date(),
          },
        });
      } else if (['FAILED', 'BUSY', 'NO_ANSWER'].includes(result.status)) {
        await tx.safetyAssistanceSession.update({
          where: { id: call.sessionId },
          data: { status: SafetyAssistanceStatus.FAILED },
        });
      }

      await tx.safetyAssistanceEvent.create({
        data: {
          sessionId: call.sessionId,
          eventType: `CALL_${result.status}`,
          eventMetadata: { ...result },
        },
      });

      if (result.rawEventId) {
        await tx.webhookEvent.update({
          where: {
            provider_eventId: { provider: provider.name, eventId: result.rawEventId },
          },
          data: { processedAt: new Date() },
        });
      }
    });

    this.emitSessionUpdate(call.session.customerId, call.sessionId, call.session.assignedOperatorId);
    getSocketGateway()?.emitToAdmin('admin:safety:call', {
      sessionId: call.sessionId,
      status: result.status,
      providerCallId: result.providerCallId,
    });

    return { ok: true };
  }

  async getPilotLocationForSession(sessionId: string, actorUserId: string) {
    const session = await prisma.safetyAssistanceSession.findUnique({ where: { id: sessionId } });
    if (!session) throw AppError.notFound('Assistance session not found');
    if (!ACTIVE_ASSISTANCE_STATUSES.includes(session.status)) {
      throw AppError.badRequest('Session is not active');
    }
    if (!session.pilotId) throw AppError.notFound('No pilot assigned to this ride');

    const operator = await prisma.safetyOperator.findUnique({ where: { userId: actorUserId } });
    const user = await prisma.user.findUnique({ where: { id: actorUserId } });
    const isAdmin = user?.userType === UserType.ADMIN;
    const isAssignedOperator = operator?.id === session.assignedOperatorId;
    if (!isAdmin && !isAssignedOperator) {
      throw AppError.forbidden('Not authorized to view this pilot location');
    }

    await prisma.auditLog.create({
      data: {
        actorId: actorUserId,
        action: 'safety_assistance.pilot_location.read',
        entityType: 'SafetyAssistanceSession',
        entityId: sessionId,
        metadata: { pilotId: session.pilotId },
      },
    });

    const location = await prisma.pilotLocation.findUnique({ where: { pilotId: session.pilotId } });
    if (!location) {
      return { pilotId: session.pilotId, location: null, stale: true };
    }

    const ageMs = Date.now() - location.recordedAt.getTime();
    const stale = ageMs > env().LOCATION_STALE_SECONDS * 1000;

    return {
      pilotId: session.pilotId,
      stale,
      lastUpdatedAt: location.recordedAt.toISOString(),
      location: {
        latitude: Number(location.latitude),
        longitude: Number(location.longitude),
        accuracy: location.accuracyM != null ? Number(location.accuracyM) : null,
        heading: location.heading != null ? Number(location.heading) : null,
        speed: location.speedMps != null ? Number(location.speedMps) : null,
        timestamp: location.recordedAt.toISOString(),
      },
    };
  }

  async listOperators() {
    const ops = await prisma.safetyOperator.findMany({ orderBy: { displayName: 'asc' } });
    return ops.map(toOperatorDto);
  }

  async upsertOperator(input: {
    userId: string;
    displayName: string;
    phone: string;
    avatarUrl?: string;
    isAvailable?: boolean;
  }) {
    const user = await prisma.user.findUnique({ where: { id: input.userId } });
    if (!user || user.userType !== UserType.ADMIN) {
      throw AppError.badRequest('Safety operators must be linked to an ADMIN user');
    }

    const op = await prisma.safetyOperator.upsert({
      where: { userId: input.userId },
      create: {
        userId: input.userId,
        displayName: input.displayName,
        phone: input.phone,
        avatarUrl: input.avatarUrl,
        isAvailable: input.isAvailable ?? false,
        operatorStatus: input.isAvailable
          ? SafetyOperatorStatus.AVAILABLE
          : SafetyOperatorStatus.OFFLINE,
      },
      update: {
        displayName: input.displayName,
        phone: input.phone,
        avatarUrl: input.avatarUrl,
        ...(input.isAvailable !== undefined
          ? {
              isAvailable: input.isAvailable,
              operatorStatus: input.isAvailable
                ? SafetyOperatorStatus.AVAILABLE
                : SafetyOperatorStatus.OFFLINE,
            }
          : {}),
      },
    });
    return toOperatorDto(op);
  }

  async updateOperator(
    operatorId: string,
    patch: { isAvailable?: boolean; operatorStatus?: SafetyOperatorStatus; displayName?: string; phone?: string },
  ) {
    const op = await prisma.safetyOperator.update({
      where: { id: operatorId },
      data: {
        ...patch,
        ...(patch.isAvailable === true
          ? { operatorStatus: SafetyOperatorStatus.AVAILABLE }
          : patch.isAvailable === false
            ? { operatorStatus: SafetyOperatorStatus.OFFLINE }
            : {}),
      },
    });
    return toOperatorDto(op);
  }

  async getDashboardStats() {
    const [
      activeSessions,
      waiting,
      availableOps,
      busyOps,
      connectedCalls,
      escalated,
    ] = await Promise.all([
      prisma.safetyAssistanceSession.count({
        where: { status: { in: ACTIVE_ASSISTANCE_STATUSES } },
      }),
      prisma.safetyAssistanceSession.count({
        where: { status: { in: [SafetyAssistanceStatus.REQUESTED, SafetyAssistanceStatus.QUEUED] } },
      }),
      prisma.safetyOperator.count({
        where: { isAvailable: true, operatorStatus: SafetyOperatorStatus.AVAILABLE },
      }),
      prisma.safetyOperator.count({
        where: { operatorStatus: SafetyOperatorStatus.BUSY },
      }),
      prisma.safetyAssistanceSession.count({
        where: {
          status: {
            in: [SafetyAssistanceStatus.CONNECTED, SafetyAssistanceStatus.CALL_INITIATED],
          },
        },
      }),
      prisma.safetyAssistanceSession.count({
        where: { status: SafetyAssistanceStatus.ESCALATED },
      }),
    ]);

    return {
      activeSessions,
      waitingRequests: waiting,
      operatorsAvailable: availableOps,
      operatorsBusy: busyOps,
      connectedCalls,
      activeMonitoredRides: activeSessions,
      escalatedIncidents: escalated,
      voiceProvider: getSafetyCallProvider().name,
      voiceProductionReady: getSafetyCallProvider().isProductionReady,
    };
  }

  private emitSessionUpdate(
    customerId: string,
    sessionId: string,
    operatorId: string | null | undefined,
  ) {
    const gateway = getSocketGateway();
    gateway?.emitToCustomer(customerId, 'safety:session', { sessionId });
    gateway?.emitToAdmin('admin:safety:session', { sessionId });
    if (operatorId) {
      gateway?.emitToRoom(`safety-operator:${operatorId}`, 'admin:safety:session', { sessionId });
    }
  }
}

export const safetyAssistanceService = new SafetyAssistanceService();

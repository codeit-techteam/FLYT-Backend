import {
  ExperienceMode,
  Gender,
  Prisma,
  SafetyAssistanceClosedReason,
  SafetyAssistancePriority,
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
import { sessionInclude, toSessionDto } from './safety-assistance.mapper';
import { operatorWorkforceService } from './operator-workforce';
import {
  ACTIVE_ASSISTANCE_STATUSES,
  ELIGIBLE_RIDE_STATUSES,
  HISTORY_ASSISTANCE_STATUSES,
  PRIORITY_RANK,
  type SafetyAssistanceEventDto,
  type SafetyAssistanceStatsDto,
  type UpsertSafetyOperatorInput,
  type VoiceProviderHealthDto,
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
          // She Mode HELP is high priority by policy; SOS escalation raises to CRITICAL.
          priority: SafetyAssistancePriority.HIGH,
          requestReason: 'SHE_MODE_HELP',
        },
      });

      await tx.safetyAssistanceEvent.create({
        data: {
          sessionId: created.id,
          eventType: 'REQUESTED',
          actorId: customer.userId,
          eventMetadata: {
            rideId,
            mode: ride.mode,
            priority: SafetyAssistancePriority.HIGH,
          },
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
      if (session.assignedOperatorId) {
        return session;
      }

      const now = new Date();
      // Eligible: AVAILABLE + assistance permission + within shift + not at capacity
      const candidates = await tx.safetyOperator.findMany({
        where: {
          isAvailable: true,
          operatorStatus: SafetyOperatorStatus.AVAILABLE,
          canHandleAssistance: true,
          OR: [{ shiftStartsAt: null }, { shiftStartsAt: { lte: now } }],
          AND: [{ OR: [{ shiftEndsAt: null }, { shiftEndsAt: { gte: now } }] }],
        },
        orderBy: { updatedAt: 'asc' },
        take: 15,
      });

      for (const candidate of candidates) {
        const activeCount = await tx.safetyAssistanceSession.count({
          where: {
            assignedOperatorId: candidate.id,
            status: { in: ACTIVE_ASSISTANCE_STATUSES },
          },
        });
        const max = Math.max(1, candidate.maxConcurrentSessions);
        if (activeCount >= max) continue;

        // Atomic claim: still AVAILABLE and under capacity (activeSessionId free when max=1)
        const claimed = await tx.safetyOperator.updateMany({
          where: {
            id: candidate.id,
            isAvailable: true,
            operatorStatus: SafetyOperatorStatus.AVAILABLE,
            ...(max <= 1 ? { activeSessionId: null } : {}),
          },
          data: {
            operatorStatus: SafetyOperatorStatus.BUSY,
            isAvailable: false,
            activeSessionId: sessionId,
            lastActiveAt: now,
          },
        });

        if (claimed.count === 0) continue;

        const updated = await tx.safetyAssistanceSession.update({
          where: { id: sessionId },
          data: {
            assignedOperatorId: candidate.id,
            status: SafetyAssistanceStatus.ASSIGNED,
            assignedAt: now,
          },
        });

        await tx.safetyAssistanceEvent.create({
          data: {
            sessionId,
            eventType: 'ASSIGNED',
            actorId: candidate.userId,
            eventMetadata: {
              operatorId: candidate.id,
              activeCountBefore: activeCount,
              maxConcurrentSessions: max,
            },
          },
        });

        getSocketGateway()?.emitToAdmin('admin:safety:operator', {
          operatorId: candidate.id,
          action: 'assigned',
          status: SafetyOperatorStatus.BUSY,
          sessionId,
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

  async listSessions(filters?: {
    status?: SafetyAssistanceStatus;
    priority?: SafetyAssistancePriority;
    operatorId?: string;
    q?: string;
    activeOnly?: boolean;
    historyOnly?: boolean;
    limit?: number;
    offset?: number;
  }) {
    // Keep queue fresh: reclaim stale ASSIGNED sessions that never started a call.
    await this.sweepStaleAssignments().catch((error) => {
      logger.warn({ error }, 'Assistance assignment sweep failed');
    });

    const where: Prisma.SafetyAssistanceSessionWhereInput = {};
    if (filters?.status) {
      where.status = filters.status;
    } else if (filters?.activeOnly) {
      where.status = { in: ACTIVE_ASSISTANCE_STATUSES };
    } else if (filters?.historyOnly) {
      where.status = { in: HISTORY_ASSISTANCE_STATUSES };
    }
    if (filters?.priority) where.priority = filters.priority;
    if (filters?.operatorId) where.assignedOperatorId = filters.operatorId;

    if (filters?.q?.trim()) {
      const q = filters.q.trim();
      const uuidLike =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(q);
      where.OR = [
        ...(uuidLike ? [{ id: q }, { rideId: q }, { assignedOperatorId: q }] : []),
        { ride: { rideNumber: { contains: q, mode: 'insensitive' } } },
        { customer: { firstName: { contains: q, mode: 'insensitive' } } },
        { customer: { lastName: { contains: q, mode: 'insensitive' } } },
        { customer: { user: { phone: { contains: q } } } },
        { assignedOperator: { displayName: { contains: q, mode: 'insensitive' } } },
        { pilot: { firstName: { contains: q, mode: 'insensitive' } } },
        { pilot: { lastName: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const sessions = await prisma.safetyAssistanceSession.findMany({
      where,
      include: sessionInclude,
      orderBy: [{ requestedAt: 'desc' }],
      take: filters?.limit ?? 50,
      skip: filters?.offset ?? 0,
    });

    const mapped = sessions.map((s) => toSessionDto(s, { includeSensitive: true }));
    // Priority-first for active queue; history stays newest-first.
    if (filters?.activeOnly || (!filters?.historyOnly && !filters?.status)) {
      mapped.sort((a, b) => {
        const pr = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
        if (pr !== 0) return pr;
        return new Date(a.requestedAt).getTime() - new Date(b.requestedAt).getTime();
      });
    }
    return mapped;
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
    resolutionNotes?: string,
  ) {
    if (!resolutionNotes?.trim()) {
      throw AppError.badRequest('Resolution reason is required to close an assistance session');
    }
    return this.closeSession(
      sessionId,
      reason,
      SafetyAssistanceStatus.COMPLETED,
      actorUserId,
      resolutionNotes.trim(),
    );
  }

  async closeSession(
    sessionId: string,
    closedReason: SafetyAssistanceClosedReason,
    status: SafetyAssistanceStatus = SafetyAssistanceStatus.COMPLETED,
    actorUserId?: string,
    resolutionNotes?: string,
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
          ...(resolutionNotes ? { resolutionNotes } : {}),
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
            lastActiveAt: new Date(),
          },
        });
      }

      await tx.safetyAssistanceEvent.create({
        data: {
          sessionId,
          eventType: 'SESSION_CLOSED',
          actorId: actorUserId,
          eventMetadata: { closedReason, status, resolutionNotes: resolutionNotes ?? null },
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
    // Priority-aware dequeue: CRITICAL first, then oldest within priority band.
    const queued = await prisma.safetyAssistanceSession.findMany({
      where: { status: SafetyAssistanceStatus.QUEUED },
      orderBy: { requestedAt: 'asc' },
      take: 40,
    });
    if (queued.length === 0) return;

    queued.sort((a, b) => {
      const rank = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (rank !== 0) return rank;
      return a.requestedAt.getTime() - b.requestedAt.getTime();
    });

    const next = queued[0]!;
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

    if (
      operator.operatorStatus === SafetyOperatorStatus.SUSPENDED ||
      operator.operatorStatus === SafetyOperatorStatus.INACTIVE ||
      operator.operatorStatus === SafetyOperatorStatus.TRAINING ||
      operator.operatorStatus === SafetyOperatorStatus.ON_BREAK
    ) {
      throw AppError.forbidden(`Operator cannot accept sessions while ${operator.operatorStatus}`);
    }
    if (!operator.canHandleAssistance) {
      throw AppError.forbidden('Operator lacks assistance permission');
    }

    const session = await prisma.$transaction(async (tx) => {
      const current = await tx.safetyAssistanceSession.findUnique({ where: { id: sessionId } });
      if (!current) throw AppError.notFound('Assistance session not found');

      // Already assigned to this operator — idempotent accept.
      if (
        current.assignedOperatorId === operator.id &&
        current.status !== SafetyAssistanceStatus.REQUESTED &&
        current.status !== SafetyAssistanceStatus.QUEUED
      ) {
        return current;
      }

      const activeCount = await tx.safetyAssistanceSession.count({
        where: {
          assignedOperatorId: operator.id,
          status: { in: ACTIVE_ASSISTANCE_STATUSES },
        },
      });
      const max = Math.max(1, operator.maxConcurrentSessions);
      if (activeCount >= max && operator.activeSessionId !== sessionId) {
        throw AppError.conflict('Operator already has an active session', 'OPERATOR_AT_CAPACITY');
      }

      // Atomic claim — prevents two operators accepting the same waiting request.
      const claimed = await tx.safetyAssistanceSession.updateMany({
        where: {
          id: sessionId,
          status: {
            in: [SafetyAssistanceStatus.REQUESTED, SafetyAssistanceStatus.QUEUED],
          },
          assignedOperatorId: null,
        },
        data: {
          assignedOperatorId: operator.id,
          status: SafetyAssistanceStatus.ASSIGNED,
          assignedAt: new Date(),
        },
      });

      if (claimed.count === 0) {
        throw AppError.conflict('Session already assigned', 'DUPLICATE_ASSIGNMENT');
      }

      const operatorClaimed = await tx.safetyOperator.updateMany({
        where: {
          id: operator.id,
          OR: [{ activeSessionId: null }, { activeSessionId: sessionId }],
        },
        data: {
          activeSessionId: sessionId,
          isAvailable: false,
          operatorStatus: SafetyOperatorStatus.BUSY,
          lastActiveAt: new Date(),
        },
      });

      if (operatorClaimed.count === 0) {
        throw AppError.conflict('Operator already has an active session', 'OPERATOR_AT_CAPACITY');
      }

      const updated = await tx.safetyAssistanceSession.findUniqueOrThrow({
        where: { id: sessionId },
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
    getSocketGateway()?.emitToAdmin('admin:safety:request', {
      sessionId,
      status: 'ASSIGNED',
      operatorId: operator.id,
    });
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

  async addNote(
    sessionId: string,
    note: string,
    actorUserId: string,
    noteType: import('./safety-assistance.types').SafetyAssistanceNoteType = 'GENERAL',
  ) {
    const { addInvestigationNote } = await import('./safety-assistance-history');
    const detail = await addInvestigationNote(sessionId, note, actorUserId, noteType);
    return detail.session;
  }

  async listHistory(filters: import('./safety-assistance.types').SafetyAssistanceHistoryFilters) {
    const { listAssistanceHistory } = await import('./safety-assistance-history');
    return listAssistanceHistory(filters);
  }

  async getHistoryStats(filters: import('./safety-assistance.types').SafetyAssistanceHistoryFilters) {
    const { getAssistanceHistoryStats } = await import('./safety-assistance-history');
    return getAssistanceHistoryStats(filters);
  }

  async getInvestigation(sessionId: string) {
    const { getInvestigationDetail } = await import('./safety-assistance-history');
    return getInvestigationDetail(sessionId);
  }

  async exportHistory(
    filters: import('./safety-assistance.types').SafetyAssistanceHistoryFilters,
    actorUserId?: string,
  ) {
    const { exportAssistanceHistoryCsv } = await import('./safety-assistance-history');
    return exportAssistanceHistoryCsv(filters, actorUserId);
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
      data: {
        status: SafetyAssistanceStatus.ESCALATED,
        priority: SafetyAssistancePriority.CRITICAL,
      },
    });

    await prisma.safetyAssistanceEvent.create({
      data: {
        sessionId,
        eventType: 'ESCALATED_TO_SOS',
        actorId: actorUserId,
        eventMetadata: {
          incidentId: result.incident.id,
          priority: SafetyAssistancePriority.CRITICAL,
        },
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

    const payload = {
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

    getSocketGateway()?.emitToAdmin('admin:safety:pilot', {
      sessionId,
      ...payload,
    });

    return payload;
  }

  /** Ride pickup/drop + optional last known pilot pin for the assistance map workspace. */
  async getSessionMapContext(sessionId: string, actorUserId: string) {
    const session = await prisma.safetyAssistanceSession.findUnique({
      where: { id: sessionId },
      include: { ride: true },
    });
    if (!session) throw AppError.notFound('Assistance session not found');

    const user = await prisma.user.findUnique({ where: { id: actorUserId } });
    if (user?.userType !== UserType.ADMIN) throw AppError.forbidden();

    let pilotLocation: Awaited<ReturnType<SafetyAssistanceService['getPilotLocationForSession']>> | null =
      null;
    if (session.pilotId && ACTIVE_ASSISTANCE_STATUSES.includes(session.status)) {
      try {
        pilotLocation = await this.getPilotLocationForSession(sessionId, actorUserId);
      } catch {
        pilotLocation = null;
      }
    }

    return {
      sessionId,
      ride: {
        pickup: {
          latitude: Number(session.ride.pickupLat),
          longitude: Number(session.ride.pickupLng),
          address: session.ride.pickupAddress,
        },
        drop: {
          latitude: Number(session.ride.dropLat),
          longitude: Number(session.ride.dropLng),
          address: session.ride.dropAddress,
        },
      },
      /** Customer phone GPS is not streamed on assistance sessions yet — pickup is the known point. */
      customerLocation: {
        source: 'ride_pickup' as const,
        latitude: Number(session.ride.pickupLat),
        longitude: Number(session.ride.pickupLng),
        stale: true,
        note: 'Customer live GPS is not available on assistance sessions; showing ride pickup.',
      },
      pilotLocation,
    };
  }

  /** Flat list for Live Assistance reassignment pickers (backward compatible). */
  async listOperators() {
    const result = await operatorWorkforceService.listOperators({ limit: 200, offset: 0 });
    return result.operators;
  }

  async listOperatorsPaged(query: Parameters<typeof operatorWorkforceService.listOperators>[0]) {
    return operatorWorkforceService.listOperators(query);
  }

  async upsertOperator(input: UpsertSafetyOperatorInput, actorId?: string, ipAddress?: string) {
    return operatorWorkforceService.createOperator(input, actorId, ipAddress);
  }

  async updateOperator(
    operatorId: string,
    patch: {
      isAvailable?: boolean;
      operatorStatus?: SafetyOperatorStatus;
      displayName?: string;
      phone?: string;
      maxConcurrentSessions?: number;
      city?: string | null;
      shift?: UpsertSafetyOperatorInput['shift'];
      department?: string | null;
      email?: string | null;
      supervisorOverride?: boolean;
      reason?: string;
    },
    actorId?: string,
    ipAddress?: string,
  ) {
    if (patch.operatorStatus) {
      return operatorWorkforceService.updateStatus(
        operatorId,
        {
          operatorStatus: patch.operatorStatus,
          reason: patch.reason,
          supervisorOverride: patch.supervisorOverride,
        },
        actorId,
        ipAddress,
      );
    }
    if (patch.isAvailable !== undefined && Object.keys(patch).every((k) =>
      ['isAvailable', 'supervisorOverride', 'reason'].includes(k),
    )) {
      return operatorWorkforceService.setAvailability(
        operatorId,
        patch.isAvailable,
        actorId,
        ipAddress,
        { allowWhileBusy: patch.supervisorOverride, reason: patch.reason },
      );
    }
    return operatorWorkforceService.updateProfile(operatorId, patch, actorId, ipAddress);
  }

  async getDashboardStats(): Promise<SafetyAssistanceStatsDto> {
    const warnSeconds = env().SAFETY_ASSISTANCE_SLA_WARN_SECONDS;
    const alertSeconds = env().SAFETY_ASSISTANCE_SLA_ALERT_SECONDS;
    const supervisorSeconds = env().SAFETY_ASSISTANCE_SLA_SUPERVISOR_SECONDS;
    const provider = getSafetyCallProvider();

    const [
      activeSessions,
      waiting,
      availableOps,
      busyOps,
      connectedCalls,
      escalated,
      waitingRows,
      criticalWaiting,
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
      prisma.safetyAssistanceSession.findMany({
        where: {
          status: { in: [SafetyAssistanceStatus.REQUESTED, SafetyAssistanceStatus.QUEUED] },
        },
        select: { requestedAt: true },
      }),
      prisma.safetyAssistanceSession.count({
        where: {
          status: { in: [SafetyAssistanceStatus.REQUESTED, SafetyAssistanceStatus.QUEUED] },
          priority: SafetyAssistancePriority.CRITICAL,
        },
      }),
    ]);

    const waits = waitingRows.map((row) =>
      Math.max(0, Math.floor((Date.now() - row.requestedAt.getTime()) / 1000)),
    );
    const avgWaitSeconds =
      waits.length > 0 ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length) : null;
    const longestWaitSeconds = waits.length > 0 ? Math.max(...waits) : null;
    const overdueWaiting = waits.filter((w) => w >= warnSeconds).length;

    return {
      activeSessions,
      waitingRequests: waiting,
      operatorsAvailable: availableOps,
      operatorsBusy: busyOps,
      connectedCalls,
      activeMonitoredRides: activeSessions,
      escalatedIncidents: escalated,
      criticalWaiting,
      overdueWaiting,
      avgWaitSeconds,
      longestWaitSeconds,
      voiceProvider: provider.name,
      voiceProductionReady: provider.isProductionReady,
      voiceEnvironment: provider.isProductionReady
        ? 'production'
        : provider.name === 'development'
          ? 'development'
          : 'sandbox',
      sla: {
        warnSeconds,
        alertSeconds,
        supervisorSeconds,
      },
    };
  }

  async getTimeline(sessionId: string): Promise<SafetyAssistanceEventDto[]> {
    const session = await prisma.safetyAssistanceSession.findUnique({
      where: { id: sessionId },
      select: { id: true },
    });
    if (!session) throw AppError.notFound('Assistance session not found');

    const events = await prisma.safetyAssistanceEvent.findMany({
      where: { sessionId },
      orderBy: { createdAt: 'asc' },
    });

    return events.map((e) => ({
      id: e.id,
      sessionId: e.sessionId,
      eventType: e.eventType,
      actorId: e.actorId,
      eventMetadata: e.eventMetadata,
      createdAt: e.createdAt.toISOString(),
    }));
  }

  getProviderHealth(): VoiceProviderHealthDto {
    const provider = getSafetyCallProvider();
    const productionReady = provider.isProductionReady;
    const environment = productionReady
      ? 'production'
      : provider.name === 'development'
        ? 'development'
        : 'sandbox';

    return {
      provider: provider.name,
      environment,
      operational: productionReady,
      productionReady,
      message: productionReady
        ? 'Voice calling is configured for production.'
        : 'Voice calling is not configured for production.',
      checkedAt: new Date().toISOString(),
      lastFailure: null,
    };
  }

  async updatePriority(
    sessionId: string,
    priority: SafetyAssistancePriority,
    actorUserId: string,
  ) {
    const session = await prisma.safetyAssistanceSession.findUnique({ where: { id: sessionId } });
    if (!session) throw AppError.notFound('Assistance session not found');

    if (
      session.priority === SafetyAssistancePriority.CRITICAL &&
      priority !== SafetyAssistancePriority.CRITICAL
    ) {
      // Downgrading CRITICAL requires an explicit audit — still allowed for admins, but logged.
      await prisma.auditLog.create({
        data: {
          actorId: actorUserId,
          action: 'safety_assistance.priority.downgrade_critical',
          entityType: 'SafetyAssistanceSession',
          entityId: sessionId,
          metadata: { from: session.priority, to: priority },
        },
      });
    }

    await prisma.safetyAssistanceSession.update({
      where: { id: sessionId },
      data: { priority },
    });

    await prisma.safetyAssistanceEvent.create({
      data: {
        sessionId,
        eventType: 'PRIORITY_CHANGED',
        actorId: actorUserId,
        eventMetadata: { from: session.priority, to: priority },
      },
    });

    this.emitSessionUpdate(session.customerId, sessionId, session.assignedOperatorId);
    return this.getSession(sessionId, { adminId: 'admin' });
  }

  /**
   * Re-queue ASSIGNED sessions that never initiated a call within the configured timeout.
   * Frees the operator so the queue can progress.
   */
  async sweepStaleAssignments() {
    const timeoutSeconds = env().SAFETY_OPERATOR_ASSIGNMENT_TIMEOUT_SECONDS;
    const cutoff = new Date(Date.now() - timeoutSeconds * 1000);

    const stale = await prisma.safetyAssistanceSession.findMany({
      where: {
        status: SafetyAssistanceStatus.ASSIGNED,
        callInitiatedAt: null,
        assignedAt: { lt: cutoff },
      },
      take: 20,
    });

    for (const session of stale) {
      await prisma.$transaction(async (tx) => {
        if (session.assignedOperatorId) {
          await tx.safetyOperator.updateMany({
            where: { id: session.assignedOperatorId, activeSessionId: session.id },
            data: {
              activeSessionId: null,
              isAvailable: true,
              operatorStatus: SafetyOperatorStatus.AVAILABLE,
            },
          });
        }

        await tx.safetyAssistanceSession.update({
          where: { id: session.id },
          data: {
            assignedOperatorId: null,
            assignedAt: null,
            status: SafetyAssistanceStatus.QUEUED,
          },
        });

        await tx.safetyAssistanceEvent.create({
          data: {
            sessionId: session.id,
            eventType: 'ASSIGNMENT_TIMEOUT',
            eventMetadata: { timeoutSeconds, previousOperatorId: session.assignedOperatorId },
          },
        });
      });

      this.emitSessionUpdate(session.customerId, session.id, null);
      getSocketGateway()?.emitToAdmin('admin:safety:request', {
        sessionId: session.id,
        status: 'QUEUED',
        reason: 'ASSIGNMENT_TIMEOUT',
      });
    }

    return { swept: stale.length };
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

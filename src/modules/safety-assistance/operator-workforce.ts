/**
 * Safety Operator workforce management — status lifecycle, capacity, shifts,
 * performance aggregation, and immutable audit events.
 * Extends SafetyOperator without duplicating Live Assistance assignment core.
 */
import {
  Prisma,
  SafetyAssistanceStatus,
  SafetyOperatorEmploymentType,
  SafetyOperatorShift,
  SafetyOperatorStatus,
  UserType,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';
import { getSocketGateway } from '../../config/socket';
import { ACTIVE_ASSISTANCE_STATUSES } from './safety-assistance.types';
import type {
  SafetyOperatorAuditEventDto,
  SafetyOperatorDetailDto,
  SafetyOperatorDto,
  SafetyOperatorListQuery,
  SafetyOperatorListResult,
  SafetyOperatorPerformanceDto,
  SafetyOperatorWorkforceStatsDto,
  UpsertSafetyOperatorInput,
  UpdateSafetyOperatorStatusInput,
} from './safety-assistance.types';

/** Statuses that may receive new Live Assistance assignments. */
export const ASSIGNABLE_OPERATOR_STATUSES: SafetyOperatorStatus[] = [
  SafetyOperatorStatus.AVAILABLE,
];

/** Statuses that block new assignments. */
export const BLOCKED_OPERATOR_STATUSES: SafetyOperatorStatus[] = [
  SafetyOperatorStatus.OFFLINE,
  SafetyOperatorStatus.ON_BREAK,
  SafetyOperatorStatus.TRAINING,
  SafetyOperatorStatus.SUSPENDED,
  SafetyOperatorStatus.INACTIVE,
  SafetyOperatorStatus.BUSY,
];

const VALID_STATUS_TRANSITIONS: Record<SafetyOperatorStatus, SafetyOperatorStatus[]> = {
  [SafetyOperatorStatus.OFFLINE]: [
    SafetyOperatorStatus.AVAILABLE,
    SafetyOperatorStatus.ON_BREAK,
    SafetyOperatorStatus.TRAINING,
    SafetyOperatorStatus.SUSPENDED,
    SafetyOperatorStatus.INACTIVE,
  ],
  [SafetyOperatorStatus.AVAILABLE]: [
    SafetyOperatorStatus.BUSY,
    SafetyOperatorStatus.OFFLINE,
    SafetyOperatorStatus.ON_BREAK,
    SafetyOperatorStatus.TRAINING,
    SafetyOperatorStatus.SUSPENDED,
    SafetyOperatorStatus.INACTIVE,
  ],
  [SafetyOperatorStatus.BUSY]: [
    SafetyOperatorStatus.AVAILABLE,
    SafetyOperatorStatus.OFFLINE,
    SafetyOperatorStatus.ON_BREAK,
    SafetyOperatorStatus.SUSPENDED,
  ],
  [SafetyOperatorStatus.ON_BREAK]: [
    SafetyOperatorStatus.AVAILABLE,
    SafetyOperatorStatus.OFFLINE,
    SafetyOperatorStatus.TRAINING,
    SafetyOperatorStatus.SUSPENDED,
    SafetyOperatorStatus.INACTIVE,
  ],
  [SafetyOperatorStatus.TRAINING]: [
    SafetyOperatorStatus.AVAILABLE,
    SafetyOperatorStatus.OFFLINE,
    SafetyOperatorStatus.SUSPENDED,
    SafetyOperatorStatus.INACTIVE,
  ],
  [SafetyOperatorStatus.SUSPENDED]: [
    SafetyOperatorStatus.OFFLINE,
    SafetyOperatorStatus.INACTIVE,
    SafetyOperatorStatus.AVAILABLE,
  ],
  [SafetyOperatorStatus.INACTIVE]: [
    SafetyOperatorStatus.OFFLINE,
    SafetyOperatorStatus.AVAILABLE,
  ],
};

function generateOperatorCode(id: string): string {
  return `OP-${id.replace(/-/g, '').slice(0, 6).toUpperCase()}`;
}

function isWithinShiftWindow(
  now: Date,
  shiftStartsAt: Date | null | undefined,
  shiftEndsAt: Date | null | undefined,
): boolean {
  if (!shiftStartsAt && !shiftEndsAt) return true;
  if (shiftStartsAt && now < shiftStartsAt) return false;
  if (shiftEndsAt && now > shiftEndsAt) return false;
  return true;
}

export function toOperatorDto(
  op: {
    id: string;
    userId: string;
    operatorCode?: string | null;
    displayName: string;
    phone: string;
    alternatePhone?: string | null;
    email?: string | null;
    avatarUrl: string | null;
    city?: string | null;
    department?: string | null;
    roleTitle?: string | null;
    team?: string | null;
    shift?: SafetyOperatorShift | null;
    employmentType?: SafetyOperatorEmploymentType | null;
    joiningDate?: Date | null;
    operatorStatus: SafetyOperatorStatus;
    isAvailable: boolean;
    maxConcurrentSessions: number;
    activeSessionId: string | null;
    lastActiveAt: Date | null;
    shiftStartsAt?: Date | null;
    shiftEndsAt?: Date | null;
    suspendedAt?: Date | null;
    suspendedUntil?: Date | null;
    suspensionReason?: string | null;
    canHandleAssistance?: boolean;
    canHandleSos?: boolean;
    canEscalateIncidents?: boolean;
    isSupervisor?: boolean;
    supervisorId?: string | null;
    createdAt?: Date;
    updatedAt?: Date;
  },
  extras?: {
    activeSessionCount?: number;
    sessionsToday?: number;
    avgResponseSeconds?: number | null;
    performanceScore?: number | null;
  },
): SafetyOperatorDto {
  const activeSessionCount = extras?.activeSessionCount ?? (op.activeSessionId ? 1 : 0);
  const capacity = Math.max(1, op.maxConcurrentSessions);
  return {
    id: op.id,
    userId: op.userId,
    operatorCode: op.operatorCode ?? generateOperatorCode(op.id),
    displayName: op.displayName,
    phone: op.phone,
    alternatePhone: op.alternatePhone ?? null,
    email: op.email ?? null,
    avatarUrl: op.avatarUrl,
    city: op.city ?? null,
    department: op.department ?? null,
    roleTitle: op.roleTitle ?? null,
    team: op.team ?? null,
    shift: op.shift ?? null,
    employmentType: op.employmentType ?? null,
    joiningDate: op.joiningDate?.toISOString().slice(0, 10) ?? null,
    operatorStatus: op.operatorStatus,
    isAvailable: op.isAvailable,
    maxConcurrentSessions: capacity,
    activeSessionCount,
    remainingCapacity: Math.max(0, capacity - activeSessionCount),
    activeSessionId: op.activeSessionId,
    lastActiveAt: op.lastActiveAt?.toISOString() ?? null,
    shiftStartsAt: op.shiftStartsAt?.toISOString() ?? null,
    shiftEndsAt: op.shiftEndsAt?.toISOString() ?? null,
    suspendedAt: op.suspendedAt?.toISOString() ?? null,
    suspendedUntil: op.suspendedUntil?.toISOString() ?? null,
    suspensionReason: op.suspensionReason ?? null,
    canHandleAssistance: op.canHandleAssistance ?? true,
    canHandleSos: op.canHandleSos ?? false,
    canEscalateIncidents: op.canEscalateIncidents ?? true,
    isSupervisor: op.isSupervisor ?? false,
    supervisorId: op.supervisorId ?? null,
    sessionsToday: extras?.sessionsToday ?? null,
    avgResponseSeconds: extras?.avgResponseSeconds ?? null,
    performanceScore: extras?.performanceScore ?? null,
    createdAt: op.createdAt?.toISOString() ?? null,
    updatedAt: op.updatedAt?.toISOString() ?? null,
  };
}

async function countActiveSessions(operatorId: string, tx?: Prisma.TransactionClient): Promise<number> {
  const client = tx ?? prisma;
  return client.safetyAssistanceSession.count({
    where: {
      assignedOperatorId: operatorId,
      status: { in: ACTIVE_ASSISTANCE_STATUSES },
    },
  });
}

export async function assertOperatorAssignable(
  operatorId: string,
  tx?: Prisma.TransactionClient,
): Promise<{ ok: true; activeCount: number; max: number } | { ok: false; reason: string }> {
  const client = tx ?? prisma;
  const op = await client.safetyOperator.findUnique({ where: { id: operatorId } });
  if (!op) return { ok: false, reason: 'Operator not found' };
  if (!op.canHandleAssistance) return { ok: false, reason: 'Operator lacks assistance permission' };
  if (!ASSIGNABLE_OPERATOR_STATUSES.includes(op.operatorStatus) || !op.isAvailable) {
    return { ok: false, reason: `Operator status ${op.operatorStatus} is not assignable` };
  }
  if (op.operatorStatus === SafetyOperatorStatus.SUSPENDED) {
    return { ok: false, reason: 'Operator is suspended' };
  }
  if (!isWithinShiftWindow(new Date(), op.shiftStartsAt, op.shiftEndsAt)) {
    return { ok: false, reason: 'Operator is outside active shift window' };
  }
  const activeCount = await countActiveSessions(operatorId, tx);
  const max = Math.max(1, op.maxConcurrentSessions);
  if (activeCount >= max) {
    return { ok: false, reason: 'Operator at capacity' };
  }
  return { ok: true, activeCount, max };
}

export async function recordOperatorAudit(input: {
  operatorId: string;
  actorId?: string | null;
  action: string;
  previousStatus?: string | null;
  newStatus?: string | null;
  previousState?: unknown;
  newState?: unknown;
  reason?: string | null;
  ipAddress?: string | null;
}) {
  await prisma.safetyOperatorAuditEvent.create({
    data: {
      operatorId: input.operatorId,
      actorId: input.actorId ?? null,
      action: input.action,
      previousStatus: input.previousStatus ?? null,
      newStatus: input.newStatus ?? null,
      previousState: input.previousState as Prisma.InputJsonValue | undefined,
      newState: input.newState as Prisma.InputJsonValue | undefined,
      reason: input.reason ?? null,
      ipAddress: input.ipAddress ?? null,
    },
  });

  // Mirror into global AuditLog for admin audit views.
  await prisma.auditLog.create({
    data: {
      actorId: input.actorId ?? null,
      action: `safety_operator.${input.action.toLowerCase()}`,
      entityType: 'SafetyOperator',
      entityId: input.operatorId,
      metadata: {
        previousStatus: input.previousStatus,
        newStatus: input.newStatus,
        reason: input.reason,
      },
      ipAddress: input.ipAddress ?? null,
    },
  });
}

function emitOperatorUpdate(operatorId: string, payload: Record<string, unknown>) {
  const gateway = getSocketGateway();
  gateway?.emitToAdmin('admin:safety:operator', { operatorId, ...payload });
  gateway?.emitToRoom(`safety-operator:${operatorId}`, 'admin:safety:operator', {
    operatorId,
    ...payload,
  });
}

function validateIndianMobile(phone: string): boolean {
  // E.164 India (+91) or 10-digit local
  return /^\+91[6-9]\d{9}$/.test(phone) || /^[6-9]\d{9}$/.test(phone);
}

export class OperatorWorkforceService {
  async listOperators(query: SafetyOperatorListQuery = {}): Promise<SafetyOperatorListResult> {
    const limit = Math.min(query.limit ?? 50, 200);
    const offset = query.offset ?? 0;
    const where: Prisma.SafetyOperatorWhereInput = {};

    if (query.status) where.operatorStatus = query.status;
    if (query.isAvailable !== undefined) where.isAvailable = query.isAvailable;
    if (query.city) where.city = { equals: query.city, mode: 'insensitive' };
    if (query.shift) where.shift = query.shift;
    if (query.department) where.department = { equals: query.department, mode: 'insensitive' };
    if (query.hasActiveSession === true) where.activeSessionId = { not: null };
    if (query.hasActiveSession === false) where.activeSessionId = null;
    if (query.joinedFrom || query.joinedTo) {
      where.joiningDate = {};
      if (query.joinedFrom) where.joiningDate.gte = new Date(query.joinedFrom);
      if (query.joinedTo) where.joiningDate.lte = new Date(query.joinedTo);
    }
    if (query.q?.trim()) {
      const q = query.q.trim();
      const or: Prisma.SafetyOperatorWhereInput[] = [
        { displayName: { contains: q, mode: 'insensitive' } },
        { phone: { contains: q } },
        { email: { contains: q, mode: 'insensitive' } },
        { operatorCode: { contains: q, mode: 'insensitive' } },
      ];
      if (/^[0-9a-f-]{36}$/i.test(q)) {
        or.push({ id: q });
      }
      where.OR = or;
    }

    const [total, rows] = await Promise.all([
      prisma.safetyOperator.count({ where }),
      prisma.safetyOperator.findMany({
        where,
        orderBy: [{ operatorStatus: 'asc' }, { displayName: 'asc' }],
        take: limit,
        skip: offset,
      }),
    ]);

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const operators = await Promise.all(
      rows.map(async (op) => {
        const [activeSessionCount, sessionsToday, responseRows] = await Promise.all([
          countActiveSessions(op.id),
          prisma.safetyAssistanceSession.count({
            where: {
              assignedOperatorId: op.id,
              assignedAt: { gte: todayStart },
            },
          }),
          prisma.safetyAssistanceSession.findMany({
            where: {
              assignedOperatorId: op.id,
              assignedAt: { gte: todayStart, not: null },
            },
            select: { requestedAt: true, assignedAt: true },
            take: 200,
          }),
        ]);

        let avgResponseSeconds: number | null = null;
        if (responseRows.length > 0) {
          const sum = responseRows.reduce((acc, s) => {
            if (!s.assignedAt) return acc;
            return acc + Math.max(0, (s.assignedAt.getTime() - s.requestedAt.getTime()) / 1000);
          }, 0);
          avgResponseSeconds = Math.round(sum / responseRows.length);
        }

        const completedToday = await prisma.safetyAssistanceSession.count({
          where: {
            assignedOperatorId: op.id,
            status: SafetyAssistanceStatus.COMPLETED,
            closedAt: { gte: todayStart },
          },
        });
        const performanceScore =
          sessionsToday > 0
            ? Math.round((completedToday / sessionsToday) * 100)
            : null;

        return toOperatorDto(op, {
          activeSessionCount,
          sessionsToday,
          avgResponseSeconds,
          performanceScore,
        });
      }),
    );

    return { operators, total, limit, offset };
  }

  async getWorkforceStats(): Promise<SafetyOperatorWorkforceStatsDto> {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const [
      totalOperators,
      available,
      busy,
      offline,
      onBreak,
      training,
      suspended,
      inactive,
      activeSessions,
      completedToday,
      missedToday,
      responseSamples,
    ] = await Promise.all([
      prisma.safetyOperator.count(),
      prisma.safetyOperator.count({
        where: { operatorStatus: SafetyOperatorStatus.AVAILABLE, isAvailable: true },
      }),
      prisma.safetyOperator.count({ where: { operatorStatus: SafetyOperatorStatus.BUSY } }),
      prisma.safetyOperator.count({ where: { operatorStatus: SafetyOperatorStatus.OFFLINE } }),
      prisma.safetyOperator.count({ where: { operatorStatus: SafetyOperatorStatus.ON_BREAK } }),
      prisma.safetyOperator.count({ where: { operatorStatus: SafetyOperatorStatus.TRAINING } }),
      prisma.safetyOperator.count({ where: { operatorStatus: SafetyOperatorStatus.SUSPENDED } }),
      prisma.safetyOperator.count({ where: { operatorStatus: SafetyOperatorStatus.INACTIVE } }),
      prisma.safetyAssistanceSession.count({
        where: { status: { in: ACTIVE_ASSISTANCE_STATUSES } },
      }),
      prisma.safetyAssistanceSession.count({
        where: {
          status: SafetyAssistanceStatus.COMPLETED,
          closedAt: { gte: todayStart },
        },
      }),
      prisma.safetyAssistanceSession.count({
        where: {
          closedReason: 'NO_OPERATOR',
          closedAt: { gte: todayStart },
        },
      }),
      prisma.safetyAssistanceSession.findMany({
        where: {
          assignedAt: { gte: todayStart, not: null },
        },
        select: { requestedAt: true, assignedAt: true },
        take: 500,
      }),
    ]);

    let avgResponseSeconds: number | null = null;
    if (responseSamples.length > 0) {
      const sum = responseSamples.reduce((acc, s) => {
        if (!s.assignedAt) return acc;
        return acc + Math.max(0, (s.assignedAt.getTime() - s.requestedAt.getTime()) / 1000);
      }, 0);
      avgResponseSeconds = Math.round(sum / responseSamples.length);
    }

    const byCity = await prisma.safetyOperator.groupBy({
      by: ['city'],
      _count: { _all: true },
    });
    const byShift = await prisma.safetyOperator.groupBy({
      by: ['shift'],
      _count: { _all: true },
    });

    const capacityRows = await prisma.safetyOperator.findMany({
      select: { id: true, maxConcurrentSessions: true, activeSessionId: true },
    });
    let totalCapacity = 0;
    let usedCapacity = 0;
    for (const row of capacityRows) {
      totalCapacity += Math.max(1, row.maxConcurrentSessions);
      if (row.activeSessionId) usedCapacity += 1;
    }

    return {
      totalOperators,
      activeOperators: available + busy + onBreak,
      availableOperators: available,
      busyOperators: busy,
      offlineOperators: offline,
      onBreakOperators: onBreak,
      trainingOperators: training,
      suspendedOperators: suspended,
      inactiveOperators: inactive,
      activeAssistanceSessions: activeSessions,
      completedSessionsToday: completedToday,
      missedAssistanceRequests: missedToday,
      avgResponseSeconds,
      capacityUtilization:
        totalCapacity > 0 ? Math.round((usedCapacity / totalCapacity) * 100) : 0,
      byCity: byCity
        .filter((r) => r.city)
        .map((r) => ({ city: r.city!, count: r._count._all })),
      byShift: byShift
        .filter((r) => r.shift)
        .map((r) => ({ shift: r.shift!, count: r._count._all })),
    };
  }

  async getOperator(operatorId: string): Promise<SafetyOperatorDetailDto> {
    const op = await prisma.safetyOperator.findUnique({
      where: { id: operatorId },
      include: {
        supervisor: { select: { id: true, displayName: true, operatorCode: true } },
        user: { select: { email: true, phone: true, lastLoginAt: true, status: true } },
      },
    });
    if (!op) throw AppError.notFound('Operator not found');

    const activeSessionCount = await countActiveSessions(op.id);
    const base = toOperatorDto(op, { activeSessionCount });
    const performance = await this.getPerformance(operatorId, { range: '7d' });
    const recentAudit = await this.getAuditEvents(operatorId, { limit: 20 });

    return {
      ...base,
      dateOfBirth: op.dateOfBirth?.toISOString().slice(0, 10) ?? null,
      emergencyContactName: op.emergencyContactName,
      emergencyContactPhone: op.emergencyContactPhone,
      supervisor: op.supervisor
        ? {
            id: op.supervisor.id,
            displayName: op.supervisor.displayName,
            operatorCode: op.supervisor.operatorCode,
          }
        : null,
      userStatus: op.user.status,
      lastLoginAt: op.user.lastLoginAt?.toISOString() ?? null,
      performance,
      recentAudit,
    };
  }

  async createOperator(
    input: UpsertSafetyOperatorInput,
    actorId?: string,
    ipAddress?: string,
  ): Promise<SafetyOperatorDto> {
    const user = await prisma.user.findUnique({ where: { id: input.userId } });
    if (!user || user.userType !== UserType.ADMIN) {
      throw AppError.badRequest('Safety operators must be linked to an ADMIN user');
    }

    const phone = input.phone.trim();
    if (!validateIndianMobile(phone) && !/^\+\d{8,15}$/.test(phone)) {
      throw AppError.badRequest('Invalid phone number. Use E.164 (e.g. +9198XXXXXXXX)');
    }

    const existingPhone = await prisma.safetyOperator.findFirst({
      where: { phone, userId: { not: input.userId } },
    });
    if (existingPhone) {
      throw AppError.conflict('Phone number already linked to another operator');
    }

    if (input.email) {
      const existingEmail = await prisma.safetyOperator.findFirst({
        where: { email: input.email, userId: { not: input.userId } },
      });
      if (existingEmail) {
        throw AppError.conflict('Email already linked to another operator');
      }
    }

    const initialStatus =
      input.operatorStatus ??
      (input.isAvailable ? SafetyOperatorStatus.AVAILABLE : SafetyOperatorStatus.OFFLINE);

    if (
      (initialStatus === SafetyOperatorStatus.SUSPENDED ||
        initialStatus === SafetyOperatorStatus.BUSY) &&
      !input.allowUnsafeCreate
    ) {
      throw AppError.badRequest('Cannot create operator directly in BUSY or SUSPENDED status');
    }

    const op = await prisma.safetyOperator.upsert({
      where: { userId: input.userId },
      create: {
        userId: input.userId,
        displayName: input.displayName.trim(),
        phone,
        alternatePhone: input.alternatePhone ?? null,
        email: input.email ?? user.email ?? null,
        avatarUrl: input.avatarUrl ?? null,
        city: input.city ?? null,
        department: input.department ?? null,
        roleTitle: input.roleTitle ?? 'Safety Operator',
        team: input.team ?? null,
        shift: input.shift ?? SafetyOperatorShift.FLEXIBLE,
        employmentType: input.employmentType ?? null,
        joiningDate: input.joiningDate ? new Date(input.joiningDate) : new Date(),
        dateOfBirth: input.dateOfBirth ? new Date(input.dateOfBirth) : null,
        gender: input.gender ?? null,
        emergencyContactName: input.emergencyContactName ?? null,
        emergencyContactPhone: input.emergencyContactPhone ?? null,
        supervisorId: input.supervisorId ?? null,
        canHandleAssistance: input.canHandleAssistance ?? true,
        canHandleSos: input.canHandleSos ?? false,
        canEscalateIncidents: input.canEscalateIncidents ?? true,
        isSupervisor: input.isSupervisor ?? false,
        isAvailable: initialStatus === SafetyOperatorStatus.AVAILABLE,
        operatorStatus: initialStatus,
        maxConcurrentSessions: Math.max(1, Math.min(input.maxConcurrentSessions ?? 1, 10)),
        shiftStartsAt: input.shiftStartsAt ? new Date(input.shiftStartsAt) : null,
        shiftEndsAt: input.shiftEndsAt ? new Date(input.shiftEndsAt) : null,
      },
      update: {
        displayName: input.displayName.trim(),
        phone,
        alternatePhone: input.alternatePhone ?? undefined,
        email: input.email ?? undefined,
        avatarUrl: input.avatarUrl ?? undefined,
        city: input.city ?? undefined,
        department: input.department ?? undefined,
        roleTitle: input.roleTitle ?? undefined,
        team: input.team ?? undefined,
        shift: input.shift ?? undefined,
        employmentType: input.employmentType ?? undefined,
        joiningDate: input.joiningDate ? new Date(input.joiningDate) : undefined,
        dateOfBirth: input.dateOfBirth ? new Date(input.dateOfBirth) : undefined,
        gender: input.gender ?? undefined,
        emergencyContactName: input.emergencyContactName ?? undefined,
        emergencyContactPhone: input.emergencyContactPhone ?? undefined,
        supervisorId: input.supervisorId ?? undefined,
        canHandleAssistance: input.canHandleAssistance ?? undefined,
        canHandleSos: input.canHandleSos ?? undefined,
        canEscalateIncidents: input.canEscalateIncidents ?? undefined,
        isSupervisor: input.isSupervisor ?? undefined,
        maxConcurrentSessions:
          input.maxConcurrentSessions !== undefined
            ? Math.max(1, Math.min(input.maxConcurrentSessions, 10))
            : undefined,
        shiftStartsAt: input.shiftStartsAt ? new Date(input.shiftStartsAt) : undefined,
        shiftEndsAt: input.shiftEndsAt ? new Date(input.shiftEndsAt) : undefined,
      },
    });

    if (!op.operatorCode) {
      await prisma.safetyOperator.update({
        where: { id: op.id },
        data: { operatorCode: generateOperatorCode(op.id) },
      });
      op.operatorCode = generateOperatorCode(op.id);
    }

    await recordOperatorAudit({
      operatorId: op.id,
      actorId,
      action: 'CREATED',
      newStatus: op.operatorStatus,
      newState: { displayName: op.displayName, phone: op.phone },
      ipAddress,
    });

    emitOperatorUpdate(op.id, { action: 'created', status: op.operatorStatus });
    return toOperatorDto(op);
  }

  async updateProfile(
    operatorId: string,
    patch: Partial<UpsertSafetyOperatorInput>,
    actorId?: string,
    ipAddress?: string,
  ): Promise<SafetyOperatorDto> {
    const existing = await prisma.safetyOperator.findUnique({ where: { id: operatorId } });
    if (!existing) throw AppError.notFound('Operator not found');

    if (patch.phone) {
      const phone = patch.phone.trim();
      if (!validateIndianMobile(phone) && !/^\+\d{8,15}$/.test(phone)) {
        throw AppError.badRequest('Invalid phone number');
      }
      const dup = await prisma.safetyOperator.findFirst({
        where: { phone, id: { not: operatorId } },
      });
      if (dup) throw AppError.conflict('Phone number already in use');
    }

    const op = await prisma.safetyOperator.update({
      where: { id: operatorId },
      data: {
        displayName: patch.displayName?.trim(),
        phone: patch.phone?.trim(),
        alternatePhone: patch.alternatePhone,
        email: patch.email,
        avatarUrl: patch.avatarUrl,
        city: patch.city,
        department: patch.department,
        roleTitle: patch.roleTitle,
        team: patch.team,
        shift: patch.shift,
        employmentType: patch.employmentType,
        joiningDate: patch.joiningDate ? new Date(patch.joiningDate) : undefined,
        dateOfBirth: patch.dateOfBirth ? new Date(patch.dateOfBirth) : undefined,
        gender: patch.gender,
        emergencyContactName: patch.emergencyContactName,
        emergencyContactPhone: patch.emergencyContactPhone,
        supervisorId: patch.supervisorId,
        canHandleAssistance: patch.canHandleAssistance,
        canHandleSos: patch.canHandleSos,
        canEscalateIncidents: patch.canEscalateIncidents,
        isSupervisor: patch.isSupervisor,
        maxConcurrentSessions:
          patch.maxConcurrentSessions !== undefined
            ? Math.max(1, Math.min(patch.maxConcurrentSessions, 10))
            : undefined,
        shiftStartsAt: patch.shiftStartsAt ? new Date(patch.shiftStartsAt) : undefined,
        shiftEndsAt: patch.shiftEndsAt ? new Date(patch.shiftEndsAt) : undefined,
      },
    });

    await recordOperatorAudit({
      operatorId,
      actorId,
      action: 'PROFILE_UPDATED',
      previousState: {
        displayName: existing.displayName,
        phone: existing.phone,
        city: existing.city,
        shift: existing.shift,
      },
      newState: {
        displayName: op.displayName,
        phone: op.phone,
        city: op.city,
        shift: op.shift,
      },
      ipAddress,
    });

    emitOperatorUpdate(op.id, { action: 'profile_updated', status: op.operatorStatus });
    return toOperatorDto(op, { activeSessionCount: await countActiveSessions(op.id) });
  }

  async updateStatus(
    operatorId: string,
    input: UpdateSafetyOperatorStatusInput,
    actorId?: string,
    ipAddress?: string,
  ): Promise<SafetyOperatorDto> {
    const existing = await prisma.safetyOperator.findUnique({ where: { id: operatorId } });
    if (!existing) throw AppError.notFound('Operator not found');

    const nextStatus = input.operatorStatus;
    const allowed = VALID_STATUS_TRANSITIONS[existing.operatorStatus] ?? [];
    if (nextStatus !== existing.operatorStatus && !allowed.includes(nextStatus)) {
      throw AppError.badRequest(
        `Invalid status transition ${existing.operatorStatus} → ${nextStatus}`,
      );
    }

    const activeCount = await countActiveSessions(operatorId);
    const unsafeLeaveBusy =
      existing.operatorStatus === SafetyOperatorStatus.BUSY &&
      activeCount > 0 &&
      nextStatus !== SafetyOperatorStatus.BUSY &&
      nextStatus !== SafetyOperatorStatus.AVAILABLE;

    if (unsafeLeaveBusy && !input.supervisorOverride) {
      throw AppError.conflict(
        'Operator has an active assistance session. End or reassign the session, or provide supervisorOverride with a reason.',
      );
    }

    if (unsafeLeaveBusy && input.supervisorOverride && !input.reason?.trim()) {
      throw AppError.badRequest('Supervisor override requires a documented reason');
    }

    const isAvailable = nextStatus === SafetyOperatorStatus.AVAILABLE;
    const clearingSuspension =
      existing.operatorStatus === SafetyOperatorStatus.SUSPENDED &&
      nextStatus !== SafetyOperatorStatus.SUSPENDED;

    const op = await prisma.safetyOperator.update({
      where: { id: operatorId },
      data: {
        operatorStatus: nextStatus,
        isAvailable,
        lastActiveAt: new Date(),
        ...(nextStatus === SafetyOperatorStatus.SUSPENDED
          ? {
              suspendedAt: new Date(),
              suspendedUntil: input.suspendedUntil ? new Date(input.suspendedUntil) : null,
              suspensionReason: input.reason ?? null,
            }
          : clearingSuspension
            ? {
                suspendedAt: null,
                suspendedUntil: null,
                suspensionReason: null,
              }
            : {}),
      },
    });

    await recordOperatorAudit({
      operatorId,
      actorId,
      action: input.supervisorOverride ? 'STATUS_OVERRIDE' : 'STATUS_CHANGED',
      previousStatus: existing.operatorStatus,
      newStatus: nextStatus,
      reason: input.reason ?? null,
      previousState: { isAvailable: existing.isAvailable },
      newState: { isAvailable: op.isAvailable, supervisorOverride: !!input.supervisorOverride },
      ipAddress,
    });

    emitOperatorUpdate(op.id, {
      action: 'status_changed',
      status: op.operatorStatus,
      isAvailable: op.isAvailable,
    });

    return toOperatorDto(op, { activeSessionCount: activeCount });
  }

  async setAvailability(
    operatorId: string,
    isAvailable: boolean,
    actorId?: string,
    ipAddress?: string,
    options?: { allowWhileBusy?: boolean; reason?: string },
  ): Promise<SafetyOperatorDto> {
    const existing = await prisma.safetyOperator.findUnique({ where: { id: operatorId } });
    if (!existing) throw AppError.notFound('Operator not found');

    if (
      (existing.operatorStatus === SafetyOperatorStatus.SUSPENDED ||
        existing.operatorStatus === SafetyOperatorStatus.INACTIVE ||
        existing.operatorStatus === SafetyOperatorStatus.TRAINING) &&
      isAvailable
    ) {
      throw AppError.badRequest(
        `Cannot set available while status is ${existing.operatorStatus}. Reactivate or end training first.`,
      );
    }

    const activeCount = await countActiveSessions(operatorId);
    if (existing.operatorStatus === SafetyOperatorStatus.BUSY && activeCount > 0 && !isAvailable) {
      if (!options?.allowWhileBusy) {
        throw AppError.conflict(
          'Operator is handling an active session. Reassign or end the session before forcing offline.',
        );
      }
    }

    if (isAvailable) {
      return this.updateStatus(
        operatorId,
        { operatorStatus: SafetyOperatorStatus.AVAILABLE, reason: options?.reason },
        actorId,
        ipAddress,
      );
    }

    return this.updateStatus(
      operatorId,
      {
        operatorStatus: SafetyOperatorStatus.OFFLINE,
        reason: options?.reason,
        supervisorOverride: options?.allowWhileBusy,
      },
      actorId,
      ipAddress,
    );
  }

  async suspend(
    operatorId: string,
    input: { reason: string; suspendedUntil?: string; supervisorOverride?: boolean },
    actorId?: string,
    ipAddress?: string,
  ): Promise<SafetyOperatorDto> {
    if (!input.reason.trim()) throw AppError.badRequest('Suspension reason is required');
    return this.updateStatus(
      operatorId,
      {
        operatorStatus: SafetyOperatorStatus.SUSPENDED,
        reason: input.reason,
        suspendedUntil: input.suspendedUntil,
        supervisorOverride: input.supervisorOverride,
      },
      actorId,
      ipAddress,
    );
  }

  async reactivate(
    operatorId: string,
    actorId?: string,
    ipAddress?: string,
    reason?: string,
  ): Promise<SafetyOperatorDto> {
    return this.updateStatus(
      operatorId,
      { operatorStatus: SafetyOperatorStatus.OFFLINE, reason: reason ?? 'Reactivated by admin' },
      actorId,
      ipAddress,
    );
  }

  async assignShift(
    operatorId: string,
    input: {
      shift: SafetyOperatorShift;
      shiftStartsAt?: string | null;
      shiftEndsAt?: string | null;
      reason?: string;
    },
    actorId?: string,
    ipAddress?: string,
  ): Promise<SafetyOperatorDto> {
    const existing = await prisma.safetyOperator.findUnique({ where: { id: operatorId } });
    if (!existing) throw AppError.notFound('Operator not found');

    const op = await prisma.safetyOperator.update({
      where: { id: operatorId },
      data: {
        shift: input.shift,
        shiftStartsAt: input.shiftStartsAt ? new Date(input.shiftStartsAt) : null,
        shiftEndsAt: input.shiftEndsAt ? new Date(input.shiftEndsAt) : null,
      },
    });

    await recordOperatorAudit({
      operatorId,
      actorId,
      action: 'SHIFT_ASSIGNED',
      previousState: {
        shift: existing.shift,
        shiftStartsAt: existing.shiftStartsAt,
        shiftEndsAt: existing.shiftEndsAt,
      },
      newState: {
        shift: op.shift,
        shiftStartsAt: op.shiftStartsAt,
        shiftEndsAt: op.shiftEndsAt,
      },
      reason: input.reason ?? null,
      ipAddress,
    });

    emitOperatorUpdate(op.id, { action: 'shift_assigned', shift: op.shift });
    return toOperatorDto(op, { activeSessionCount: await countActiveSessions(op.id) });
  }

  async getPerformance(
    operatorId: string,
    opts: { range?: 'today' | '7d' | '30d' | 'custom'; from?: string; to?: string } = {},
  ): Promise<SafetyOperatorPerformanceDto> {
    const op = await prisma.safetyOperator.findUnique({ where: { id: operatorId } });
    if (!op) throw AppError.notFound('Operator not found');

    const now = new Date();
    let from: Date;
    let to = now;
    switch (opts.range) {
      case 'today':
        from = new Date(now);
        from.setHours(0, 0, 0, 0);
        break;
      case '30d':
        from = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        break;
      case 'custom':
        from = opts.from ? new Date(opts.from) : new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        to = opts.to ? new Date(opts.to) : now;
        break;
      case '7d':
      default:
        from = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        break;
    }

    const sessions = await prisma.safetyAssistanceSession.findMany({
      where: {
        assignedOperatorId: operatorId,
        OR: [
          { assignedAt: { gte: from, lte: to } },
          { requestedAt: { gte: from, lte: to } },
        ],
      },
      select: {
        status: true,
        requestedAt: true,
        assignedAt: true,
        callConnectedAt: true,
        closedAt: true,
        closedReason: true,
      },
    });

    const assigned = sessions.length;
    const completed = sessions.filter((s) => s.status === SafetyAssistanceStatus.COMPLETED).length;
    const escalated = sessions.filter((s) => s.status === SafetyAssistanceStatus.ESCALATED).length;
    const missed = sessions.filter((s) => s.closedReason === 'NO_OPERATOR').length;
    const accepted = sessions.filter((s) => s.assignedAt != null).length;

    const responseTimes = sessions
      .filter((s) => s.assignedAt)
      .map((s) => (s.assignedAt!.getTime() - s.requestedAt.getTime()) / 1000);
    const handleTimes = sessions
      .filter((s) => s.assignedAt && s.closedAt)
      .map((s) => (s.closedAt!.getTime() - s.assignedAt!.getTime()) / 1000);

    const avg = (nums: number[]) =>
      nums.length ? Math.round(nums.reduce((a, b) => a + b, 0) / nums.length) : null;

    // Daily series for charts
    const byDayMap = new Map<string, { assigned: number; completed: number; escalated: number }>();
    for (const s of sessions) {
      const day = (s.assignedAt ?? s.requestedAt).toISOString().slice(0, 10);
      const row = byDayMap.get(day) ?? { assigned: 0, completed: 0, escalated: 0 };
      row.assigned += 1;
      if (s.status === SafetyAssistanceStatus.COMPLETED) row.completed += 1;
      if (s.status === SafetyAssistanceStatus.ESCALATED) row.escalated += 1;
      byDayMap.set(day, row);
    }

    return {
      operatorId,
      from: from.toISOString(),
      to: to.toISOString(),
      assigned,
      accepted,
      completed,
      escalated,
      missed,
      completionRate: accepted > 0 ? Math.round((completed / accepted) * 1000) / 10 : null,
      escalationRate: assigned > 0 ? Math.round((escalated / assigned) * 1000) / 10 : null,
      missedRate: assigned > 0 ? Math.round((missed / assigned) * 1000) / 10 : null,
      avgResponseSeconds: avg(responseTimes),
      avgHandleSeconds: avg(handleTimes),
      seriesByDay: Array.from(byDayMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, counts]) => ({ date, ...counts })),
    };
  }

  async getAuditEvents(
    operatorId: string,
    opts: { limit?: number; offset?: number } = {},
  ): Promise<SafetyOperatorAuditEventDto[]> {
    const rows = await prisma.safetyOperatorAuditEvent.findMany({
      where: { operatorId },
      orderBy: { createdAt: 'desc' },
      take: Math.min(opts.limit ?? 50, 200),
      skip: opts.offset ?? 0,
    });
    return rows.map((r) => ({
      id: r.id,
      operatorId: r.operatorId,
      actorId: r.actorId,
      action: r.action,
      previousStatus: r.previousStatus,
      newStatus: r.newStatus,
      previousState: r.previousState,
      newState: r.newState,
      reason: r.reason,
      ipAddress: r.ipAddress,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  /**
   * Candidates for Live Assistance auto-assignment, respecting capacity + shift + permissions.
   */
  async findAssignableCandidates(take = 10) {
    const now = new Date();
    const candidates = await prisma.safetyOperator.findMany({
      where: {
        isAvailable: true,
        operatorStatus: SafetyOperatorStatus.AVAILABLE,
        canHandleAssistance: true,
        OR: [{ shiftStartsAt: null }, { shiftStartsAt: { lte: now } }],
        AND: [
          { OR: [{ shiftEndsAt: null }, { shiftEndsAt: { gte: now } }] },
          {
            OR: [{ suspendedUntil: null }, { suspendedUntil: { lt: now } }],
          },
        ],
      },
      orderBy: { updatedAt: 'asc' },
      take: take * 3,
    });

    const eligible = [];
    for (const c of candidates) {
      const activeCount = await countActiveSessions(c.id);
      const max = Math.max(1, c.maxConcurrentSessions);
      if (activeCount < max) {
        eligible.push({ ...c, activeCount, max });
      }
      if (eligible.length >= take) break;
    }
    return eligible;
  }
}

export const operatorWorkforceService = new OperatorWorkforceService();

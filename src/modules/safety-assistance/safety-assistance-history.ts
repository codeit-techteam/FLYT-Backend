import {
  Prisma,
  SafetyAssistanceClosedReason,
  SafetyAssistanceStatus,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';
import {
  endOfIstDay,
  resolveAnalyticsDateRange,
  startOfIstDay,
  todayIstIsoDate,
} from '../admin/analytics-metrics';
import { sessionInclude, sessionIncludeWithCalls, toSessionDto } from './safety-assistance.mapper';
import {
  ACTIVE_ASSISTANCE_STATUSES,
  HISTORY_ASSISTANCE_STATUSES,
  type SafetyAssistanceAssignmentHistoryDto,
  type SafetyAssistanceHistoryFilters,
  type SafetyAssistanceHistoryListResult,
  type SafetyAssistanceHistoryStatsDto,
  type SafetyAssistanceInvestigationDto,
  type SafetyAssistanceNoteDto,
  type SafetyAssistanceNoteType,
} from './safety-assistance.types';

const MAX_EXPORT_ROWS = 5_000;
const DEFAULT_LIMIT = 25;

function parseOptionalRange(from?: string, to?: string): { from: Date; to: Date } | null {
  if (!from && !to) return null;
  try {
    return resolveAnalyticsDateRange(from, to);
  } catch {
    throw AppError.badRequest('Invalid from/to date range');
  }
}

function dateFieldKey(
  field: SafetyAssistanceHistoryFilters['dateField'],
): 'requestedAt' | 'closedAt' {
  return field === 'closed' ? 'closedAt' : 'requestedAt';
}

export function buildHistoryWhere(
  filters: SafetyAssistanceHistoryFilters = {},
): Prisma.SafetyAssistanceSessionWhereInput {
  const where: Prisma.SafetyAssistanceSessionWhereInput = {};
  const and: Prisma.SafetyAssistanceSessionWhereInput[] = [];

  if (filters.status) {
    where.status = filters.status;
  } else if (filters.historyOnly !== false) {
    const statuses: SafetyAssistanceStatus[] = [...HISTORY_ASSISTANCE_STATUSES];
    if (filters.includeEscalated) {
      statuses.push(SafetyAssistanceStatus.ESCALATED);
    }
    where.status = { in: statuses };
  }

  if (filters.priority) where.priority = filters.priority;
  if (filters.operatorId) where.assignedOperatorId = filters.operatorId;
  if (filters.customerId) where.customerId = filters.customerId;
  if (filters.rideId) where.rideId = filters.rideId;
  if (filters.closedReason) where.closedReason = filters.closedReason;

  if (filters.city?.trim()) {
    and.push({
      assignedOperator: {
        city: { equals: filters.city.trim(), mode: 'insensitive' },
      },
    });
  }

  if (filters.escalated) {
    and.push({
      OR: [
        { status: SafetyAssistanceStatus.ESCALATED },
        { closedReason: SafetyAssistanceClosedReason.ESCALATED_TO_SOS },
        { sosIncident: { isNot: null } },
        { events: { some: { eventType: 'ESCALATED_TO_SOS' } } },
      ],
    });
  }

  if (filters.reassigned) {
    and.push({ events: { some: { eventType: 'REASSIGNED' } } });
  }

  const range = parseOptionalRange(filters.from, filters.to);
  if (range) {
    const key = dateFieldKey(filters.dateField);
    and.push({ [key]: { gte: range.from, lte: range.to } });
  }

  if (filters.q?.trim()) {
    const q = filters.q.trim();
    const uuidLike =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(q);
    and.push({
      OR: [
        ...(uuidLike
          ? [
              { id: q },
              { rideId: q },
              { customerId: q },
              { assignedOperatorId: q },
              { sosIncident: { id: q } },
            ]
          : []),
        { ride: { rideNumber: { contains: q, mode: 'insensitive' } } },
        { customer: { firstName: { contains: q, mode: 'insensitive' } } },
        { customer: { lastName: { contains: q, mode: 'insensitive' } } },
        { customer: { user: { phone: { contains: q } } } },
        { assignedOperator: { displayName: { contains: q, mode: 'insensitive' } } },
        { pilot: { firstName: { contains: q, mode: 'insensitive' } } },
        { pilot: { lastName: { contains: q, mode: 'insensitive' } } },
        { sosIncident: { incidentNumber: { contains: q, mode: 'insensitive' } } },
      ],
    });
  }

  if (and.length) where.AND = and;
  return where;
}

function computeResponseSeconds(requestedAt: Date, assignedAt: Date | null): number | null {
  if (!assignedAt) return null;
  return Math.max(0, Math.floor((assignedAt.getTime() - requestedAt.getTime()) / 1000));
}

function computeHandleSeconds(assignedAt: Date | null, closedAt: Date | null): number | null {
  if (!assignedAt || !closedAt) return null;
  return Math.max(0, Math.floor((closedAt.getTime() - assignedAt.getTime()) / 1000));
}

function average(nums: number[]): number | null {
  if (!nums.length) return null;
  return Math.round(nums.reduce((a, b) => a + b, 0) / nums.length);
}

async function aggregateHistoryStats(
  where: Prisma.SafetyAssistanceSessionWhereInput,
): Promise<{
  totalSessions: number;
  completedSessions: number;
  cancelledSessions: number;
  failedSessions: number;
  escalatedSessions: number;
  reassignedSessions: number;
  avgResponseSeconds: number | null;
  avgHandleSeconds: number | null;
}> {
  const [
    totalSessions,
    completedSessions,
    cancelledSessions,
    failedSessions,
    escalatedSessions,
    reassignedSessions,
    timingRows,
  ] = await Promise.all([
    prisma.safetyAssistanceSession.count({ where }),
    prisma.safetyAssistanceSession.count({
      where: { AND: [where, { status: SafetyAssistanceStatus.COMPLETED }] },
    }),
    prisma.safetyAssistanceSession.count({
      where: { AND: [where, { status: SafetyAssistanceStatus.CANCELLED }] },
    }),
    prisma.safetyAssistanceSession.count({
      where: { AND: [where, { status: SafetyAssistanceStatus.FAILED }] },
    }),
    prisma.safetyAssistanceSession.count({
      where: {
        AND: [
          where,
          {
            OR: [
              { status: SafetyAssistanceStatus.ESCALATED },
              { closedReason: SafetyAssistanceClosedReason.ESCALATED_TO_SOS },
              { sosIncident: { isNot: null } },
              { events: { some: { eventType: 'ESCALATED_TO_SOS' } } },
            ],
          },
        ],
      },
    }),
    prisma.safetyAssistanceSession.count({
      where: { AND: [where, { events: { some: { eventType: 'REASSIGNED' } } }] },
    }),
    prisma.safetyAssistanceSession.findMany({
      where,
      select: { requestedAt: true, assignedAt: true, closedAt: true },
      take: 10_000,
    }),
  ]);

  const responses = timingRows
    .map((r) => computeResponseSeconds(r.requestedAt, r.assignedAt))
    .filter((n): n is number => n != null);
  const handles = timingRows
    .map((r) => computeHandleSeconds(r.assignedAt, r.closedAt))
    .filter((n): n is number => n != null);

  return {
    totalSessions,
    completedSessions,
    cancelledSessions,
    failedSessions,
    escalatedSessions,
    reassignedSessions,
    avgResponseSeconds: average(responses),
    avgHandleSeconds: average(handles),
  };
}

export async function listAssistanceHistory(
  filters: SafetyAssistanceHistoryFilters = {},
): Promise<SafetyAssistanceHistoryListResult> {
  const limit = Math.min(filters.limit ?? DEFAULT_LIMIT, 200);
  const offset = filters.offset ?? 0;
  const where = buildHistoryWhere({ ...filters, historyOnly: filters.historyOnly ?? true });

  const sortBy = filters.sortBy ?? 'requestedAt';
  const sortDir = filters.sortDir ?? 'desc';
  const orderBy: Prisma.SafetyAssistanceSessionOrderByWithRelationInput = {
    [sortBy]: sortDir,
  };

  const [total, sessions] = await Promise.all([
    prisma.safetyAssistanceSession.count({ where }),
    prisma.safetyAssistanceSession.findMany({
      where,
      include: sessionInclude,
      orderBy,
      take: limit,
      skip: offset,
    }),
  ]);

  return {
    sessions: sessions.map((s) => toSessionDto(s, { includeSensitive: true })),
    total,
    limit,
    offset,
  };
}

export async function getAssistanceHistoryStats(
  filters: SafetyAssistanceHistoryFilters = {},
): Promise<SafetyAssistanceHistoryStatsDto> {
  const fromIso = filters.from ?? todayIstIsoDate();
  const toIso = filters.to ?? todayIstIsoDate();
  const dateField = filters.dateField ?? 'requested';

  const baseFilters: SafetyAssistanceHistoryFilters = {
    ...filters,
    historyOnly: filters.historyOnly ?? true,
    includeEscalated: filters.includeEscalated ?? true,
  };

  const scopedWhere = buildHistoryWhere({
    ...baseFilters,
    from: fromIso,
    to: toIso,
    dateField,
  });

  const today = todayIstIsoDate();
  const todayWhere = buildHistoryWhere({
    ...baseFilters,
    from: today,
    to: today,
    dateField: 'requested',
  });

  // Previous period of equal length for comparison (IST calendar days).
  const current = resolveAnalyticsDateRange(fromIso, toIso);
  const spanMs = current.to.getTime() - current.from.getTime() + 1;
  const prevTo = new Date(current.from.getTime() - 1);
  const prevFrom = new Date(prevTo.getTime() - spanMs + 1);
  const prevFromIso = todayIstIsoDate(prevFrom);
  const prevToIso = todayIstIsoDate(prevTo);
  const prevWhere = buildHistoryWhere({
    ...baseFilters,
    from: prevFromIso,
    to: prevToIso,
    dateField,
  });

  const [currentStats, previousStats, sessionsToday] = await Promise.all([
    aggregateHistoryStats(scopedWhere),
    aggregateHistoryStats(prevWhere),
    prisma.safetyAssistanceSession.count({ where: todayWhere }),
  ]);

  return {
    totalSessions: currentStats.totalSessions,
    completedSessions: currentStats.completedSessions,
    cancelledSessions: currentStats.cancelledSessions,
    failedSessions: currentStats.failedSessions,
    escalatedSessions: currentStats.escalatedSessions,
    reassignedSessions: currentStats.reassignedSessions,
    sessionsToday,
    avgResponseSeconds: currentStats.avgResponseSeconds,
    avgHandleSeconds: currentStats.avgHandleSeconds,
    from: fromIso,
    to: toIso,
    previous: {
      totalSessions: previousStats.totalSessions,
      completedSessions: previousStats.completedSessions,
      cancelledSessions: previousStats.cancelledSessions,
      failedSessions: previousStats.failedSessions,
      escalatedSessions: previousStats.escalatedSessions,
      avgResponseSeconds: previousStats.avgResponseSeconds,
      avgHandleSeconds: previousStats.avgHandleSeconds,
    },
  };
}

function asNoteType(value: unknown): SafetyAssistanceNoteType {
  const allowed: SafetyAssistanceNoteType[] = [
    'INVESTIGATION',
    'FOLLOW_UP',
    'OPERATIONAL',
    'RESOLUTION',
    'GENERAL',
  ];
  if (typeof value === 'string' && (allowed as string[]).includes(value)) {
    return value as SafetyAssistanceNoteType;
  }
  return 'GENERAL';
}

export async function getInvestigationDetail(
  sessionId: string,
): Promise<SafetyAssistanceInvestigationDto> {
  const session = await prisma.safetyAssistanceSession.findUnique({
    where: { id: sessionId },
    include: sessionIncludeWithCalls,
  });
  if (!session) throw AppError.notFound('Assistance session not found');

  const events = await prisma.safetyAssistanceEvent.findMany({
    where: { sessionId },
    orderBy: { createdAt: 'asc' },
  });

  const operatorIds = new Set<string>();
  for (const e of events) {
    const meta = (e.eventMetadata ?? {}) as Record<string, unknown>;
    if (typeof meta.from === 'string') operatorIds.add(meta.from);
    if (typeof meta.to === 'string') operatorIds.add(meta.to);
    if (typeof meta.previousOperatorId === 'string') operatorIds.add(meta.previousOperatorId);
  }
  if (session.assignedOperatorId) operatorIds.add(session.assignedOperatorId);

  const operators = operatorIds.size
    ? await prisma.safetyOperator.findMany({
        where: { id: { in: [...operatorIds] } },
        select: { id: true, displayName: true },
      })
    : [];
  const opName = new Map(operators.map((o) => [o.id, o.displayName]));

  const notes: SafetyAssistanceNoteDto[] = events
    .filter((e) => e.eventType === 'NOTE')
    .map((e) => {
      const meta = (e.eventMetadata ?? {}) as Record<string, unknown>;
      return {
        id: e.id,
        sessionId: e.sessionId,
        noteType: asNoteType(meta.noteType),
        content: typeof meta.note === 'string' ? meta.note : '',
        actorId: e.actorId,
        createdAt: e.createdAt.toISOString(),
      };
    });

  const assignmentHistory: SafetyAssistanceAssignmentHistoryDto[] = events
    .filter((e) => e.eventType === 'ASSIGNED' || e.eventType === 'REASSIGNED' || e.eventType === 'OPERATOR_ACCEPTED')
    .map((e) => {
      const meta = (e.eventMetadata ?? {}) as Record<string, unknown>;
      const fromId =
        typeof meta.from === 'string'
          ? meta.from
          : typeof meta.previousOperatorId === 'string'
            ? meta.previousOperatorId
            : null;
      const toId =
        typeof meta.to === 'string'
          ? meta.to
          : typeof meta.operatorId === 'string'
            ? meta.operatorId
            : session.assignedOperatorId;
      return {
        previousOperatorId: fromId,
        previousOperatorName: fromId ? opName.get(fromId) ?? null : null,
        newOperatorId: toId,
        newOperatorName: toId ? opName.get(toId) ?? null : null,
        reason: typeof meta.reason === 'string' ? meta.reason : null,
        changedBy: e.actorId,
        timestamp: e.createdAt.toISOString(),
        eventType: e.eventType,
      };
    });

  const providerReady = session.calls.some((c) => c.provider !== 'development');
  const calls = session.calls.map((c) => ({
    id: c.id,
    provider: c.provider,
    status: c.status,
    providerCallId: c.providerCallId,
    startedAt: c.startedAt?.toISOString() ?? null,
    connectedAt: c.connectedAt?.toISOString() ?? null,
    endedAt: c.endedAt?.toISOString() ?? null,
    durationSeconds: c.durationSeconds,
    failureReason: c.failureReason,
    isProductionVoice: providerReady && c.provider !== 'development',
  }));

  const sos = session.sosIncident
    ? {
        id: session.sosIncident.id,
        status: session.sosIncident.status,
        incidentType: session.sosIncident.incidentType,
        createdAt: session.sosIncident.createdAt.toISOString(),
        resolvedAt: session.sosIncident.resolvedAt?.toISOString() ?? null,
        assignedResponderPilotId: session.sosIncident.responderAssignment?.pilotId ?? null,
      }
    : null;

  return {
    session: toSessionDto(session, { includeSensitive: true }),
    timeline: events.map((e) => ({
      id: e.id,
      sessionId: e.sessionId,
      eventType: e.eventType,
      actorId: e.actorId,
      eventMetadata: e.eventMetadata,
      createdAt: e.createdAt.toISOString(),
    })),
    notes,
    assignmentHistory,
    calls,
    sosIncident: sos,
    isActive: ACTIVE_ASSISTANCE_STATUSES.includes(session.status),
  };
}

export async function addInvestigationNote(
  sessionId: string,
  note: string,
  actorUserId: string,
  noteType: SafetyAssistanceNoteType = 'GENERAL',
) {
  const session = await prisma.safetyAssistanceSession.findUnique({ where: { id: sessionId } });
  if (!session) throw AppError.notFound('Assistance session not found');

  const content = note.trim();
  if (!content) throw AppError.badRequest('Note content is required');

  await prisma.safetyAssistanceEvent.create({
    data: {
      sessionId,
      eventType: 'NOTE',
      actorId: actorUserId,
      eventMetadata: { note: content, noteType },
    },
  });
  // Preserve latest note snapshot for quick list views; never overwrite historical NOTE events.
  await prisma.safetyAssistanceSession.update({
    where: { id: sessionId },
    data: { notes: content },
  });

  await prisma.auditLog.create({
    data: {
      actorId: actorUserId,
      action: 'safety_assistance.note.create',
      entityType: 'SafetyAssistanceSession',
      entityId: sessionId,
      metadata: { noteType, length: content.length },
    },
  });

  return getInvestigationDetail(sessionId);
}

function csvEscape(value: string | number | null | undefined): string {
  const raw = value == null ? '' : String(value);
  if (/[",\n\r]/.test(raw)) return `"${raw.replace(/"/g, '""')}"`;
  return raw;
}

export async function exportAssistanceHistoryCsv(
  filters: SafetyAssistanceHistoryFilters,
  actorUserId?: string,
): Promise<{ csv: string; rowCount: number }> {
  const where = buildHistoryWhere({ ...filters, historyOnly: filters.historyOnly ?? true });
  const sessions = await prisma.safetyAssistanceSession.findMany({
    where,
    include: sessionInclude,
    orderBy: { requestedAt: 'desc' },
    take: MAX_EXPORT_ROWS,
  });

  const header = [
    'session_id',
    'status',
    'priority',
    'customer_id',
    'customer_name',
    'customer_phone',
    'ride_id',
    'ride_number',
    'operator_id',
    'operator_name',
    'city',
    'requested_at',
    'assigned_at',
    'closed_at',
    'response_seconds',
    'handle_seconds',
    'closed_reason',
    'linked_incident_id',
    'resolution_notes',
  ];

  const rows = sessions.map((s) => {
    const dto = toSessionDto(s, { includeSensitive: true });
    const customerName = [dto.customer?.firstName, dto.customer?.lastName].filter(Boolean).join(' ');
    return [
      dto.id,
      dto.status,
      dto.priority,
      dto.customerId,
      customerName,
      dto.customer?.phone ?? '',
      dto.rideId,
      dto.ride?.rideNumber ?? '',
      dto.assignedOperatorId ?? '',
      dto.operator?.displayName ?? '',
      dto.city ?? '',
      dto.requestedAt,
      dto.assignedAt ?? '',
      dto.closedAt ?? '',
      dto.responseSeconds ?? '',
      dto.handleSeconds ?? '',
      dto.closedReason ?? '',
      dto.linkedIncidentId ?? '',
      dto.resolutionNotes ?? '',
    ]
      .map(csvEscape)
      .join(',');
  });

  if (actorUserId) {
    await prisma.auditLog.create({
      data: {
        actorId: actorUserId,
        action: 'safety_assistance.history.export',
        entityType: 'SafetyAssistanceSession',
        metadata: {
          rowCount: sessions.length,
          truncated: sessions.length >= MAX_EXPORT_ROWS,
          filters: {
            status: filters.status,
            from: filters.from,
            to: filters.to,
            city: filters.city,
            operatorId: filters.operatorId,
            escalated: filters.escalated,
            q: filters.q,
          },
        },
      },
    });
  }

  return {
    csv: [header.join(','), ...rows].join('\n'),
    rowCount: sessions.length,
  };
}

/** Pure helpers exported for unit tests. */
export const historyTestUtils = {
  computeResponseSeconds,
  computeHandleSeconds,
  average,
  startOfIstDay,
  endOfIstDay,
  MAX_EXPORT_ROWS,
};

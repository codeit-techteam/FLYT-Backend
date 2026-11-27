import {
  Prisma,
  SafetyReportCategory,
  SafetyReportContactMethod,
  SafetyReportEventType,
  SafetyReportNoteType,
  SafetyReportReporterRole,
  SafetyReportSeverity,
  SafetyReportStatus,
  UserType,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';
import { getSocketGateway } from '../../config/socket';
import { logger } from '../../config/logger';
import { enqueuePush } from '../../infrastructure/queues/notification.queue';

const CATEGORY_MAP: Record<string, SafetyReportCategory> = {
  safety_concern: SafetyReportCategory.SAFETY_CONCERN,
  accident_injury: SafetyReportCategory.ACCIDENT_INJURY,
  rider_behavior: SafetyReportCategory.RIDER_BEHAVIOR,
  harassment: SafetyReportCategory.HARASSMENT,
  medical_emergency: SafetyReportCategory.MEDICAL_EMERGENCY,
  theft: SafetyReportCategory.THEFT,
  threat: SafetyReportCategory.THREAT,
  vehicle_issue: SafetyReportCategory.VEHICLE_ISSUE,
  route_location: SafetyReportCategory.ROUTE_LOCATION,
  other: SafetyReportCategory.OTHER,
  SAFETY_CONCERN: SafetyReportCategory.SAFETY_CONCERN,
  ACCIDENT_INJURY: SafetyReportCategory.ACCIDENT_INJURY,
  RIDER_BEHAVIOR: SafetyReportCategory.RIDER_BEHAVIOR,
  HARASSMENT: SafetyReportCategory.HARASSMENT,
  MEDICAL_EMERGENCY: SafetyReportCategory.MEDICAL_EMERGENCY,
  THEFT: SafetyReportCategory.THEFT,
  THREAT: SafetyReportCategory.THREAT,
  VEHICLE_ISSUE: SafetyReportCategory.VEHICLE_ISSUE,
  ROUTE_LOCATION: SafetyReportCategory.ROUTE_LOCATION,
  OTHER: SafetyReportCategory.OTHER,
};

const CONTACT_MAP: Record<string, SafetyReportContactMethod> = {
  phone: SafetyReportContactMethod.PHONE,
  email: SafetyReportContactMethod.EMAIL,
  in_app: SafetyReportContactMethod.IN_APP,
  PHONE: SafetyReportContactMethod.PHONE,
  EMAIL: SafetyReportContactMethod.EMAIL,
  IN_APP: SafetyReportContactMethod.IN_APP,
};

const CATEGORY_TO_CLIENT: Record<SafetyReportCategory, string> = {
  SAFETY_CONCERN: 'safety_concern',
  ACCIDENT_INJURY: 'accident_injury',
  RIDER_BEHAVIOR: 'rider_behavior',
  HARASSMENT: 'harassment',
  MEDICAL_EMERGENCY: 'medical_emergency',
  THEFT: 'theft',
  THREAT: 'threat',
  VEHICLE_ISSUE: 'vehicle_issue',
  ROUTE_LOCATION: 'route_location',
  OTHER: 'other',
};

const CONTACT_TO_CLIENT: Record<SafetyReportContactMethod, string> = {
  PHONE: 'phone',
  EMAIL: 'email',
  IN_APP: 'in_app',
};

const DEFAULT_SEVERITY: Record<SafetyReportCategory, SafetyReportSeverity> = {
  THREAT: SafetyReportSeverity.CRITICAL,
  MEDICAL_EMERGENCY: SafetyReportSeverity.CRITICAL,
  ACCIDENT_INJURY: SafetyReportSeverity.HIGH,
  HARASSMENT: SafetyReportSeverity.HIGH,
  THEFT: SafetyReportSeverity.HIGH,
  SAFETY_CONCERN: SafetyReportSeverity.MEDIUM,
  RIDER_BEHAVIOR: SafetyReportSeverity.MEDIUM,
  VEHICLE_ISSUE: SafetyReportSeverity.MEDIUM,
  ROUTE_LOCATION: SafetyReportSeverity.LOW,
  OTHER: SafetyReportSeverity.LOW,
};

const SEVERITY_RANK: Record<SafetyReportSeverity, number> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  CRITICAL: 4,
};

/** Controlled lifecycle — frontend cannot jump arbitrarily. */
const ALLOWED_TRANSITIONS: Record<SafetyReportStatus, SafetyReportStatus[]> = {
  SUBMITTED: [
    SafetyReportStatus.ACKNOWLEDGED,
    SafetyReportStatus.UNDER_REVIEW,
    SafetyReportStatus.UNDER_INVESTIGATION,
    SafetyReportStatus.REJECTED,
  ],
  ACKNOWLEDGED: [
    SafetyReportStatus.UNDER_REVIEW,
    SafetyReportStatus.UNDER_INVESTIGATION,
    SafetyReportStatus.NEEDS_INFO,
    SafetyReportStatus.REJECTED,
  ],
  UNDER_REVIEW: [
    SafetyReportStatus.UNDER_INVESTIGATION,
    SafetyReportStatus.NEEDS_INFO,
    SafetyReportStatus.ESCALATED,
    SafetyReportStatus.RESOLVED,
    SafetyReportStatus.REJECTED,
  ],
  UNDER_INVESTIGATION: [
    SafetyReportStatus.NEEDS_INFO,
    SafetyReportStatus.ESCALATED,
    SafetyReportStatus.RESOLVED,
    SafetyReportStatus.REJECTED,
  ],
  NEEDS_INFO: [
    SafetyReportStatus.UNDER_REVIEW,
    SafetyReportStatus.UNDER_INVESTIGATION,
    SafetyReportStatus.ESCALATED,
  ],
  ESCALATED: [SafetyReportStatus.UNDER_INVESTIGATION, SafetyReportStatus.RESOLVED],
  RESOLVED: [SafetyReportStatus.CLOSED, SafetyReportStatus.UNDER_INVESTIGATION],
  CLOSED: [SafetyReportStatus.UNDER_INVESTIGATION],
  REJECTED: [SafetyReportStatus.UNDER_INVESTIGATION],
};

export interface CreateSafetyReportInput {
  userId: string;
  userType: 'CUSTOMER' | 'PILOT';
  customerId?: string | null;
  pilotId?: string | null;
  category: string;
  description: string;
  rideId?: string;
  occurredAt?: string;
  preferredContactMethod?: string;
  evidenceUri?: string;
  latitude?: number;
  longitude?: number;
  accuracy?: number;
  idempotencyKey?: string;
  subjectCustomerId?: string;
  subjectPilotId?: string;
}

export interface AdminListFilters {
  status?: SafetyReportStatus;
  severity?: SafetyReportSeverity;
  category?: SafetyReportCategory;
  reporterRole?: SafetyReportReporterRole;
  assignedToAdminId?: string | null;
  cityId?: string;
  q?: string;
  rideRelated?: boolean;
  from?: Date;
  to?: Date;
  sort?: 'newest' | 'oldest' | 'severity' | 'updated' | 'pending_longest';
  limit?: number;
  offset?: number;
}

function generateReportNumber(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  for (let i = 0; i < 10; i += 1) {
    suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return `RPT${suffix}`;
}

function displayName(first?: string | null, last?: string | null): string | null {
  const name = [first, last].filter(Boolean).join(' ').trim();
  return name || null;
}

type ReportRow = {
  id: string;
  reportNumber: string;
  userId: string;
  reporterRole: SafetyReportReporterRole;
  customerId: string | null;
  pilotId: string | null;
  subjectCustomerId: string | null;
  subjectPilotId: string | null;
  rideId: string | null;
  cityId: string | null;
  category: SafetyReportCategory;
  description: string;
  preferredContactMethod: SafetyReportContactMethod;
  status: SafetyReportStatus;
  severity: SafetyReportSeverity;
  occurredAt: Date | null;
  latitude: Prisma.Decimal | null;
  longitude: Prisma.Decimal | null;
  accuracy: Prisma.Decimal | null;
  evidenceUri: string | null;
  adminNotes: string | null;
  reviewedByAdminId: string | null;
  assignedToAdminId: string | null;
  reviewedAt: Date | null;
  acknowledgedAt: Date | null;
  investigationStartedAt: Date | null;
  escalatedAt: Date | null;
  resolvedAt: Date | null;
  closedAt: Date | null;
  escalateReason: string | null;
  resolutionCategory: string | null;
  resolutionSummary: string | null;
  actionTaken: string | null;
  createdAt: Date;
  updatedAt: Date;
};

function toDto(row: ReportRow, extras?: Record<string, unknown>) {
  return {
    id: row.id,
    reportNumber: row.reportNumber,
    referenceId: row.reportNumber,
    userId: row.userId,
    reporterRole: row.reporterRole,
    customerId: row.customerId,
    pilotId: row.pilotId,
    subjectCustomerId: row.subjectCustomerId,
    subjectPilotId: row.subjectPilotId,
    category: CATEGORY_TO_CLIENT[row.category],
    categoryRaw: row.category,
    description: row.description,
    tripId: row.rideId ?? undefined,
    rideId: row.rideId,
    cityId: row.cityId,
    occurredAt: row.occurredAt?.toISOString() ?? undefined,
    preferredContactMethod: CONTACT_TO_CLIENT[row.preferredContactMethod],
    status: row.status,
    severity: row.severity,
    evidenceUri: row.evidenceUri ?? undefined,
    locationAttached: row.latitude != null && row.longitude != null,
    latitude: row.latitude != null ? Number(row.latitude) : null,
    longitude: row.longitude != null ? Number(row.longitude) : null,
    accuracy: row.accuracy != null ? Number(row.accuracy) : null,
    adminNotes: row.adminNotes,
    reviewedByAdminId: row.reviewedByAdminId,
    assignedToAdminId: row.assignedToAdminId,
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
    acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
    investigationStartedAt: row.investigationStartedAt?.toISOString() ?? null,
    escalatedAt: row.escalatedAt?.toISOString() ?? null,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    closedAt: row.closedAt?.toISOString() ?? null,
    escalateReason: row.escalateReason,
    resolutionCategory: row.resolutionCategory,
    resolutionSummary: row.resolutionSummary,
    actionTaken: row.actionTaken,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    isDemo: false,
    ...extras,
  };
}

function assertTransition(from: SafetyReportStatus, to: SafetyReportStatus) {
  const allowed = ALLOWED_TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    throw AppError.badRequest(`Cannot transition report from ${from} to ${to}`);
  }
}

async function recordEvent(input: {
  reportId: string;
  eventType: SafetyReportEventType;
  actorId?: string | null;
  actorRole?: string | null;
  description?: string;
  previousValue?: string | null;
  newValue?: string | null;
  metadata?: Prisma.InputJsonValue;
}) {
  await prisma.safetyIncidentReportEvent.create({
    data: {
      reportId: input.reportId,
      eventType: input.eventType,
      actorId: input.actorId ?? null,
      actorRole: input.actorRole ?? null,
      description: input.description ?? null,
      previousValue: input.previousValue ?? null,
      newValue: input.newValue ?? null,
      metadata: input.metadata ?? undefined,
    },
  });
}

async function writeAudit(input: {
  actorId?: string | null;
  action: string;
  entityId: string;
  metadata?: Prisma.InputJsonValue;
}) {
  try {
    await prisma.auditLog.create({
      data: {
        actorId: input.actorId ?? null,
        action: input.action,
        entityType: 'SafetyIncidentReport',
        entityId: input.entityId,
        metadata: input.metadata ?? undefined,
      },
    });
  } catch (err) {
    logger.warn({ err, action: input.action }, 'Failed to write safety report audit log');
  }
}

function emitReportUpdate(payload: Record<string, unknown>) {
  try {
    getSocketGateway()?.emitToAdmin('admin:safety-report:updated', payload);
  } catch (err) {
    logger.warn({ err }, 'Failed to emit safety report update event');
  }
}

async function notifyAssignee(adminUserId: string, reportNumber: string, reportId: string) {
  try {
    await enqueuePush({
      userId: adminUserId,
      title: 'Safety report assigned',
      body: `${reportNumber} was assigned to you for investigation.`,
      data: { type: 'safety_report_assigned', reportId, reportNumber },
      idempotencyKey: `safety-report-assign-${reportId}-${adminUserId}`,
    });
  } catch (err) {
    logger.warn({ err, reportId }, 'Failed to enqueue safety report assignment push');
  }
}

async function notifyReporterResolution(userId: string, reportNumber: string, reportId: string) {
  try {
    await enqueuePush({
      userId,
      title: 'Safety report update',
      body: `Your report ${reportNumber} has been resolved.`,
      data: { type: 'safety_report_resolved', reportId, reportNumber },
      idempotencyKey: `safety-report-resolved-${reportId}`,
    });
  } catch (err) {
    logger.warn({ err, reportId }, 'Failed to enqueue reporter resolution push');
  }
}

async function enrichPartyNames(rows: ReportRow[]) {
  const customerIds = new Set<string>();
  const pilotIds = new Set<string>();
  const adminIds = new Set<string>();
  for (const r of rows) {
    if (r.customerId) customerIds.add(r.customerId);
    if (r.pilotId) pilotIds.add(r.pilotId);
    if (r.subjectCustomerId) customerIds.add(r.subjectCustomerId);
    if (r.subjectPilotId) pilotIds.add(r.subjectPilotId);
    if (r.assignedToAdminId) adminIds.add(r.assignedToAdminId);
  }

  const [customers, pilots, admins, operators] = await Promise.all([
    customerIds.size
      ? prisma.customer.findMany({
          where: { id: { in: [...customerIds] } },
          select: { id: true, customerNumber: true, firstName: true, lastName: true },
        })
      : Promise.resolve([]),
    pilotIds.size
      ? prisma.pilot.findMany({
          where: { id: { in: [...pilotIds] } },
          select: {
            id: true,
            pilotNumber: true,
            firstName: true,
            lastName: true,
            city: true,
          },
        })
      : Promise.resolve([]),
    adminIds.size
      ? prisma.admin.findMany({
          where: { userId: { in: [...adminIds] } },
          select: { userId: true, firstName: true, lastName: true },
        })
      : Promise.resolve([]),
    adminIds.size
      ? prisma.safetyOperator.findMany({
          where: { userId: { in: [...adminIds] } },
          select: { userId: true, displayName: true },
        })
      : Promise.resolve([]),
  ]);

  const customerMap = new Map(
    customers.map((c) => [
      c.id,
      { name: displayName(c.firstName, c.lastName), number: c.customerNumber },
    ]),
  );
  const pilotMap = new Map(
    pilots.map((p) => [
      p.id,
      {
        name: displayName(p.firstName, p.lastName),
        city: p.city,
        number: p.pilotNumber,
      },
    ]),
  );
  const adminMap = new Map(
    admins.map((a) => [a.userId, displayName(a.firstName, a.lastName)]),
  );
  const opMap = new Map(operators.map((o) => [o.userId, o.displayName]));

  return rows.map((row) => {
    const reporterName =
      row.reporterRole === SafetyReportReporterRole.CUSTOMER
        ? customerMap.get(row.customerId ?? '')?.name ?? null
        : pilotMap.get(row.pilotId ?? '')?.name ?? null;
    const reporterPublicId =
      row.reporterRole === SafetyReportReporterRole.CUSTOMER
        ? customerMap.get(row.customerId ?? '')?.number ?? null
        : pilotMap.get(row.pilotId ?? '')?.number ?? null;

    let inferredSubject: string | null =
      (row.subjectCustomerId != null
        ? customerMap.get(row.subjectCustomerId)?.name ?? null
        : null) ??
      (row.subjectPilotId != null ? pilotMap.get(row.subjectPilotId)?.name ?? null : null);
    let subjectPublicId: string | null =
      (row.subjectCustomerId != null
        ? customerMap.get(row.subjectCustomerId)?.number ?? null
        : null) ??
      (row.subjectPilotId != null ? pilotMap.get(row.subjectPilotId)?.number ?? null : null);

    if (!inferredSubject) {
      if (row.reporterRole === SafetyReportReporterRole.CUSTOMER && row.pilotId) {
        inferredSubject = pilotMap.get(row.pilotId)?.name ?? null;
        subjectPublicId = pilotMap.get(row.pilotId)?.number ?? null;
      } else if (row.reporterRole === SafetyReportReporterRole.PILOT && row.customerId) {
        inferredSubject = customerMap.get(row.customerId)?.name ?? null;
        subjectPublicId = customerMap.get(row.customerId)?.number ?? null;
      }
    }

    const cityHint =
      row.reporterRole === SafetyReportReporterRole.PILOT
        ? pilotMap.get(row.pilotId ?? '')?.city ?? null
        : pilotMap.get(row.subjectPilotId ?? row.pilotId ?? '')?.city ?? null;

    return toDto(row, {
      reporterName,
      reporterPublicId,
      subjectName: inferredSubject ?? null,
      subjectPublicId,
      assignedToName:
        (row.assignedToAdminId &&
          (opMap.get(row.assignedToAdminId) || adminMap.get(row.assignedToAdminId))) ||
        null,
      cityName: cityHint,
    });
  });
}

export class SafetyReportsService {
  async create(input: CreateSafetyReportInput) {
    const description = input.description?.trim() ?? '';
    if (description.length < 10) {
      throw AppError.badRequest('Describe what happened (at least 10 characters).');
    }
    if (description.length > 4000) {
      throw AppError.badRequest('Description is too long.');
    }

    const category = CATEGORY_MAP[input.category];
    if (!category) {
      throw AppError.badRequest('Invalid incident category.');
    }

    const preferredContactMethod =
      CONTACT_MAP[input.preferredContactMethod ?? 'in_app'] ??
      SafetyReportContactMethod.IN_APP;

    if (input.idempotencyKey) {
      const existing = await prisma.safetyIncidentReport.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      if (existing) {
        return { report: toDto(existing as ReportRow), duplicated: true };
      }
    }

    let cityId: string | null = null;
    let rideCustomerId = input.customerId ?? null;
    let ridePilotId = input.pilotId ?? null;
    let subjectCustomerId = input.subjectCustomerId ?? null;
    let subjectPilotId = input.subjectPilotId ?? null;

    if (input.rideId) {
      const ride = await prisma.ride.findUnique({
        where: { id: input.rideId },
        select: {
          id: true,
          customerId: true,
          pilotId: true,
          zoneId: true,
          zone: { select: { cityId: true } },
        },
      });
      if (!ride) throw AppError.notFound('Ride not found');
      const ownsRide =
        (input.userType === UserType.CUSTOMER && ride.customerId === input.customerId) ||
        (input.userType === UserType.PILOT && ride.pilotId === input.pilotId);
      if (!ownsRide) {
        throw AppError.forbidden('Ride is not associated with this account');
      }
      rideCustomerId = ride.customerId;
      ridePilotId = ride.pilotId;
      cityId = ride.zone?.cityId ?? null;
      // Infer subject as the other party on the ride (allegation only).
      if (input.userType === UserType.CUSTOMER) {
        subjectPilotId = subjectPilotId ?? ride.pilotId;
      } else {
        subjectCustomerId = subjectCustomerId ?? ride.customerId;
      }
    }

    if (
      (input.latitude == null) !== (input.longitude == null) ||
      (input.latitude != null &&
        (input.latitude < -90 ||
          input.latitude > 90 ||
          input.longitude! < -180 ||
          input.longitude! > 180))
    ) {
      throw AppError.badRequest('Invalid coordinates');
    }

    const reporterRole =
      input.userType === UserType.PILOT
        ? SafetyReportReporterRole.PILOT
        : SafetyReportReporterRole.CUSTOMER;

    const severity = DEFAULT_SEVERITY[category];

    let reportNumber = generateReportNumber();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const created = await prisma.$transaction(async (tx) => {
          const report = await tx.safetyIncidentReport.create({
            data: {
              reportNumber,
              userId: input.userId,
              reporterRole,
              customerId: rideCustomerId,
              pilotId: ridePilotId,
              subjectCustomerId,
              subjectPilotId,
              rideId: input.rideId ?? null,
              cityId,
              category,
              description,
              preferredContactMethod,
              status: SafetyReportStatus.SUBMITTED,
              severity,
              occurredAt: input.occurredAt ? new Date(input.occurredAt) : new Date(),
              latitude: input.latitude ?? null,
              longitude: input.longitude ?? null,
              accuracy: input.accuracy ?? null,
              evidenceUri: input.evidenceUri?.slice(0, 2048) ?? null,
              idempotencyKey: input.idempotencyKey ?? null,
            },
          });

          await tx.safetyIncidentReportEvent.create({
            data: {
              reportId: report.id,
              eventType: SafetyReportEventType.CREATED,
              actorId: input.userId,
              actorRole: reporterRole,
              description: 'Safety incident report submitted',
              newValue: SafetyReportStatus.SUBMITTED,
              metadata: { category, severity, reportNumber },
            },
          });

          await tx.auditLog.create({
            data: {
              actorId: input.userId,
              action: 'safety_report.created',
              entityType: 'SafetyIncidentReport',
              entityId: report.id,
              metadata: { reportNumber, category, severity, reporterRole },
            },
          });

          return report;
        });

        try {
          getSocketGateway()?.emitToAdmin('admin:safety-report:created', {
            reportId: created.id,
            reportNumber: created.reportNumber,
            category: created.category,
            severity: created.severity,
            reporterRole: created.reporterRole,
            status: created.status,
            createdAt: created.createdAt.toISOString(),
          });
        } catch (err) {
          logger.warn({ err, reportId: created.id }, 'Failed to emit safety report admin event');
        }

        if (severity === SafetyReportSeverity.CRITICAL || severity === SafetyReportSeverity.HIGH) {
          try {
            // Notify admins with active device tokens via a lightweight broadcast pattern:
            // we enqueue to SafetyOperators who can handle SOS/assistance (closest existing roster).
            const operators = await prisma.safetyOperator.findMany({
              where: { suspendedAt: null },
              select: { userId: true },
              take: 25,
            });
            await Promise.all(
              operators.map((op) =>
                enqueuePush({
                  userId: op.userId,
                  title:
                    severity === SafetyReportSeverity.CRITICAL
                      ? 'Critical safety report'
                      : 'High-priority safety report',
                  body: `${created.reportNumber} · ${CATEGORY_TO_CLIENT[category].replaceAll('_', ' ')}`,
                  data: {
                    type: 'safety_report_critical',
                    reportId: created.id,
                    reportNumber: created.reportNumber,
                    severity,
                  },
                  idempotencyKey: `safety-report-alert-${created.id}-${op.userId}`,
                }).catch(() => undefined),
              ),
            );
          } catch (err) {
            logger.warn({ err, reportId: created.id }, 'Failed to notify operators of critical report');
          }
        }

        return { report: toDto(created as ReportRow), duplicated: false };
      } catch (err) {
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002'
        ) {
          const target = Array.isArray(err.meta?.target)
            ? (err.meta?.target as string[]).join(',')
            : String(err.meta?.target ?? '');
          if (target.includes('idempotency')) {
            const existing = await prisma.safetyIncidentReport.findUnique({
              where: { idempotencyKey: input.idempotencyKey! },
            });
            if (existing) return { report: toDto(existing as ReportRow), duplicated: true };
          }
          reportNumber = generateReportNumber();
          continue;
        }
        throw err;
      }
    }

    throw new AppError('Unable to create safety report', 500, 'INTERNAL_ERROR');
  }

  async listForUser(userId: string, options?: { limit?: number; offset?: number }) {
    const limit = Math.min(Math.max(options?.limit ?? 50, 1), 100);
    const offset = Math.max(options?.offset ?? 0, 0);
    const rows = await prisma.safetyIncidentReport.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: offset,
    });
    return rows.map((r) => toDto(r as ReportRow));
  }

  async getForUser(reportId: string, userId: string) {
    const row = await prisma.safetyIncidentReport.findFirst({
      where: { id: reportId, userId },
    });
    if (!row) throw AppError.notFound('Safety report not found');
    return toDto(row as ReportRow);
  }

  private buildAdminWhere(filters: AdminListFilters = {}): Prisma.SafetyIncidentReportWhereInput {
    const where: Prisma.SafetyIncidentReportWhereInput = {};
    if (filters.status) where.status = filters.status;
    if (filters.severity) where.severity = filters.severity;
    if (filters.category) where.category = filters.category;
    if (filters.reporterRole) where.reporterRole = filters.reporterRole;
    if (filters.cityId) where.cityId = filters.cityId;
    if (filters.assignedToAdminId === null) {
      where.assignedToAdminId = null;
    } else if (filters.assignedToAdminId) {
      where.assignedToAdminId = filters.assignedToAdminId;
    }
    if (filters.rideRelated === true) where.rideId = { not: null };
    if (filters.rideRelated === false) where.rideId = null;
    if (filters.from || filters.to) {
      where.createdAt = {};
      if (filters.from) where.createdAt.gte = filters.from;
      if (filters.to) where.createdAt.lte = filters.to;
    }
    if (filters.q?.trim()) {
      const q = filters.q.trim();
      const or: Prisma.SafetyIncidentReportWhereInput[] = [
        { reportNumber: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
      ];
      const uuidLike =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(q);
      if (uuidLike) {
        or.push({ id: q }, { rideId: q }, { customerId: q }, { pilotId: q }, { userId: q });
      }
      where.OR = or;
    }
    return where;
  }

  private buildOrderBy(
    sort?: AdminListFilters['sort'],
  ): Prisma.SafetyIncidentReportOrderByWithRelationInput | Prisma.SafetyIncidentReportOrderByWithRelationInput[] {
    switch (sort) {
      case 'oldest':
        return { createdAt: 'asc' };
      case 'updated':
        return { updatedAt: 'desc' };
      case 'pending_longest':
        return [{ status: 'asc' }, { createdAt: 'asc' }];
      case 'severity':
        // Prisma enum order is declaration order; CRITICAL first via desc on enum is unreliable —
        // sort by createdAt desc then severity in memory for small pages; use severity desc as approx.
        return [{ severity: 'desc' }, { createdAt: 'desc' }];
      case 'newest':
      default:
        return { createdAt: 'desc' };
    }
  }

  async listForAdmin(filters: AdminListFilters = {}) {
    const limit = Math.min(Math.max(filters.limit ?? 25, 1), 100);
    const offset = Math.max(filters.offset ?? 0, 0);
    const where = this.buildAdminWhere(filters);

    const [rows, total] = await Promise.all([
      prisma.safetyIncidentReport.findMany({
        where,
        orderBy: this.buildOrderBy(filters.sort),
        take: limit,
        skip: offset,
      }),
      prisma.safetyIncidentReport.count({ where }),
    ]);

    let items = await enrichPartyNames(rows as ReportRow[]);
    if (filters.sort === 'severity') {
      items = [...items].sort(
        (a, b) =>
          (SEVERITY_RANK[b.severity as SafetyReportSeverity] ?? 0) -
            (SEVERITY_RANK[a.severity as SafetyReportSeverity] ?? 0) ||
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );
    }

    return { items, total, limit, offset };
  }

  /** @deprecated Prefer listForAdmin with pagination — kept for thin callers. */
  async listForAdminLegacy(options?: { status?: SafetyReportStatus; limit?: number; offset?: number }) {
    const result = await this.listForAdmin({
      status: options?.status,
      limit: options?.limit,
      offset: options?.offset,
    });
    return result.items;
  }

  async getMetrics(filters?: { from?: Date; to?: Date }) {
    const where: Prisma.SafetyIncidentReportWhereInput = {};
    if (filters?.from || filters?.to) {
      where.createdAt = {};
      if (filters.from) where.createdAt.gte = filters.from;
      if (filters.to) where.createdAt.lte = filters.to;
    }

    const [
      total,
      submitted,
      acknowledged,
      underReview,
      underInvestigation,
      needsInfo,
      escalated,
      resolved,
      closed,
      rejected,
      critical,
      high,
    ] = await Promise.all([
      prisma.safetyIncidentReport.count({ where }),
      prisma.safetyIncidentReport.count({ where: { ...where, status: SafetyReportStatus.SUBMITTED } }),
      prisma.safetyIncidentReport.count({ where: { ...where, status: SafetyReportStatus.ACKNOWLEDGED } }),
      prisma.safetyIncidentReport.count({ where: { ...where, status: SafetyReportStatus.UNDER_REVIEW } }),
      prisma.safetyIncidentReport.count({
        where: { ...where, status: SafetyReportStatus.UNDER_INVESTIGATION },
      }),
      prisma.safetyIncidentReport.count({ where: { ...where, status: SafetyReportStatus.NEEDS_INFO } }),
      prisma.safetyIncidentReport.count({ where: { ...where, status: SafetyReportStatus.ESCALATED } }),
      prisma.safetyIncidentReport.count({ where: { ...where, status: SafetyReportStatus.RESOLVED } }),
      prisma.safetyIncidentReport.count({ where: { ...where, status: SafetyReportStatus.CLOSED } }),
      prisma.safetyIncidentReport.count({ where: { ...where, status: SafetyReportStatus.REJECTED } }),
      prisma.safetyIncidentReport.count({
        where: { ...where, severity: SafetyReportSeverity.CRITICAL },
      }),
      prisma.safetyIncidentReport.count({ where: { ...where, severity: SafetyReportSeverity.HIGH } }),
    ]);

    return {
      total,
      newUnreviewed: submitted,
      acknowledged,
      underReview,
      underInvestigation: underInvestigation + underReview,
      awaitingInformation: needsInfo,
      escalated,
      resolved,
      closed,
      rejected,
      criticalHigh: critical + high,
      critical,
      high,
    };
  }

  async getAnalytics(filters?: { from?: Date; to?: Date }) {
    const where: Prisma.SafetyIncidentReportWhereInput = {};
    if (filters?.from || filters?.to) {
      where.createdAt = {};
      if (filters.from) where.createdAt.gte = filters.from;
      if (filters.to) where.createdAt.lte = filters.to;
    }

    const [byCategory, bySeverity, byReporterRole, byStatus, total] = await Promise.all([
      prisma.safetyIncidentReport.groupBy({
        by: ['category'],
        where,
        _count: { _all: true },
      }),
      prisma.safetyIncidentReport.groupBy({
        by: ['severity'],
        where,
        _count: { _all: true },
      }),
      prisma.safetyIncidentReport.groupBy({
        by: ['reporterRole'],
        where,
        _count: { _all: true },
      }),
      prisma.safetyIncidentReport.groupBy({
        by: ['status'],
        where,
        _count: { _all: true },
      }),
      prisma.safetyIncidentReport.count({ where }),
    ]);

    const resolvedStatuses: SafetyReportStatus[] = [
      SafetyReportStatus.RESOLVED,
      SafetyReportStatus.CLOSED,
    ];
    const resolvedCount = byStatus
      .filter((s) => resolvedStatuses.includes(s.status))
      .reduce((acc, s) => acc + s._count._all, 0);
    const escalatedCount =
      byStatus.find((s) => s.status === SafetyReportStatus.ESCALATED)?._count._all ?? 0;

    return {
      total,
      resolutionRate: total > 0 ? resolvedCount / total : 0,
      escalationRate: total > 0 ? escalatedCount / total : 0,
      byCategory: byCategory.map((r) => ({
        category: CATEGORY_TO_CLIENT[r.category],
        count: r._count._all,
      })),
      bySeverity: bySeverity.map((r) => ({ severity: r.severity, count: r._count._all })),
      byReporterRole: byReporterRole.map((r) => ({
        reporterRole: r.reporterRole,
        count: r._count._all,
      })),
      byStatus: byStatus.map((r) => ({ status: r.status, count: r._count._all })),
    };
  }

  async getForAdmin(reportId: string, viewerAdminId?: string) {
    const row = await prisma.safetyIncidentReport.findUnique({ where: { id: reportId } });
    if (!row) throw AppError.notFound('Safety report not found');

    const [enriched] = await enrichPartyNames([row as ReportRow]);

    let rideContext: Record<string, unknown> | null = null;
    if (row.rideId) {
      const ride = await prisma.ride.findUnique({
        where: { id: row.rideId },
        include: {
          customer: { select: { id: true, firstName: true, lastName: true } },
          pilot: { select: { id: true, firstName: true, lastName: true, city: true } },
          vehicle: {
            select: {
              id: true,
              make: true,
              model: true,
              color: true,
              plateNumber: true,
            },
          },
          zone: { select: { id: true, name: true, cityId: true } },
        },
      });
      if (ride) {
        rideContext = {
          id: ride.id,
          rideNumber: ride.rideNumber,
          status: ride.status,
          pickupAddress: ride.pickupAddress,
          dropAddress: ride.dropAddress,
          pickupLat: Number(ride.pickupLat),
          pickupLng: Number(ride.pickupLng),
          dropLat: Number(ride.dropLat),
          dropLng: Number(ride.dropLng),
          requestedAt: ride.requestedAt.toISOString(),
          acceptedAt: ride.acceptedAt?.toISOString() ?? null,
          startedAt: ride.startedAt?.toISOString() ?? null,
          completedAt: ride.completedAt?.toISOString() ?? null,
          cancelledAt: ride.cancelledAt?.toISOString() ?? null,
          customer: {
            id: ride.customer.id,
            name: displayName(ride.customer.firstName, ride.customer.lastName),
          },
          pilot: ride.pilot
            ? {
                id: ride.pilot.id,
                name: displayName(ride.pilot.firstName, ride.pilot.lastName),
                city: ride.pilot.city,
              }
            : null,
          vehicle: ride.vehicle
            ? {
                id: ride.vehicle.id,
                make: ride.vehicle.make,
                model: ride.vehicle.model,
                color: ride.vehicle.color,
                plateNumber: ride.vehicle.plateNumber,
              }
            : null,
          zone: ride.zone
            ? { id: ride.zone.id, name: ride.zone.name, cityId: ride.zone.cityId }
            : null,
        };
      }
    }

    const [notes, events] = await Promise.all([
      prisma.safetyIncidentReportNote.findMany({
        where: { reportId },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.safetyIncidentReportEvent.findMany({
        where: { reportId },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    ]);

    const authorIds = [...new Set(notes.map((n) => n.authorId))];
    const actorIds = [...new Set(events.map((e) => e.actorId).filter(Boolean) as string[])];
    const nameIds = [...new Set([...authorIds, ...actorIds])];
    const [admins, operators] = await Promise.all([
      nameIds.length
        ? prisma.admin.findMany({
            where: { userId: { in: nameIds } },
            select: { userId: true, firstName: true, lastName: true },
          })
        : [],
      nameIds.length
        ? prisma.safetyOperator.findMany({
            where: { userId: { in: nameIds } },
            select: { userId: true, displayName: true },
          })
        : [],
    ]);
    const nameMap = new Map<string, string>();
    for (const a of admins) {
      const n = displayName(a.firstName, a.lastName);
      if (n) nameMap.set(a.userId, n);
    }
    for (const o of operators) nameMap.set(o.userId, o.displayName);

    if (viewerAdminId) {
      void recordEvent({
        reportId,
        eventType: SafetyReportEventType.VIEWED,
        actorId: viewerAdminId,
        actorRole: 'ADMIN',
        description: 'Report viewed by admin',
      }).catch(() => undefined);
    }

    return {
      ...enriched,
      rideContext,
      notes: notes.map((n) => ({
        id: n.id,
        noteType: n.noteType,
        body: n.body,
        authorId: n.authorId,
        authorName: nameMap.get(n.authorId) ?? null,
        createdAt: n.createdAt.toISOString(),
      })),
      timeline: events.map((e) => ({
        id: e.id,
        eventType: e.eventType,
        actorId: e.actorId,
        actorRole: e.actorRole,
        actorName: e.actorId ? nameMap.get(e.actorId) ?? null : null,
        description: e.description,
        previousValue: e.previousValue,
        newValue: e.newValue,
        metadata: e.metadata,
        createdAt: e.createdAt.toISOString(),
      })),
    };
  }

  async updateStatus(
    reportId: string,
    adminUserId: string,
    input: { status: SafetyReportStatus; adminNotes?: string; reason?: string },
  ) {
    const existing = await prisma.safetyIncidentReport.findUnique({ where: { id: reportId } });
    if (!existing) throw AppError.notFound('Safety report not found');

    assertTransition(existing.status, input.status);

    const now = new Date();
    const data: Prisma.SafetyIncidentReportUpdateInput = {
      status: input.status,
      adminNotes: input.adminNotes?.trim() || existing.adminNotes,
      reviewedByAdminId: adminUserId,
      reviewedAt: now,
    };

    if (input.status === SafetyReportStatus.ACKNOWLEDGED && !existing.acknowledgedAt) {
      data.acknowledgedAt = now;
    }
    if (
      (input.status === SafetyReportStatus.UNDER_INVESTIGATION ||
        input.status === SafetyReportStatus.UNDER_REVIEW) &&
      !existing.investigationStartedAt
    ) {
      data.investigationStartedAt = now;
    }
    if (input.status === SafetyReportStatus.ESCALATED) {
      data.escalatedAt = now;
      if (input.reason) data.escalateReason = input.reason;
    }
    if (
      input.status === SafetyReportStatus.RESOLVED ||
      input.status === SafetyReportStatus.REJECTED
    ) {
      data.resolvedAt = now;
    }
    if (input.status === SafetyReportStatus.CLOSED) {
      data.closedAt = now;
      if (!existing.resolvedAt) data.resolvedAt = now;
    }
    if (
      input.status === SafetyReportStatus.UNDER_INVESTIGATION &&
      (existing.status === SafetyReportStatus.RESOLVED ||
        existing.status === SafetyReportStatus.CLOSED ||
        existing.status === SafetyReportStatus.REJECTED)
    ) {
      data.resolvedAt = null;
      data.closedAt = null;
    }

    const updated = await prisma.safetyIncidentReport.update({
      where: { id: reportId },
      data,
    });

    const isReopen =
      input.status === SafetyReportStatus.UNDER_INVESTIGATION &&
      (existing.status === SafetyReportStatus.RESOLVED ||
        existing.status === SafetyReportStatus.CLOSED ||
        existing.status === SafetyReportStatus.REJECTED);

    let eventType: SafetyReportEventType = SafetyReportEventType.STATUS_CHANGED;
    if (input.status === SafetyReportStatus.ACKNOWLEDGED) eventType = SafetyReportEventType.ACKNOWLEDGED;
    else if (input.status === SafetyReportStatus.ESCALATED) eventType = SafetyReportEventType.ESCALATED;
    else if (input.status === SafetyReportStatus.RESOLVED) eventType = SafetyReportEventType.RESOLVED;
    else if (input.status === SafetyReportStatus.CLOSED) eventType = SafetyReportEventType.CLOSED;
    else if (input.status === SafetyReportStatus.NEEDS_INFO) eventType = SafetyReportEventType.INFO_REQUESTED;
    else if (isReopen) eventType = SafetyReportEventType.REOPENED;

    await recordEvent({
      reportId,
      eventType,
      actorId: adminUserId,
      actorRole: 'ADMIN',
      description: input.reason || `Status changed to ${input.status}`,
      previousValue: existing.status,
      newValue: input.status,
    });
    await writeAudit({
      actorId: adminUserId,
      action: `safety_report.status.${input.status.toLowerCase()}`,
      entityId: reportId,
      metadata: { from: existing.status, to: input.status, reason: input.reason },
    });

    emitReportUpdate({
      reportId: updated.id,
      reportNumber: updated.reportNumber,
      status: updated.status,
      severity: updated.severity,
      assignedToAdminId: updated.assignedToAdminId,
      updatedAt: updated.updatedAt.toISOString(),
    });

    if (input.status === SafetyReportStatus.RESOLVED || input.status === SafetyReportStatus.CLOSED) {
      void notifyReporterResolution(updated.userId, updated.reportNumber, updated.id);
    }

    return toDto(updated as ReportRow);
  }

  async updateSeverity(
    reportId: string,
    adminUserId: string,
    input: { severity: SafetyReportSeverity; reason: string },
  ) {
    if (!input.reason?.trim()) {
      throw AppError.badRequest('A reason is required when changing severity');
    }
    const existing = await prisma.safetyIncidentReport.findUnique({ where: { id: reportId } });
    if (!existing) throw AppError.notFound('Safety report not found');
    if (existing.severity === input.severity) {
      return toDto(existing as ReportRow);
    }

    const updated = await prisma.safetyIncidentReport.update({
      where: { id: reportId },
      data: { severity: input.severity, reviewedByAdminId: adminUserId, reviewedAt: new Date() },
    });

    await recordEvent({
      reportId,
      eventType: SafetyReportEventType.SEVERITY_CHANGED,
      actorId: adminUserId,
      actorRole: 'ADMIN',
      description: input.reason.trim(),
      previousValue: existing.severity,
      newValue: input.severity,
    });
    await writeAudit({
      actorId: adminUserId,
      action: 'safety_report.severity_changed',
      entityId: reportId,
      metadata: { from: existing.severity, to: input.severity, reason: input.reason },
    });

    emitReportUpdate({
      reportId: updated.id,
      reportNumber: updated.reportNumber,
      status: updated.status,
      severity: updated.severity,
      assignedToAdminId: updated.assignedToAdminId,
      updatedAt: updated.updatedAt.toISOString(),
    });

    if (input.severity === SafetyReportSeverity.CRITICAL) {
      try {
        getSocketGateway()?.emitToAdmin('admin:safety-report:created', {
          reportId: updated.id,
          reportNumber: updated.reportNumber,
          category: updated.category,
          severity: updated.severity,
          reporterRole: updated.reporterRole,
          status: updated.status,
          createdAt: updated.createdAt.toISOString(),
          escalatedSeverity: true,
        });
      } catch {
        /* non-fatal */
      }
    }

    return toDto(updated as ReportRow);
  }

  async assign(
    reportId: string,
    adminUserId: string,
    input: { assignedToAdminId: string | null; reason?: string },
  ) {
    const existing = await prisma.safetyIncidentReport.findUnique({ where: { id: reportId } });
    if (!existing) throw AppError.notFound('Safety report not found');

    if (input.assignedToAdminId) {
      const assignee = await prisma.user.findFirst({
        where: { id: input.assignedToAdminId, userType: UserType.ADMIN, deletedAt: null },
      });
      if (!assignee) throw AppError.badRequest('Assignee must be an active admin user');
    }

    const updated = await prisma.safetyIncidentReport.update({
      where: { id: reportId },
      data: {
        assignedToAdminId: input.assignedToAdminId,
        reviewedByAdminId: adminUserId,
        reviewedAt: new Date(),
      },
    });

    const eventType =
      input.assignedToAdminId == null
        ? SafetyReportEventType.UNASSIGNED
        : SafetyReportEventType.ASSIGNED;

    await recordEvent({
      reportId,
      eventType,
      actorId: adminUserId,
      actorRole: 'ADMIN',
      description: input.reason || (input.assignedToAdminId ? 'Report assigned' : 'Report unassigned'),
      previousValue: existing.assignedToAdminId,
      newValue: input.assignedToAdminId,
    });
    await writeAudit({
      actorId: adminUserId,
      action: input.assignedToAdminId ? 'safety_report.assigned' : 'safety_report.unassigned',
      entityId: reportId,
      metadata: {
        from: existing.assignedToAdminId,
        to: input.assignedToAdminId,
        reason: input.reason,
      },
    });

    emitReportUpdate({
      reportId: updated.id,
      reportNumber: updated.reportNumber,
      status: updated.status,
      severity: updated.severity,
      assignedToAdminId: updated.assignedToAdminId,
      updatedAt: updated.updatedAt.toISOString(),
    });

    if (input.assignedToAdminId) {
      void notifyAssignee(input.assignedToAdminId, updated.reportNumber, updated.id);
    }

    return toDto(updated as ReportRow);
  }

  async addNote(
    reportId: string,
    adminUserId: string,
    input: { body: string; noteType?: SafetyReportNoteType },
  ) {
    const body = input.body?.trim() ?? '';
    if (body.length < 1) throw AppError.badRequest('Note body is required');
    if (body.length > 4000) throw AppError.badRequest('Note is too long');

    const existing = await prisma.safetyIncidentReport.findUnique({ where: { id: reportId } });
    if (!existing) throw AppError.notFound('Safety report not found');

    const noteType = input.noteType ?? SafetyReportNoteType.INTERNAL;
    const note = await prisma.safetyIncidentReportNote.create({
      data: {
        reportId,
        authorId: adminUserId,
        noteType,
        body,
      },
    });

    await recordEvent({
      reportId,
      eventType: SafetyReportEventType.NOTE_ADDED,
      actorId: adminUserId,
      actorRole: 'ADMIN',
      description: `Added ${noteType.toLowerCase()} note`,
      metadata: { noteId: note.id, noteType },
    });
    await writeAudit({
      actorId: adminUserId,
      action: 'safety_report.note_added',
      entityId: reportId,
      metadata: { noteId: note.id, noteType },
    });

    return {
      id: note.id,
      noteType: note.noteType,
      body: note.body,
      authorId: note.authorId,
      createdAt: note.createdAt.toISOString(),
    };
  }

  async escalate(reportId: string, adminUserId: string, input: { reason: string }) {
    if (!input.reason?.trim()) throw AppError.badRequest('Escalation reason is required');
    return this.updateStatus(reportId, adminUserId, {
      status: SafetyReportStatus.ESCALATED,
      reason: input.reason.trim(),
    });
  }

  async resolve(
    reportId: string,
    adminUserId: string,
    input: {
      resolutionCategory: string;
      resolutionSummary: string;
      actionTaken?: string;
    },
  ) {
    const category = input.resolutionCategory?.trim();
    const summary = input.resolutionSummary?.trim();
    if (!category) throw AppError.badRequest('Resolution category is required');
    if (!summary || summary.length < 10) {
      throw AppError.badRequest('Resolution summary must be at least 10 characters');
    }

    const existing = await prisma.safetyIncidentReport.findUnique({ where: { id: reportId } });
    if (!existing) throw AppError.notFound('Safety report not found');
    assertTransition(existing.status, SafetyReportStatus.RESOLVED);

    const now = new Date();
    const updated = await prisma.safetyIncidentReport.update({
      where: { id: reportId },
      data: {
        status: SafetyReportStatus.RESOLVED,
        resolutionCategory: category.slice(0, 64),
        resolutionSummary: summary.slice(0, 4000),
        actionTaken: input.actionTaken?.trim().slice(0, 4000) || null,
        resolvedAt: now,
        reviewedByAdminId: adminUserId,
        reviewedAt: now,
      },
    });

    await recordEvent({
      reportId,
      eventType: SafetyReportEventType.RESOLVED,
      actorId: adminUserId,
      actorRole: 'ADMIN',
      description: summary,
      previousValue: existing.status,
      newValue: SafetyReportStatus.RESOLVED,
      metadata: { resolutionCategory: category, actionTaken: input.actionTaken },
    });
    await writeAudit({
      actorId: adminUserId,
      action: 'safety_report.resolved',
      entityId: reportId,
      metadata: { resolutionCategory: category },
    });

    emitReportUpdate({
      reportId: updated.id,
      reportNumber: updated.reportNumber,
      status: updated.status,
      severity: updated.severity,
      assignedToAdminId: updated.assignedToAdminId,
      updatedAt: updated.updatedAt.toISOString(),
    });

    void notifyReporterResolution(updated.userId, updated.reportNumber, updated.id);

    return toDto(updated as ReportRow);
  }

  async close(reportId: string, adminUserId: string, input?: { reason?: string }) {
    return this.updateStatus(reportId, adminUserId, {
      status: SafetyReportStatus.CLOSED,
      reason: input?.reason,
    });
  }

  async reopen(reportId: string, adminUserId: string, input: { reason: string }) {
    if (!input.reason?.trim()) throw AppError.badRequest('Reopen reason is required');
    return this.updateStatus(reportId, adminUserId, {
      status: SafetyReportStatus.UNDER_INVESTIGATION,
      reason: input.reason.trim(),
    });
  }

  async listAssignees() {
    const [operators, activeCounts] = await Promise.all([
      prisma.safetyOperator.findMany({
        where: { suspendedAt: null },
        select: {
          userId: true,
          displayName: true,
          department: true,
          city: true,
          canHandleSos: true,
          canEscalateIncidents: true,
          isSupervisor: true,
          operatorStatus: true,
          isAvailable: true,
        },
        orderBy: { displayName: 'asc' },
      }),
      prisma.safetyIncidentReport.groupBy({
        by: ['assignedToAdminId'],
        where: {
          assignedToAdminId: { not: null },
          status: {
            in: [
              SafetyReportStatus.SUBMITTED,
              SafetyReportStatus.ACKNOWLEDGED,
              SafetyReportStatus.UNDER_REVIEW,
              SafetyReportStatus.UNDER_INVESTIGATION,
              SafetyReportStatus.NEEDS_INFO,
              SafetyReportStatus.ESCALATED,
            ],
          },
        },
        _count: { _all: true },
      }),
    ]);

    const countMap = new Map(
      activeCounts
        .filter((c) => c.assignedToAdminId)
        .map((c) => [c.assignedToAdminId!, c._count._all]),
    );

    return operators.map((op) => ({
      userId: op.userId,
      name: op.displayName,
      role: op.isSupervisor ? 'Supervisor' : 'Safety Officer',
      department: op.department,
      city: op.city,
      status: op.operatorStatus,
      available: op.isAvailable,
      canHandleSos: op.canHandleSos,
      canEscalate: op.canEscalateIncidents,
      activeInvestigations: countMap.get(op.userId) ?? 0,
    }));
  }

  async exportCsv(adminUserId: string, filters: AdminListFilters = {}) {
    const result = await this.listForAdmin({ ...filters, limit: 5000, offset: 0 });
    const header = [
      'reportNumber',
      'category',
      'severity',
      'status',
      'reporterRole',
      'reporterName',
      'subjectName',
      'rideId',
      'cityName',
      'assignedToName',
      'createdAt',
      'updatedAt',
      'resolvedAt',
    ];
    const escape = (v: unknown) => {
      const s = v == null ? '' : String(v);
      if (/[",\n]/.test(s)) return `"${s.replaceAll('"', '""')}"`;
      return s;
    };
    const lines = [header.join(',')];
    for (const item of result.items) {
      lines.push(
        [
          item.reportNumber,
          item.category,
          item.severity,
          item.status,
          item.reporterRole,
          (item as { reporterName?: string }).reporterName,
          (item as { subjectName?: string }).subjectName,
          item.rideId,
          (item as { cityName?: string }).cityName,
          (item as { assignedToName?: string }).assignedToName,
          item.createdAt,
          item.updatedAt,
          item.resolvedAt,
        ]
          .map(escape)
          .join(','),
      );
    }

    try {
      await prisma.auditLog.create({
        data: {
          actorId: adminUserId,
          action: 'safety_report.exported',
          entityType: 'SafetyIncidentReport',
          entityId: null,
          metadata: { count: result.items.length, filters: filters as object },
        },
      });
    } catch (err) {
      logger.warn({ err }, 'Failed to audit safety report export');
    }

    return { csv: lines.join('\n'), count: result.items.length };
  }
}

export const safetyReportsService = new SafetyReportsService();

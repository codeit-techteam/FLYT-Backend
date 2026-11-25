import {
  Prisma,
  SafetyReportCategory,
  SafetyReportContactMethod,
  SafetyReportReporterRole,
  SafetyReportStatus,
  UserType,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';
import { getSocketGateway } from '../../config/socket';
import { logger } from '../../config/logger';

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
}

function generateReportNumber(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  for (let i = 0; i < 10; i += 1) {
    suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return `RPT${suffix}`;
}

function toDto(row: {
  id: string;
  reportNumber: string;
  category: SafetyReportCategory;
  description: string;
  rideId: string | null;
  occurredAt: Date | null;
  preferredContactMethod: SafetyReportContactMethod;
  status: SafetyReportStatus;
  evidenceUri: string | null;
  latitude: Prisma.Decimal | null;
  longitude: Prisma.Decimal | null;
  accuracy: Prisma.Decimal | null;
  createdAt: Date;
  updatedAt: Date;
  resolvedAt: Date | null;
}) {
  return {
    id: row.id,
    reportNumber: row.reportNumber,
    referenceId: row.reportNumber,
    category: CATEGORY_TO_CLIENT[row.category],
    description: row.description,
    tripId: row.rideId ?? undefined,
    rideId: row.rideId,
    occurredAt: row.occurredAt?.toISOString() ?? undefined,
    preferredContactMethod: CONTACT_TO_CLIENT[row.preferredContactMethod],
    status: row.status.toLowerCase(),
    evidenceUri: row.evidenceUri ?? undefined,
    locationAttached: row.latitude != null && row.longitude != null,
    latitude: row.latitude != null ? Number(row.latitude) : null,
    longitude: row.longitude != null ? Number(row.longitude) : null,
    accuracy: row.accuracy != null ? Number(row.accuracy) : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    isDemo: false,
  };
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
        return { report: toDto(existing), duplicated: true };
      }
    }

    if (input.rideId) {
      const ride = await prisma.ride.findUnique({ where: { id: input.rideId } });
      if (!ride) throw AppError.notFound('Ride not found');
      const ownsRide =
        (input.userType === UserType.CUSTOMER && ride.customerId === input.customerId) ||
        (input.userType === UserType.PILOT && ride.pilotId === input.pilotId);
      if (!ownsRide) {
        throw AppError.forbidden('Ride is not associated with this account');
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

    let reportNumber = generateReportNumber();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const created = await prisma.safetyIncidentReport.create({
          data: {
            reportNumber,
            userId: input.userId,
            reporterRole,
            customerId: input.customerId ?? null,
            pilotId: input.pilotId ?? null,
            rideId: input.rideId ?? null,
            category,
            description,
            preferredContactMethod,
            status: SafetyReportStatus.SUBMITTED,
            occurredAt: input.occurredAt ? new Date(input.occurredAt) : new Date(),
            latitude: input.latitude ?? null,
            longitude: input.longitude ?? null,
            accuracy: input.accuracy ?? null,
            evidenceUri: input.evidenceUri?.slice(0, 2048) ?? null,
            idempotencyKey: input.idempotencyKey ?? null,
          },
        });

        try {
          getSocketGateway()?.emitToAdmin('admin:safety-report:created', {
            reportId: created.id,
            reportNumber: created.reportNumber,
            category: created.category,
            reporterRole: created.reporterRole,
            createdAt: created.createdAt.toISOString(),
          });
        } catch (err) {
          logger.warn({ err, reportId: created.id }, 'Failed to emit safety report admin event');
        }

        return { report: toDto(created), duplicated: false };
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
            if (existing) return { report: toDto(existing), duplicated: true };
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
    return rows.map(toDto);
  }

  async getForUser(reportId: string, userId: string) {
    const row = await prisma.safetyIncidentReport.findFirst({
      where: { id: reportId, userId },
    });
    if (!row) throw AppError.notFound('Safety report not found');
    return toDto(row);
  }

  async listForAdmin(options?: {
    status?: SafetyReportStatus;
    limit?: number;
    offset?: number;
  }) {
    const limit = Math.min(Math.max(options?.limit ?? 50, 1), 100);
    const offset = Math.max(options?.offset ?? 0, 0);
    const rows = await prisma.safetyIncidentReport.findMany({
      where: options?.status ? { status: options.status } : undefined,
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: offset,
    });
    return rows.map(toDto);
  }

  async updateStatus(
    reportId: string,
    adminUserId: string,
    input: { status: SafetyReportStatus; adminNotes?: string },
  ) {
    const existing = await prisma.safetyIncidentReport.findUnique({ where: { id: reportId } });
    if (!existing) throw AppError.notFound('Safety report not found');

    const terminal =
      input.status === SafetyReportStatus.RESOLVED ||
      input.status === SafetyReportStatus.CLOSED ||
      input.status === SafetyReportStatus.REJECTED;

    const updated = await prisma.safetyIncidentReport.update({
      where: { id: reportId },
      data: {
        status: input.status,
        adminNotes: input.adminNotes?.trim() || existing.adminNotes,
        reviewedByAdminId: adminUserId,
        reviewedAt: new Date(),
        resolvedAt: terminal ? new Date() : existing.resolvedAt,
      },
    });

    return toDto(updated);
  }
}

export const safetyReportsService = new SafetyReportsService();

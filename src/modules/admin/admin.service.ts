import { Gender } from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';
import { evaluateShePilotEligibility } from '../matching/sheEligibility';

export class AdminService {
  async dashboard() {
    const [ridesToday, activePilots, openSos, pendingPayments, revenueAgg] = await Promise.all([
      prisma.ride.count({
        where: {
          createdAt: { gte: startOfUtcDay() },
        },
      }),
      prisma.pilotAvailability.count({ where: { status: 'ONLINE' } }),
      prisma.sOSIncident.count({
        where: {
          status: {
            in: [
              'OPEN',
              'TRIGGERED',
              'INCIDENT_CREATED',
              'CONTACTS_NOTIFIED',
              'ADMIN_ALERTED',
              'RESPONDER_SEARCHING',
              'RESPONDER_OFFERED',
              'RESPONDER_ACCEPTED',
              'RESPONDER_EN_ROUTE',
              'RESPONDER_ARRIVED',
              'ASSISTANCE_ACTIVE',
              'EMERGENCY_HANDOVER',
              'ACKNOWLEDGED',
              'NO_LOCATION',
              'NO_RESPONDER_AVAILABLE',
              'FALSE_ALARM_REVIEW',
            ],
          },
        },
      }),
      prisma.payment.count({ where: { status: { in: ['PENDING', 'CREATED'] } } }),
      prisma.commission.aggregate({
        _sum: { commissionAmount: true },
        where: { createdAt: { gte: startOfUtcDay() } },
      }),
    ]);

    return {
      ridesToday,
      activePilots,
      openSos,
      pendingPayments,
      commissionToday: Number(revenueAgg._sum.commissionAmount ?? 0),
    };
  }

  async listRides(query: { status?: string; page?: number; limit?: number }) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    const where = query.status ? { status: query.status as never } : {};

    const [items, total] = await Promise.all([
      prisma.ride.findMany({
        where,
        include: {
          customer: { select: { id: true, firstName: true, lastName: true } },
          pilot: { select: { id: true, firstName: true, lastName: true } },
          payment: true,
          commission: true,
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.ride.count({ where }),
    ]);

    return { items, total, page, limit };
  }

  async listPilots(query: { status?: string; page?: number; limit?: number }) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    const where = query.status ? { status: query.status as never } : {};

    const [items, total] = await Promise.all([
      prisma.pilot.findMany({
        where,
        include: {
          user: { select: { phone: true, status: true } },
          availability: true,
          verification: true,
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.pilot.count({ where }),
    ]);

    return { items, total, page, limit };
  }

  async listCustomers(query: { page?: number; limit?: number }) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);

    const [items, total] = await Promise.all([
      prisma.customer.findMany({
        include: {
          user: { select: { phone: true, status: true } },
          modeEligibilities: true,
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.customer.count(),
    ]);

    return { items, total, page, limit };
  }

  async listPayments(query: { page?: number; limit?: number }) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);

    const [items, total] = await Promise.all([
      prisma.payment.findMany({
        include: { ride: { select: { rideNumber: true, status: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.payment.count(),
    ]);

    return { items, total, page, limit };
  }

  async verifyCustomerDob(customerId: string, adminUserId: string) {
    const existing = await prisma.customer.findUnique({ where: { id: customerId } });
    if (!existing) throw AppError.notFound('Customer not found');
    if (!existing.dateOfBirth) {
      throw AppError.validation('Customer has no date of birth on file to verify');
    }

    const { modesService } = await import('../modes/modes.service');
    const age = modesService.ageInYears(existing.dateOfBirth);
    const customer = await prisma.customer.update({
      where: { id: customerId },
      data: { dobVerified: true },
    });

    await prisma.auditLog.create({
      data: {
        actorId: adminUserId,
        action: 'CUSTOMER_DOB_VERIFIED',
        entityType: 'Customer',
        entityId: customerId,
        metadata: {
          ageAtVerification: age,
          silverEligibleAfter: age >= modesService.silverMinAgeYears(),
        },
      },
    });

    return {
      ...customer,
      age,
      silverEligible: modesService.isSilverEligible({
        dateOfBirth: customer.dateOfBirth,
        dobVerified: customer.dobVerified,
      }),
    };
  }

  async getRideDetail(rideId: string) {
    const ride = await prisma.ride.findUnique({
      where: { id: rideId },
      include: {
        customer: true,
        pilot: true,
        vehicle: true,
        fareQuote: { include: { breakdown: true } },
        payment: { include: { refunds: true } },
        commission: true,
        cashCollection: true,
        offers: true,
        events: { orderBy: { createdAt: 'asc' } },
        cancellation: true,
      },
    });
    if (!ride) throw AppError.notFound('Ride not found');
    return ride;
  }

  async getDispatchDiagnostics(rideId: string) {
    const { dispatchService } = await import('../dispatch/dispatch.service');
    return dispatchService.getDispatchDiagnostics(rideId);
  }

  /**
   * Admin-authoritative She Mode eligibility toggle.
   * Only verified ACTIVE FEMALE pilots may be marked sheEligible.
   * Never trust a Pilot self-declared gender alone for matching.
   */
  async setPilotSheEligibility(
    pilotId: string,
    sheEligible: boolean,
    adminUserId: string,
  ) {
    const pilot = await prisma.pilot.findUnique({
      where: { id: pilotId },
      include: { verification: true, availability: true, user: { select: { phone: true } } },
    });
    if (!pilot) throw AppError.notFound('Pilot not found');

    if (sheEligible) {
      if (pilot.gender !== Gender.FEMALE) {
        throw AppError.validation(
          'She Mode eligibility requires an admin-confirmed FEMALE gender on the Pilot profile',
        );
      }
      if (pilot.status !== 'ACTIVE') {
        throw AppError.validation('Pilot must be ACTIVE before granting She Mode eligibility');
      }
      if (pilot.verification?.status !== 'APPROVED') {
        throw AppError.validation('Pilot verification must be APPROVED before She Mode eligibility');
      }
    }

    const updated = await prisma.pilot.update({
      where: { id: pilotId },
      data: { sheEligible },
      include: { verification: true, availability: true },
    });

    await prisma.auditLog.create({
      data: {
        actorId: adminUserId,
        action: sheEligible ? 'PILOT_SHE_ELIGIBILITY_GRANTED' : 'PILOT_SHE_ELIGIBILITY_REVOKED',
        entityType: 'Pilot',
        entityId: pilotId,
        metadata: {
          gender: updated.gender,
          status: updated.status,
          verificationStatus: updated.verification?.status ?? null,
        },
      },
    });

    const eligibility = evaluateShePilotEligibility({
      gender: updated.gender,
      sheEligible: updated.sheEligible,
      status: updated.status,
      verificationStatus: updated.verification?.status ?? null,
      availabilityStatus: updated.availability?.status ?? null,
    });

    return {
      pilotId: updated.id,
      gender: updated.gender,
      status: updated.status,
      sheEligible: updated.sheEligible,
      verificationStatus: updated.verification?.status ?? null,
      currentlyEligibleForSheDispatch: eligibility.eligible,
      exclusionReason: eligibility.reason,
    };
  }
}

function startOfUtcDay(): Date {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export const adminService = new AdminService();

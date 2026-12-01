import {
  LedgerEntryType,
  SosAssignmentStatus,
  SosCompensationApprovalStatus,
  SosCompensationPayoutStatus,
  SosCooldownStatus,
  SosVerificationStatus,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';
import { emitAdminRealtime, emitRealtime, emitRoomRealtime } from '../../config/realtime';
import { recordSosEvent } from './sos.audit';
import { getSosConfig } from './sos.config';

export class SosCompensationService {
  /**
   * Create an estimated compensation record after Admin verifies completion.
   * Never pays on Accept alone.
   */
  async createEstimateForVerifiedAssignment(incidentId: string, adminUserId: string) {
    const assignment = await prisma.sosResponderAssignment.findUnique({
      where: { incidentId },
    });
    if (!assignment) throw AppError.notFound('No responder assignment');
    if (assignment.status !== SosAssignmentStatus.COMPLETED) {
      throw AppError.badRequest('Assignment must be completed before compensation');
    }
    if (!assignment.arrivedAt || !assignment.assistanceCompletedAt) {
      throw AppError.badRequest('Arrival and assistance completion required');
    }

    const existing = await prisma.sosCompensation.findUnique({ where: { incidentId } });
    if (existing) return existing;

    const cfg = await getSosConfig();
    const total = Math.min(cfg.baseRewardInr + cfg.additionalRewardInr, cfg.maxRewardInr);

    const compensation = await prisma.sosCompensation.create({
      data: {
        incidentId,
        responderPilotId: assignment.pilotId,
        baseReward: cfg.baseRewardInr,
        additionalReward: Math.min(cfg.additionalRewardInr, cfg.maxRewardInr - cfg.baseRewardInr),
        totalReward: total,
        currency: 'INR',
        approvalStatus: SosCompensationApprovalStatus.PENDING_APPROVAL,
        payoutStatus: SosCompensationPayoutStatus.PENDING,
      },
    });

    await prisma.sosResponderAssignment.update({
      where: { id: assignment.id },
      data: { verificationStatus: SosVerificationStatus.VERIFIED },
    });

    await recordSosEvent({
      incidentId,
      eventType: 'COMPENSATION_ESTIMATED',
      actorId: adminUserId,
      actorRole: 'ADMIN',
      metadata: { compensationId: compensation.id, totalReward: total },
    });

    return compensation;
  }

  async approve(compensationId: string, adminUserId: string) {
    const compensation = await prisma.sosCompensation.findUnique({
      where: { id: compensationId },
    });
    if (!compensation) throw AppError.notFound('Compensation not found');
    if (compensation.approvalStatus === SosCompensationApprovalStatus.APPROVED) {
      return compensation;
    }
    if (compensation.approvalStatus === SosCompensationApprovalStatus.REJECTED) {
      throw AppError.badRequest('Rejected compensation cannot be approved');
    }

    const cfg = await getSosConfig();
    const now = new Date();

    const updated = await prisma.$transaction(async (tx) => {
      const approved = await tx.sosCompensation.update({
        where: { id: compensationId },
        data: {
          approvalStatus: SosCompensationApprovalStatus.APPROVED,
          approvedBy: adminUserId,
          approvedAt: now,
          payoutStatus: SosCompensationPayoutStatus.PENDING,
        },
      });

      // Ledger entry — never invent money via frontend balances.
      const liability = await tx.ledgerAccount.findFirst({
        where: { code: 'PILOT_PAYABLE' },
      });
      const expense = await tx.ledgerAccount.findFirst({
        where: { code: 'SOS_RESPONDER_EXPENSE' },
      });

      if (liability && expense) {
        await tx.ledgerEntry.createMany({
          data: [
            {
              accountId: expense.id,
              entryType: LedgerEntryType.DEBIT,
              amount: approved.totalReward,
              currency: approved.currency,
              referenceType: 'SOS_COMPENSATION',
              referenceId: approved.id,
              description: `SOS responder compensation ${approved.incidentId}`,
              idempotencyKey: `sos-comp-debit:${approved.id}`,
            },
            {
              accountId: liability.id,
              entryType: LedgerEntryType.CREDIT,
              amount: approved.totalReward,
              currency: approved.currency,
              referenceType: 'SOS_COMPENSATION',
              referenceId: approved.id,
              description: `SOS responder payable ${approved.incidentId}`,
              idempotencyKey: `sos-comp-credit:${approved.id}`,
            },
          ],
        });
      }

      await tx.sosResponderCooldown.create({
        data: {
          pilotId: approved.responderPilotId,
          incidentId: approved.incidentId,
          startsAt: now,
          endsAt: new Date(now.getTime() + cfg.cooldownMinutes * 60 * 1000),
          status: SosCooldownStatus.ACTIVE,
        },
      });

      await tx.sosResponderProfile.updateMany({
        where: { pilotId: approved.responderPilotId },
        data: {
          totalResponses: { increment: 1 },
          verifiedCompletions: { increment: 1 },
        },
      });

      return approved;
    });

    await recordSosEvent({
      incidentId: compensation.incidentId,
      eventType: 'COMPENSATION_APPROVED',
      actorId: adminUserId,
      actorRole: 'ADMIN',
      metadata: { compensationId },
    });

    emitRealtime({ pilotId: compensation.responderPilotId }, 'sos:responder:compensation', {
      compensationId,
      status: 'APPROVED',
      totalReward: Number(updated.totalReward),
      currency: updated.currency,
    });

    return updated;
  }

  async reject(compensationId: string, adminUserId: string, reason?: string) {
    const compensation = await prisma.sosCompensation.findUnique({
      where: { id: compensationId },
    });
    if (!compensation) throw AppError.notFound('Compensation not found');
    if (compensation.approvalStatus === SosCompensationApprovalStatus.APPROVED) {
      throw AppError.badRequest('Approved compensation cannot be rejected');
    }

    const updated = await prisma.sosCompensation.update({
      where: { id: compensationId },
      data: {
        approvalStatus: SosCompensationApprovalStatus.REJECTED,
        rejectedReason: reason,
        payoutStatus: SosCompensationPayoutStatus.NOT_APPLICABLE,
        approvedBy: adminUserId,
      },
    });

    await recordSosEvent({
      incidentId: compensation.incidentId,
      eventType: 'COMPENSATION_REJECTED',
      actorId: adminUserId,
      actorRole: 'ADMIN',
      metadata: { compensationId, reason },
    });

    return updated;
  }

  async list(filters?: { approvalStatus?: SosCompensationApprovalStatus }) {
    return prisma.sosCompensation.findMany({
      where: filters?.approvalStatus ? { approvalStatus: filters.approvalStatus } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        incident: { select: { incidentNumber: true, status: true } },
        pilot: { select: { id: true, firstName: true, lastName: true } },
      },
    });
  }

  async expireCooldowns(): Promise<number> {
    const result = await prisma.sosResponderCooldown.updateMany({
      where: {
        status: SosCooldownStatus.ACTIVE,
        endsAt: { lte: new Date() },
      },
      data: { status: SosCooldownStatus.EXPIRED },
    });
    return result.count;
  }
}

export const sosCompensationService = new SosCompensationService();

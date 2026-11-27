import {
  Prisma,
  SosCooldownStatus,
  SosResponderParticipationAction,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { getSocketGateway } from '../../config/socket';
import { AppError } from '../../common/errors/AppError';
import { getSosConfig } from './sos.config';

async function recordParticipation(
  pilotId: string,
  action: SosResponderParticipationAction,
  opts?: {
    actorId?: string;
    reason?: string;
    metadata?: Prisma.InputJsonValue;
  },
) {
  await prisma.sosResponderParticipationEvent.create({
    data: {
      pilotId,
      actorType: 'PILOT',
      actorId: opts?.actorId ?? null,
      action,
      reason: opts?.reason ?? null,
      metadata: opts?.metadata ?? undefined,
    },
  });
}

export class SosResponderService {
  async getOrCreateProfile(pilotId: string) {
    return prisma.sosResponderProfile.upsert({
      where: { pilotId },
      create: { pilotId, optedIn: false },
      update: {},
    });
  }

  async optIn(pilotId: string) {
    const pilot = await prisma.pilot.findUnique({ where: { id: pilotId } });
    if (!pilot) throw AppError.notFound('Pilot not found');
    if (pilot.status !== 'ACTIVE') {
      throw AppError.badRequest('Only active pilots can opt into SOS responder programme');
    }

    const previous = await prisma.sosResponderProfile.findUnique({ where: { pilotId } });

    const profile = await prisma.sosResponderProfile.upsert({
      where: { pilotId },
      create: {
        pilotId,
        optedIn: true,
        optedInAt: new Date(),
        pausedByPilot: false,
        pausedAt: null,
        pauseReason: null,
      },
      update: {
        optedIn: true,
        optedInAt: previous?.optedIn ? previous.optedInAt ?? new Date() : new Date(),
        optedOutAt: null,
        pausedByPilot: false,
        pausedAt: null,
        pauseReason: null,
      },
    });

    await recordParticipation(pilotId, SosResponderParticipationAction.OPT_IN, {
      actorId: pilotId,
      metadata: { previousOptedIn: previous?.optedIn ?? false },
    });

    getSocketGateway()?.emitToAdmin('admin:sos:responder', {
      event: 'opted_in',
      pilotId,
      at: new Date().toISOString(),
    });

    return profile;
  }

  async optOut(pilotId: string, reason?: string) {
    const previous = await prisma.sosResponderProfile.findUnique({ where: { pilotId } });

    const profile = await prisma.sosResponderProfile.upsert({
      where: { pilotId },
      create: {
        pilotId,
        optedIn: false,
        optedOutAt: new Date(),
      },
      update: {
        optedIn: false,
        optedOutAt: new Date(),
        pausedByPilot: false,
        pausedAt: null,
        pauseReason: null,
      },
    });

    await recordParticipation(pilotId, SosResponderParticipationAction.OPT_OUT, {
      actorId: pilotId,
      reason,
      metadata: { previousOptedIn: previous?.optedIn ?? false },
    });

    getSocketGateway()?.emitToAdmin('admin:sos:responder', {
      event: 'opted_out',
      pilotId,
      at: new Date().toISOString(),
    });

    return profile;
  }

  async pause(pilotId: string, reason?: string) {
    const profile = await this.getOrCreateProfile(pilotId);
    if (!profile.optedIn) {
      throw AppError.badRequest('Opt into the SOS responder programme before pausing');
    }
    if (profile.adminDisabled) {
      throw AppError.badRequest('Participation is administratively disabled');
    }

    const updated = await prisma.sosResponderProfile.update({
      where: { pilotId },
      data: {
        pausedByPilot: true,
        pausedAt: new Date(),
        pauseReason: reason?.trim() || null,
      },
    });

    await recordParticipation(pilotId, SosResponderParticipationAction.PAUSE, {
      actorId: pilotId,
      reason,
    });

    getSocketGateway()?.emitToAdmin('admin:sos:responder', {
      event: 'paused',
      pilotId,
      at: new Date().toISOString(),
    });

    return updated;
  }

  async resume(pilotId: string) {
    const profile = await this.getOrCreateProfile(pilotId);
    if (!profile.optedIn) {
      throw AppError.badRequest('Opt into the SOS responder programme before resuming');
    }
    if (profile.adminDisabled) {
      throw AppError.badRequest('Participation is administratively disabled');
    }

    const updated = await prisma.sosResponderProfile.update({
      where: { pilotId },
      data: {
        pausedByPilot: false,
        pausedAt: null,
        pauseReason: null,
      },
    });

    await recordParticipation(pilotId, SosResponderParticipationAction.RESUME, {
      actorId: pilotId,
    });

    getSocketGateway()?.emitToAdmin('admin:sos:responder', {
      event: 'resumed',
      pilotId,
      at: new Date().toISOString(),
    });

    return updated;
  }

  async getStatus(pilotId: string) {
    const cfg = await getSosConfig();
    const profile = await this.getOrCreateProfile(pilotId);
    const cooldown = await prisma.sosResponderCooldown.findFirst({
      where: {
        pilotId,
        status: SosCooldownStatus.ACTIVE,
        endsAt: { gt: new Date() },
      },
      orderBy: { endsAt: 'desc' },
    });

    const activeAssignment = await prisma.sosResponderAssignment.findFirst({
      where: {
        pilotId,
        status: { in: ['ASSIGNED', 'EN_ROUTE', 'ARRIVED', 'ASSISTANCE_ACTIVE'] },
      },
      include: {
        incident: {
          select: {
            id: true,
            incidentNumber: true,
            status: true,
            lastLatitude: true,
            lastLongitude: true,
          },
        },
      },
    });

    const pendingOffers = await prisma.sosResponderOffer.findMany({
      where: {
        pilotId,
        offerStatus: 'PENDING',
        expiresAt: { gt: new Date() },
      },
      orderBy: { offeredAt: 'desc' },
      take: 10,
    });

    const compensations = await prisma.sosCompensation.findMany({
      where: { responderPilotId: pilotId },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });

    return {
      optedIn: profile.optedIn,
      optedInAt: profile.optedInAt?.toISOString() ?? null,
      pausedByPilot: profile.pausedByPilot,
      pausedAt: profile.pausedAt?.toISOString() ?? null,
      adminDisabled: profile.adminDisabled,
      adminDisableReason: profile.adminDisableReason,
      reliabilityScore: Number(profile.reliabilityScore),
      totalResponses: profile.totalResponses,
      verifiedCompletions: profile.verifiedCompletions,
      rewardPolicy: {
        baseRewardInr: cfg.baseRewardInr,
        additionalRewardInr: cfg.additionalRewardInr,
        maxRewardInr: cfg.maxRewardInr,
        cooldownMinutes: cfg.cooldownMinutes,
        note: 'Compensation requires verified arrival, assistance completion, and Admin approval. Accepting alone never triggers payment.',
      },
      cooldown: cooldown
        ? {
            active: true,
            startsAt: cooldown.startsAt.toISOString(),
            endsAt: cooldown.endsAt.toISOString(),
            incidentId: cooldown.incidentId,
            message: 'Responder cooldown active',
            eligibleAgainAt: cooldown.endsAt.toISOString(),
          }
        : { active: false },
      activeAssignment,
      pendingOffers: pendingOffers.map((o) => ({
        id: o.id,
        incidentId: o.incidentId,
        distanceMeters: Number(o.distanceMeters),
        estimatedEtaSeconds: o.estimatedEtaSeconds,
        expiresAt: o.expiresAt.toISOString(),
        rewardEstimateInr: cfg.baseRewardInr,
      })),
      compensations,
    };
  }

  async listOffers(pilotId: string) {
    return prisma.sosResponderOffer.findMany({
      where: {
        pilotId,
        offerStatus: 'PENDING',
        expiresAt: { gt: new Date() },
      },
      orderBy: { offeredAt: 'desc' },
    });
  }
}

export const sosResponderService = new SosResponderService();

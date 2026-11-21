import { SosCooldownStatus } from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';
import { getSosConfig } from './sos.config';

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

    return prisma.sosResponderProfile.upsert({
      where: { pilotId },
      create: {
        pilotId,
        optedIn: true,
        optedInAt: new Date(),
      },
      update: {
        optedIn: true,
        optedInAt: new Date(),
        optedOutAt: null,
      },
    });
  }

  async optOut(pilotId: string) {
    return prisma.sosResponderProfile.upsert({
      where: { pilotId },
      create: {
        pilotId,
        optedIn: false,
        optedOutAt: new Date(),
      },
      update: {
        optedIn: false,
        optedOutAt: new Date(),
      },
    });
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

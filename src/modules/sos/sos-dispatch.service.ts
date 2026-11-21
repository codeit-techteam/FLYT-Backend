import {
  SosAssignmentStatus,
  SosOfferStatus,
  SosStatus,
  SosVerificationStatus,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { getSocketGateway } from '../../config/socket';
import { AppError } from '../../common/errors/AppError';
import { enqueueSosJob } from '../../infrastructure/queues/sos.queue';
import { findRankedSosResponders } from './algorithms/sos-matching';
import { recordSosEvent } from './sos.audit';
import { getSosConfig } from './sos.config';
import { TERMINAL_SOS_STATUSES } from './sos.types';

export class SosDispatchService {
  async searchAndOffer(incidentId: string, stage = 0): Promise<void> {
    const incident = await prisma.sOSIncident.findUnique({ where: { id: incidentId } });
    if (!incident) return;
    if (TERMINAL_SOS_STATUSES.includes(incident.status)) return;

    const existingAssignment = await prisma.sosResponderAssignment.findUnique({
      where: { incidentId },
    });
    if (existingAssignment && existingAssignment.status !== SosAssignmentStatus.CANCELLED) {
      return;
    }

    const lat = incident.lastLatitude ?? incident.triggerLatitude;
    const lng = incident.lastLongitude ?? incident.triggerLongitude;
    if (lat == null || lng == null) {
      await prisma.sOSIncident.update({
        where: { id: incidentId },
        data: { status: SosStatus.NO_LOCATION },
      });
      getSocketGateway()?.emitToAdmin('admin:sos:update', {
        incidentId,
        status: SosStatus.NO_LOCATION,
        reason: 'no_location_for_search',
      });
      return;
    }

    const cfg = await getSosConfig();
    const radius = cfg.searchRadiiMeters[stage] ?? cfg.searchRadiiMeters.at(-1) ?? 10000;

    const previouslyOffered = await prisma.sosResponderOffer.findMany({
      where: { incidentId },
      select: { pilotId: true },
    });
    const exclude = previouslyOffered.map((o) => o.pilotId);
    // Also exclude the subject pilot if they triggered SOS.
    if (incident.pilotId && incident.triggeredByRole === 'PILOT') {
      exclude.push(incident.pilotId);
    }

    await prisma.sOSIncident.update({
      where: { id: incidentId },
      data: {
        status: SosStatus.RESPONDER_SEARCHING,
        searchStage: stage,
        searchRadiusMeters: radius,
      },
    });
    await recordSosEvent({
      incidentId,
      eventType: 'RESPONDER_SEARCHING',
      actorRole: 'SYSTEM',
      metadata: { stage, radiusMeters: radius },
    });
    getSocketGateway()?.emitToAdmin('admin:sos:update', {
      incidentId,
      status: SosStatus.RESPONDER_SEARCHING,
      stage,
      radiusMeters: radius,
    });

    const ranked = await findRankedSosResponders({
      latitude: Number(lat),
      longitude: Number(lng),
      radiusMeters: radius,
      excludePilotIds: exclude,
      limit: 40,
    });

    if (!ranked.length) {
      await recordSosEvent({
        incidentId,
        eventType: 'NO_RESPONDERS_IN_RADIUS',
        actorRole: 'SYSTEM',
        metadata: { stage, radiusMeters: radius },
      });

      if (stage + 1 < cfg.searchRadiiMeters.length) {
        await enqueueSosJob(
          'expand-radius',
          { incidentId, stage: stage + 1 },
          { jobId: `sos-expand:${incidentId}:${stage + 1}`, delay: 1000 },
        );
      } else {
        await prisma.sOSIncident.update({
          where: { id: incidentId },
          data: { status: SosStatus.NO_RESPONDER_AVAILABLE },
        });
        await recordSosEvent({
          incidentId,
          eventType: 'NO_RESPONDER_AVAILABLE',
          actorRole: 'SYSTEM',
        });
        getSocketGateway()?.emitToAdmin('admin:sos:update', {
          incidentId,
          status: SosStatus.NO_RESPONDER_AVAILABLE,
          needsIntervention: true,
        });
      }
      return;
    }

    const batch = ranked.slice(0, cfg.offerBatchSize);
    const expiresAt = new Date(Date.now() + cfg.offerTimeoutSeconds * 1000);

    const offers = await prisma.$transaction(
      batch.map((c) =>
        prisma.sosResponderOffer.create({
          data: {
            incidentId,
            pilotId: c.pilotId,
            distanceMeters: c.distanceMeters,
            estimatedEtaSeconds: c.estimatedEtaSeconds,
            score: c.score,
            scoreBreakdown: c.scoreBreakdown,
            offerStatus: SosOfferStatus.PENDING,
            expiresAt,
            batchIndex: stage,
          },
        }),
      ),
    );

    await prisma.sOSIncident.update({
      where: { id: incidentId },
      data: { status: SosStatus.RESPONDER_OFFERED },
    });
    await recordSosEvent({
      incidentId,
      eventType: 'RESPONDER_OFFERED',
      actorRole: 'SYSTEM',
      metadata: {
        stage,
        offerIds: offers.map((o) => o.id),
        pilotIds: batch.map((b) => b.pilotId),
        ranking: batch.map((b) => ({
          pilotId: b.pilotId,
          score: b.score,
          distanceMeters: b.distanceMeters,
          etaSeconds: b.estimatedEtaSeconds,
          breakdown: b.scoreBreakdown,
        })),
      },
    });

    for (const offer of offers) {
      const candidate = batch.find((b) => b.pilotId === offer.pilotId)!;
      getSocketGateway()?.emitToPilot(offer.pilotId, 'sos:responder:offer', {
        offerId: offer.id,
        incidentId,
        incidentType: incident.incidentType,
        distanceMeters: Number(offer.distanceMeters),
        estimatedEtaSeconds: offer.estimatedEtaSeconds,
        expiresAt: expiresAt.toISOString(),
        approximateLocation: {
          latitude: Number(lat),
          longitude: Number(lng),
        },
        rewardEstimateInr: cfg.baseRewardInr,
        safetyNotice:
          'Your safety comes first. Stop at a safe location, contact FLYT Admin and emergency services when necessary. Do not confront or pursue anyone.',
        score: candidate.score,
      });
      getSocketGateway()?.emitToRoom(`sos:responder:${offer.pilotId}`, 'sos:responder:offer', {
        offerId: offer.id,
        incidentId,
        expiresAt: expiresAt.toISOString(),
      });
    }

    getSocketGateway()?.emitToAdmin('admin:sos:responder', {
      incidentId,
      event: 'offered',
      count: offers.length,
      stage,
    });

    await enqueueSosJob(
      'expire-offers',
      { incidentId, stage, offerIds: offers.map((o) => o.id) },
      {
        jobId: `sos-expire:${incidentId}:${stage}`,
        delay: cfg.offerTimeoutSeconds * 1000,
      },
    );
  }

  async expireOffers(incidentId: string, stage: number, offerIds: string[]): Promise<void> {
    const assignment = await prisma.sosResponderAssignment.findUnique({
      where: { incidentId },
    });
    if (assignment && assignment.status !== SosAssignmentStatus.CANCELLED) return;

    const result = await prisma.sosResponderOffer.updateMany({
      where: {
        id: { in: offerIds },
        offerStatus: SosOfferStatus.PENDING,
      },
      data: {
        offerStatus: SosOfferStatus.EXPIRED,
        respondedAt: new Date(),
      },
    });

    if (result.count > 0) {
      await recordSosEvent({
        incidentId,
        eventType: 'OFFERS_EXPIRED',
        actorRole: 'SYSTEM',
        metadata: { stage, expiredCount: result.count },
      });
      getSocketGateway()?.emitToAdmin('admin:sos:responder', {
        incidentId,
        event: 'expired',
        count: result.count,
        stage,
      });
    }

    const cfg = await getSosConfig();
    if (stage + 1 < cfg.searchRadiiMeters.length) {
      await enqueueSosJob(
        'expand-radius',
        { incidentId, stage: stage + 1 },
        { jobId: `sos-expand:${incidentId}:${stage + 1}` },
      );
    } else {
      // Try another batch at max radius excluding expired pilots
      const pending = await prisma.sosResponderOffer.count({
        where: { incidentId, offerStatus: SosOfferStatus.PENDING },
      });
      if (pending === 0) {
        await this.searchAndOffer(incidentId, stage);
      }
    }
  }

  async acceptOffer(offerId: string, pilotId: string) {
    const offer = await prisma.sosResponderOffer.findUnique({ where: { id: offerId } });
    if (!offer) throw AppError.notFound('Offer not found');
    if (offer.pilotId !== pilotId) throw AppError.forbidden();
    if (offer.offerStatus !== SosOfferStatus.PENDING) {
      throw AppError.conflict('Offer is no longer available');
    }
    if (offer.expiresAt.getTime() < Date.now()) {
      await prisma.sosResponderOffer.update({
        where: { id: offerId },
        data: { offerStatus: SosOfferStatus.EXPIRED, respondedAt: new Date() },
      });
      throw AppError.conflict('Offer expired');
    }

    // Atomic first-accept-wins
    const assignment = await prisma.$transaction(async (tx) => {
      const existing = await tx.sosResponderAssignment.findUnique({
        where: { incidentId: offer.incidentId },
      });
      if (existing && existing.status !== SosAssignmentStatus.CANCELLED) {
        throw AppError.conflict('Incident already has an assigned responder');
      }

      const updated = await tx.sosResponderOffer.updateMany({
        where: { id: offerId, offerStatus: SosOfferStatus.PENDING },
        data: { offerStatus: SosOfferStatus.ACCEPTED, respondedAt: new Date() },
      });
      if (updated.count !== 1) {
        throw AppError.conflict('Offer already taken');
      }

      await tx.sosResponderOffer.updateMany({
        where: {
          incidentId: offer.incidentId,
          offerStatus: SosOfferStatus.PENDING,
          NOT: { id: offerId },
        },
        data: { offerStatus: SosOfferStatus.CANCELLED, respondedAt: new Date() },
      });

      const created = await tx.sosResponderAssignment.create({
        data: {
          incidentId: offer.incidentId,
          pilotId,
          offerId,
          status: SosAssignmentStatus.ASSIGNED,
          verificationStatus: SosVerificationStatus.UNVERIFIED,
          acceptedAt: new Date(),
        },
      });

      await tx.sOSIncident.update({
        where: { id: offer.incidentId },
        data: { status: SosStatus.RESPONDER_ACCEPTED },
      });

      return created;
    });

    await recordSosEvent({
      incidentId: offer.incidentId,
      eventType: 'RESPONDER_ACCEPTED',
      actorId: pilotId,
      actorRole: 'PILOT',
      metadata: { offerId, assignmentId: assignment.id },
    });

    const incident = await prisma.sOSIncident.findUnique({ where: { id: offer.incidentId } });
    getSocketGateway()?.emitToPilot(pilotId, 'sos:responder:assigned', {
      assignmentId: assignment.id,
      incidentId: offer.incidentId,
      incidentNumber: incident?.incidentNumber,
      latitude: incident?.lastLatitude ? Number(incident.lastLatitude) : null,
      longitude: incident?.lastLongitude ? Number(incident.lastLongitude) : null,
      safetyNotice:
        'Your safety comes first. Stop at a safe location, contact FLYT Admin and emergency services when necessary. Do not confront or pursue anyone.',
    });
    getSocketGateway()?.emitToRoom(`sos:incident:${offer.incidentId}`, 'sos:responder', {
      incidentId: offer.incidentId,
      status: 'ACCEPTED',
      assignmentId: assignment.id,
    });
    getSocketGateway()?.emitToAdmin('admin:sos:responder', {
      incidentId: offer.incidentId,
      event: 'accepted',
      pilotId,
      assignmentId: assignment.id,
    });

    return assignment;
  }

  async rejectOffer(offerId: string, pilotId: string, reason?: string) {
    const offer = await prisma.sosResponderOffer.findUnique({ where: { id: offerId } });
    if (!offer) throw AppError.notFound('Offer not found');
    if (offer.pilotId !== pilotId) throw AppError.forbidden();
    if (offer.offerStatus !== SosOfferStatus.PENDING) {
      throw AppError.conflict('Offer is no longer pending');
    }

    await prisma.sosResponderOffer.update({
      where: { id: offerId },
      data: {
        offerStatus: SosOfferStatus.REJECTED,
        respondedAt: new Date(),
        rejectionReason: reason,
      },
    });
    await recordSosEvent({
      incidentId: offer.incidentId,
      eventType: 'RESPONDER_REJECTED',
      actorId: pilotId,
      actorRole: 'PILOT',
      metadata: { offerId, reason },
    });

    const pending = await prisma.sosResponderOffer.count({
      where: { incidentId: offer.incidentId, offerStatus: SosOfferStatus.PENDING },
    });
    if (pending === 0) {
      const cfg = await getSosConfig();
      const nextStage = offer.batchIndex + 1;
      if (nextStage < cfg.searchRadiiMeters.length) {
        await enqueueSosJob(
          'expand-radius',
          { incidentId: offer.incidentId, stage: nextStage },
          { jobId: `sos-expand:${offer.incidentId}:${nextStage}` },
        );
      } else {
        await enqueueSosJob(
          'search-responders',
          { incidentId: offer.incidentId, stage: offer.batchIndex },
          { jobId: `sos-search-retry:${offer.incidentId}:${Date.now()}` },
        );
      }
    }

    return { ok: true };
  }

  async markEnRoute(incidentId: string, pilotId: string) {
    return this.transitionAssignment(incidentId, pilotId, SosAssignmentStatus.EN_ROUTE, {
      enRouteAt: new Date(),
      incidentStatus: SosStatus.RESPONDER_EN_ROUTE,
      eventType: 'RESPONDER_EN_ROUTE',
    });
  }

  async markArrived(incidentId: string, pilotId: string) {
    return this.transitionAssignment(incidentId, pilotId, SosAssignmentStatus.ARRIVED, {
      arrivedAt: new Date(),
      incidentStatus: SosStatus.RESPONDER_ARRIVED,
      eventType: 'RESPONDER_ARRIVED',
    });
  }

  async markComplete(incidentId: string, pilotId: string, notes?: string) {
    const assignment = await prisma.sosResponderAssignment.findUnique({
      where: { incidentId },
    });
    if (!assignment || assignment.pilotId !== pilotId) {
      throw AppError.forbidden('Not the assigned responder');
    }
    if (!assignment.arrivedAt) {
      throw AppError.badRequest('Arrival must be recorded before completion');
    }

    const updated = await prisma.sosResponderAssignment.update({
      where: { id: assignment.id },
      data: {
        status: SosAssignmentStatus.COMPLETED,
        assistanceCompletedAt: new Date(),
        assistanceStartedAt: assignment.assistanceStartedAt ?? assignment.arrivedAt,
        completionNotes: notes,
        verificationStatus: SosVerificationStatus.PENDING_REVIEW,
      },
    });

    await prisma.sOSIncident.update({
      where: { id: incidentId },
      data: { status: SosStatus.ASSISTANCE_ACTIVE },
    });

    await recordSosEvent({
      incidentId,
      eventType: 'ASSISTANCE_COMPLETED_BY_RESPONDER',
      actorId: pilotId,
      actorRole: 'PILOT',
      metadata: { notes },
    });

    getSocketGateway()?.emitToAdmin('admin:sos:responder', {
      incidentId,
      event: 'completed',
      pilotId,
      needsVerification: true,
    });

    // Compensation estimate is created only after Admin verifies — see compensation service.
    return updated;
  }

  private async transitionAssignment(
    incidentId: string,
    pilotId: string,
    status: SosAssignmentStatus,
    extra: {
      enRouteAt?: Date;
      arrivedAt?: Date;
      incidentStatus: SosStatus;
      eventType: string;
    },
  ) {
    const assignment = await prisma.sosResponderAssignment.findUnique({
      where: { incidentId },
    });
    if (!assignment || assignment.pilotId !== pilotId) {
      throw AppError.forbidden('Not the assigned responder');
    }

    const updated = await prisma.sosResponderAssignment.update({
      where: { id: assignment.id },
      data: {
        status,
        enRouteAt: extra.enRouteAt ?? assignment.enRouteAt,
        arrivedAt: extra.arrivedAt ?? assignment.arrivedAt,
      },
    });
    await prisma.sOSIncident.update({
      where: { id: incidentId },
      data: { status: extra.incidentStatus },
    });
    await recordSosEvent({
      incidentId,
      eventType: extra.eventType,
      actorId: pilotId,
      actorRole: 'PILOT',
    });
    getSocketGateway()?.emitToRoom(`sos:incident:${incidentId}`, 'sos:responder', {
      incidentId,
      status,
    });
    getSocketGateway()?.emitToAdmin('admin:sos:responder', {
      incidentId,
      event: status.toLowerCase(),
      pilotId,
    });
    return updated;
  }
}

export const sosDispatchService = new SosDispatchService();

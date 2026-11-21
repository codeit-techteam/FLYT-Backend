import { Router } from 'express';
import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';
import { sendSuccess } from '../../common/utils/response';
import { TERMINAL_SOS_STATUSES } from './sos.types';

/**
 * Unauthenticated, token-gated live location view for emergency contacts.
 * Tokens are high-entropy and time-limited — not guessable IDs.
 */
export const sosPublicRouter = Router();

sosPublicRouter.get('/:token', async (req, res, next) => {
  try {
    const token = req.params.token!;
    const incident = await prisma.sOSIncident.findFirst({
      where: { locationShareToken: token },
      select: {
        id: true,
        incidentNumber: true,
        status: true,
        triggeredByRole: true,
        lastLatitude: true,
        lastLongitude: true,
        lastLocationAt: true,
        locationStale: true,
        locationShareExpiresAt: true,
        createdAt: true,
      },
    });

    if (!incident) throw AppError.notFound('Share link not found');
    if (
      !incident.locationShareExpiresAt ||
      incident.locationShareExpiresAt.getTime() < Date.now()
    ) {
      throw AppError.forbidden('Share link expired');
    }
    if (TERMINAL_SOS_STATUSES.includes(incident.status)) {
      throw AppError.forbidden('Incident is closed');
    }

    sendSuccess(res, {
      incidentNumber: incident.incidentNumber,
      status: incident.status,
      triggeredByRole: incident.triggeredByRole,
      latitude: incident.lastLatitude ? Number(incident.lastLatitude) : null,
      longitude: incident.lastLongitude ? Number(incident.lastLongitude) : null,
      lastLocationAt: incident.lastLocationAt?.toISOString() ?? null,
      locationStale: incident.locationStale,
      createdAt: incident.createdAt.toISOString(),
      disclaimer:
        'This link is for emergency contacts only. Contact the person and call 112 if needed.',
    });
  } catch (error) {
    next(error);
  }
});

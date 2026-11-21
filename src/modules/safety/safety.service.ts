import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';
import { generateSecureToken } from '../../common/utils/crypto';
import { sosService } from '../sos/sos.service';

/**
 * Legacy thin safety module — SOS trigger delegates to the centralized SosService.
 * Trip-share remains here for backward compatibility.
 */
export class SafetyService {
  async triggerSos(input: {
    customerId: string;
    userId: string;
    rideId?: string;
    latitude?: number;
    longitude?: number;
    notes?: string;
    idempotencyKey?: string;
  }) {
    const result = await sosService.trigger({
      userId: input.userId,
      userType: 'CUSTOMER',
      customerId: input.customerId,
      activeRideId: input.rideId,
      latitude: input.latitude,
      longitude: input.longitude,
      notes: input.notes,
      source: 'legacy-safety-sos',
      idempotencyKey: input.idempotencyKey,
    });

    return {
      incident: result.incident,
      notifiedContacts: result.incident.contactsNotifiedAt ? 1 : 0,
      duplicated: result.duplicated,
    };
  }

  async createTripShare(customerId: string, rideId: string, expiresInMinutes = 120) {
    const ride = await prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride || ride.customerId !== customerId) {
      throw AppError.notFound('Ride not found');
    }

    return prisma.tripShare.create({
      data: {
        rideId,
        customerId,
        shareToken: generateSecureToken(24),
        expiresAt: new Date(Date.now() + expiresInMinutes * 60 * 1000),
      },
    });
  }
}

export const safetyService = new SafetyService();

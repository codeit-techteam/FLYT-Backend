import { createHash, randomUUID } from 'crypto';
import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
import { AvailabilityStatus, DocumentType, Gender } from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';
import { locationsService } from '../locations/locations.service';
import { checkServiceability } from '../maps/services/serviceability.service';
import { getSocketGateway } from '../../config/socket';

export class PilotsService {
  async getMe(pilotId: string) {
    const pilot = await prisma.pilot.findUnique({
      where: { id: pilotId },
      include: {
        user: { select: { phone: true, email: true, status: true } },
        availability: true,
        verification: true,
        vehicles: true,
        documents: { select: { id: true, type: true, status: true, expiresAt: true } },
      },
    });
    if (!pilot) throw AppError.notFound('Pilot not found');
    return pilot;
  }

  async updateMe(
    pilotId: string,
    input: {
      firstName?: string;
      lastName?: string;
      gender?: Gender;
      city?: string;
    },
  ) {
    await prisma.pilot.update({
      where: { id: pilotId },
      data: input,
    });
    return this.getMe(pilotId);
  }

  async goOnline(
    pilotId: string,
    location?: { latitude: number; longitude: number; heading?: number; speedMps?: number },
  ) {
    const pilot = await prisma.pilot.findUnique({
      where: { id: pilotId },
      include: {
        verification: true,
        vehicles: { where: { status: 'ACTIVE' } },
        documents: { select: { type: true, status: true } },
      },
    });
    if (!pilot) throw AppError.notFound('Pilot not found');
    if (pilot.status !== 'ACTIVE') {
      throw AppError.forbidden('Pilot account is not active');
    }
    if (!pilot.vehicles.length) {
      throw AppError.badRequest('Active vehicle required to go online');
    }

    // Soft verification gate: when a verification row exists it must be approved.
    if (pilot.verification && pilot.verification.status !== 'APPROVED') {
      throw AppError.forbidden('Pilot verification is not approved');
    }

    const activeRide = await prisma.ride.findFirst({
      where: {
        pilotId,
        status: { in: ['ACCEPTED', 'ARRIVED', 'IN_PROGRESS'] },
      },
    });
    if (activeRide) {
      throw AppError.conflict('Cannot go online while on an active ride');
    }

    // Seed location so matching can find this pilot immediately.
    let point = location
      ? { latitude: location.latitude, longitude: location.longitude }
      : null;
    if (!point) {
      const cached = await locationsService.getCachedPilotLocation(pilotId);
      if (cached) point = { latitude: cached.lat, longitude: cached.lng };
    }
    if (!point) {
      const dbLoc = await prisma.pilotLocation.findUnique({ where: { pilotId } });
      if (dbLoc) {
        point = { latitude: Number(dbLoc.latitude), longitude: Number(dbLoc.longitude) };
      }
    }
    if (!point) {
      throw AppError.badRequest('GPS location is required to go online');
    }
    const area = checkServiceability(point.latitude, point.longitude);
    if (!area.serviceable) {
      throw new AppError(
        area.pilotMessage ?? 'FLYT is not available in this area yet',
        400,
        'OUTSIDE_SERVICE_AREA',
        { reason: area.reason, enforcement: area.enforcement },
      );
    }

    // Mark ONLINE before seeding location — updatePilotLocation rejects OFFLINE pilots.
    await prisma.pilotAvailability.upsert({
      where: { pilotId },
      create: {
        pilotId,
        status: AvailabilityStatus.ONLINE,
        lastOnlineAt: new Date(),
      },
      update: {
        status: AvailabilityStatus.ONLINE,
        lastOnlineAt: new Date(),
      },
    });

    try {
      // Prefer the live GPS payload; otherwise re-seed from the resolved point.
      await this.updateLocation(pilotId, location ?? point);
    } catch (error) {
      await prisma.pilotAvailability.update({
        where: { pilotId },
        data: { status: AvailabilityStatus.OFFLINE },
      });
      throw error;
    }

    getSocketGateway()?.emitToAdmin('admin:pilot:location', {
      pilotId,
      status: AvailabilityStatus.ONLINE,
    });

    setImmediate(() => {
      void import('../heatmap/services/heatmap-supply.service')
        .then(({ heatmapSupplyService }) =>
          heatmapSupplyService.onPilotAvailabilityChange({
            pilotId,
            status: AvailabilityStatus.ONLINE,
          }),
        )
        .catch(() => undefined);
    });

    return { status: AvailabilityStatus.ONLINE };
  }

  async goOffline(pilotId: string) {
    const activeRide = await prisma.ride.findFirst({
      where: {
        pilotId,
        status: { in: ['ACCEPTED', 'ARRIVED', 'IN_PROGRESS'] },
      },
    });
    if (activeRide) {
      throw AppError.conflict('Cannot go offline during an active ride');
    }

    await prisma.pilotAvailability.upsert({
      where: { pilotId },
      create: {
        pilotId,
        status: AvailabilityStatus.OFFLINE,
        lastOfflineAt: new Date(),
      },
      update: {
        status: AvailabilityStatus.OFFLINE,
        lastOfflineAt: new Date(),
      },
    });

    setImmediate(() => {
      void import('../heatmap/services/heatmap-supply.service')
        .then(({ heatmapSupplyService }) =>
          heatmapSupplyService.onPilotAvailabilityChange({
            pilotId,
            status: AvailabilityStatus.OFFLINE,
          }),
        )
        .catch(() => undefined);
    });

    return { status: AvailabilityStatus.OFFLINE };
  }

  async updateLocation(
    pilotId: string,
    input: {
      latitude: number;
      longitude: number;
      heading?: number | null;
      speedMps?: number | null;
      accuracyM?: number | null;
      recordedAt?: string | null;
    },
  ) {
    const fix = await locationsService.updatePilotLocation({ pilotId, ...input });
    if (fix.duplicate) return { updated: true, duplicate: true };

    setImmediate(() => {
      void import('../heatmap/services/heatmap-supply.service')
        .then(({ heatmapSupplyService }) =>
          heatmapSupplyService.onPilotLocationUpdate({
            pilotId,
            latitude: fix.latitude,
            longitude: fix.longitude,
          }),
        )
        .catch(() => undefined);
    });

    // Broadcast only to the assigned ride's customer and ride room.
    const ride = await prisma.ride.findFirst({
      where: {
        pilotId,
        status: { in: ['ACCEPTED', 'ARRIVED', 'IN_PROGRESS'] },
      },
    });

    if (ride) {
      const locationPayload = {
        rideId: ride.id,
        pilotId,
        latitude: fix.latitude,
        longitude: fix.longitude,
        heading: fix.heading,
        speedMps: fix.speedMps,
        speed: fix.speedMps,
        accuracyM: fix.accuracyM,
        accuracy: fix.accuracyM,
        timestamp: fix.recordedAt,
        at: fix.recordedAt,
        status: fix.status,
      };
      const gateway = getSocketGateway();
      gateway?.emitToCustomer(ride.customerId, 'customer:pilot:location', locationPayload);
      gateway?.emitToRide(ride.id, 'ride:pilot_location', locationPayload);
      await prisma.rideTracking.create({
        data: {
          rideId: ride.id,
          latitude: fix.latitude,
          longitude: fix.longitude,
          heading: fix.heading,
          speedMps: fix.speedMps,
          recordedAt: new Date(fix.recordedAt),
        },
      });
    }

    getSocketGateway()?.emitToAdmin('admin:pilot:location', {
      pilotId,
      latitude: input.latitude,
      longitude: input.longitude,
    });

    return { updated: true };
  }

  async listOffers(pilotId: string) {
    return prisma.rideOffer.findMany({
      where: { pilotId, status: 'PENDING', expiresAt: { gt: new Date() } },
      include: {
        ride: {
          select: {
            id: true,
            rideNumber: true,
            pickupLat: true,
            pickupLng: true,
            dropLat: true,
            dropLng: true,
            pickupAddress: true,
            dropAddress: true,
            estimatedFare: true,
            mode: true,
            status: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Store Pilot identity selfie (base64 JSON — avoids RN FormData / WinterCG fetch issues).
   * Persists a PROFILE_PHOTO document and updates avatarUrl.
   */
  async uploadIdentitySelfie(
    pilotId: string,
    input: { imageBase64: string; mimeType: string; fileName?: string },
  ) {
    const mime = (input.mimeType || 'image/jpeg').toLowerCase();
    if (!mime.startsWith('image/')) {
      throw AppError.badRequest('Selfie must be an image');
    }

    const cleaned = input.imageBase64.replace(/^data:[^;]+;base64,/, '').replace(/\s/g, '');
    let buffer: Buffer;
    try {
      buffer = Buffer.from(cleaned, 'base64');
    } catch {
      throw AppError.badRequest('Invalid selfie payload');
    }
    return this.storeIdentitySelfie(pilotId, buffer, mime, input.fileName);
  }

  async storeIdentitySelfie(pilotId: string, buffer: Buffer, mimeType: string, fileName?: string) {
    const pilot = await prisma.pilot.findUnique({ where: { id: pilotId } });
    if (!pilot) throw AppError.notFound('Pilot not found');

    const mime = (mimeType || 'image/jpeg').toLowerCase();
    if (!mime.startsWith('image/')) {
      throw AppError.badRequest('Selfie must be an image');
    }
    if (!buffer.length) throw AppError.badRequest('Selfie file is empty');
    if (buffer.length > 5 * 1024 * 1024) {
      throw AppError.badRequest('Selfie is too large (max 5 MB)');
    }

    const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
    const safeName = (fileName || `live-selfie.${ext}`).replace(/[^\w.\-]+/g, '_');
    const hash = createHash('sha256').update(buffer).digest('hex').slice(0, 16);
    const storageKey = `pilots/${pilotId}/identity-selfie-${hash}.${ext}`;

    const uploadsRoot = join(process.cwd(), 'uploads');
    const absolutePath = join(uploadsRoot, storageKey);
    await mkdir(join(uploadsRoot, 'pilots', pilotId), { recursive: true });
    await writeFile(absolutePath, buffer);

    const uploadedAt = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.pilotDocument.create({
        data: {
          id: randomUUID(),
          pilotId,
          type: DocumentType.PROFILE_PHOTO,
          storageKey,
          fileName: safeName,
          mimeType: mime,
          status: 'PENDING',
        },
      });
      await tx.pilot.update({
        where: { id: pilotId },
        data: { avatarUrl: storageKey },
      });
    });

    return {
      remoteRef: storageKey,
      uploadedAt: uploadedAt.toISOString(),
      bytes: buffer.length,
    };
  }
}

export const pilotsService = new PilotsService();

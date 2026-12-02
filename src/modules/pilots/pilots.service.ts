import { createHash, randomUUID } from 'crypto';
import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
import { AvailabilityStatus, DocumentType, Gender } from '@prisma/client';
import { prisma } from '../../config/database';
import { env } from '../../config/env';
import { AppError } from '../../common/errors/AppError';
import { findCityForLatLngAsync } from '../geo/cities';
import { locationsService } from '../locations/locations.service';
import { checkServiceabilityAsync } from '../maps/services/serviceability.service';
import { getSocketGateway } from '../../config/socket';

const ACTIVE_RIDE_STATUSES = ['ACCEPTED', 'ARRIVED', 'IN_PROGRESS'] as const;

export class PilotsService {
  /** Persist operating city from live GPS so Admin never shows "Unknown location" for active pilots. */
  async syncCityFromCoordinates(
    pilotId: string,
    latitude: number,
    longitude: number,
  ): Promise<{ name: string; id: string } | null> {
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    const city = await findCityForLatLngAsync(latitude, longitude);
    if (!city?.name || !city?.id) return null;
    await prisma.pilot.update({
      where: { id: pilotId },
      data: { city: city.name },
    });
    return { name: city.name, id: city.id };
  }

  /**
   * Mark ONLINE pilots with stale/missing GPS as OFFLINE (skips active trips).
   * Prevents Admin "ghost online" after app kill / network drop without goOffline.
   */
  async reconcileStaleOnlinePresence(): Promise<number> {
    const staleBefore = new Date(Date.now() - env().LOCATION_STALE_SECONDS * 3 * 1000);
    const candidates = await prisma.pilotAvailability.findMany({
      where: { status: AvailabilityStatus.ONLINE },
      select: {
        pilotId: true,
        pilot: {
          select: {
            location: { select: { recordedAt: true } },
            rides: {
              where: { status: { in: [...ACTIVE_RIDE_STATUSES] } },
              select: { id: true },
              take: 1,
            },
          },
        },
      },
      take: 200,
    });

    let cleared = 0;
    for (const row of candidates) {
      if (row.pilot.rides.length > 0) continue;
      const recordedAt = row.pilot.location?.recordedAt;
      if (recordedAt && recordedAt >= staleBefore) continue;
      try {
        await this.goOffline(row.pilotId);
        cleared += 1;
      } catch {
        // Active-ride race or concurrent update — skip.
      }
    }
    return cleared;
  }

  /**
   * Soft offline after socket drop when no other sockets remain for this pilot.
   * Does nothing if the pilot is on an active ride (availability stays BUSY / trip-owned).
   */
  async markOfflineAfterDisconnect(pilotId: string): Promise<void> {
    const activeRide = await prisma.ride.findFirst({
      where: { pilotId, status: { in: [...ACTIVE_RIDE_STATUSES] } },
      select: { id: true },
    });
    if (activeRide) return;

    const availability = await prisma.pilotAvailability.findUnique({ where: { pilotId } });
    if (!availability || availability.status === AvailabilityStatus.OFFLINE) return;

    await this.goOffline(pilotId);
  }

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
    const { resolveStoredMediaUrl } = await import('../storage/media-url');
    return { ...pilot, avatarUrl: await resolveStoredMediaUrl(pilot.avatarUrl) };
  }

  /**
   * Active rate cards for the pilot's city / vehicle — server-authored, never client tariffs.
   * Commission percent is shown as the platform fee line for transparency.
   */
  async getRateCard(pilotId: string) {
    const pilot = await prisma.pilot.findUnique({
      where: { id: pilotId },
      include: {
        vehicles: {
          where: { status: 'ACTIVE' },
          include: { category: true },
          take: 1,
        },
      },
    });
    if (!pilot) throw AppError.notFound('Pilot not found');

    const citySlug = (pilot.city ?? 'hyderabad').toLowerCase().replace(/\s+/g, '-');
    const vehicleCategoryId = pilot.vehicles[0]?.categoryId ?? null;
    const now = new Date();

    const configs = await prisma.pricingConfiguration.findMany({
      where: {
        isActive: true,
        effectiveFrom: { lte: now },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
        AND: [
          {
            OR: [{ cityId: citySlug }, { cityId: null }],
          },
          ...(vehicleCategoryId ? [{ vehicleCategoryId }] : []),
        ],
      },
      include: {
        serviceCategory: { select: { id: true, code: true, name: true } },
        vehicleCategory: { select: { id: true, code: true, name: true } },
        zone: { select: { id: true, code: true, name: true } },
      },
      orderBy: [{ vehicleCategory: { name: 'asc' } }, { effectiveFrom: 'desc' }],
    });

    return {
      cityId: citySlug,
      currency: 'INR',
      generatedAt: now.toISOString(),
      cards: configs.map((c) => ({
        id: c.id,
        version: c.version,
        serviceCategory: c.serviceCategory,
        vehicleCategory: c.vehicleCategory,
        zone: c.zone,
        cityId: c.cityId,
        baseFare: Number(c.baseFare),
        perKmRate: Number(c.perKmRate),
        perMinuteRate: Number(c.perMinuteRate),
        waitingPerMinute: Number(c.waitingPerMinute),
        freeWaitingMinutes: c.freeWaitingMinutes,
        bookingFee: Number(c.bookingFee),
        nightSurchargePercent: Number(c.nightSurchargePercent),
        nightStartMinute: c.nightStartMinute,
        nightEndMinute: c.nightEndMinute,
        airportSurcharge: Number(c.airportSurcharge),
        taxPercent: Number(c.taxPercent),
        minimumFare: Number(c.minimumFare),
        cancellationFee: Number(c.cancellationFee),
        platformFeePercent: Number(c.commissionPercent),
        effectiveFrom: c.effectiveFrom.toISOString(),
        effectiveTo: c.effectiveTo?.toISOString() ?? null,
        sections: [
          {
            id: 'order',
            title: 'Fare',
            tone: 'fare' as const,
            lines: [
              { id: 'base', label: 'Base fare', value: `₹${Number(c.baseFare)}` },
              { id: 'km', label: 'Per kilometre', value: `₹${Number(c.perKmRate)} / km` },
              { id: 'min', label: 'Per minute', value: `₹${Number(c.perMinuteRate)} / min` },
              { id: 'minimum', label: 'Minimum fare', value: `₹${Number(c.minimumFare)}` },
              ...(Number(c.bookingFee) > 0
                ? [{ id: 'booking', label: 'Booking fee', value: `₹${Number(c.bookingFee)}` }]
                : []),
            ],
          },
          {
            id: 'extra',
            title: 'Extras',
            tone: 'fee' as const,
            lines: [
              {
                id: 'waiting',
                label: 'Waiting',
                value: `₹${Number(c.waitingPerMinute)} / min`,
                caption:
                  c.freeWaitingMinutes > 0
                    ? `First ${c.freeWaitingMinutes} min free`
                    : undefined,
              },
              {
                id: 'cancel',
                label: 'Cancellation fee',
                value: `₹${Number(c.cancellationFee)}`,
              },
              ...(Number(c.airportSurcharge) > 0
                ? [
                    {
                      id: 'airport',
                      label: 'Airport surcharge',
                      value: `₹${Number(c.airportSurcharge)}`,
                    },
                  ]
                : []),
              ...(Number(c.nightSurchargePercent) > 0
                ? [
                    {
                      id: 'night',
                      label: 'Night surcharge',
                      value: `${Number(c.nightSurchargePercent)}%`,
                    },
                  ]
                : []),
            ],
          },
          {
            id: 'commission',
            title: 'Platform fee',
            tone: 'fee' as const,
            lines: [
              {
                id: 'fee',
                label: 'Platform fee',
                value: `${Number(c.commissionPercent)}%`,
                caption: 'Deducted from customer fare on completed trips',
              },
            ],
          },
        ],
      })),
    };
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
        status: { in: [...ACTIVE_RIDE_STATUSES] },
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
    const area = await checkServiceabilityAsync(point.latitude, point.longitude);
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

    const city =
      (await this.syncCityFromCoordinates(pilotId, point.latitude, point.longitude)) ??
      null;
    const seeded = await locationsService.getCachedPilotLocation(pilotId);
    getSocketGateway()?.emitToAdmin('admin:pilot:location', {
      pilotId,
      status: AvailabilityStatus.ONLINE,
      availability: AvailabilityStatus.ONLINE,
      latitude: seeded?.lat ?? point.latitude,
      longitude: seeded?.lng ?? point.longitude,
      heading: seeded?.heading ?? null,
      speedMps: seeded?.speedMps ?? null,
      accuracyM: seeded?.accuracyM ?? null,
      recordedAt: seeded?.recordedAt ?? new Date().toISOString(),
      city: city?.name ?? null,
      cityId: city?.id ?? null,
      stale: false,
      at: new Date().toISOString(),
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
        status: { in: [...ACTIVE_RIDE_STATUSES] },
      },
    });
    if (activeRide) {
      throw AppError.conflict('Cannot go offline during an active ride');
    }

    const pilot = await prisma.pilot.findUnique({
      where: { id: pilotId },
      select: { city: true },
    });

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

    getSocketGateway()?.emitToAdmin('admin:pilot:location', {
      pilotId,
      status: AvailabilityStatus.OFFLINE,
      availability: AvailabilityStatus.OFFLINE,
      latitude: null,
      longitude: null,
      recordedAt: new Date().toISOString(),
      city: pilot?.city ?? null,
      stale: true,
      at: new Date().toISOString(),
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

    const city = await this.syncCityFromCoordinates(pilotId, fix.latitude, fix.longitude);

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
        status: { in: [...ACTIVE_RIDE_STATUSES] },
      },
    });

    const availability = await prisma.pilotAvailability.findUnique({
      where: { pilotId },
      select: { status: true },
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
      status: availability?.status ?? AvailabilityStatus.ONLINE,
      availability: availability?.status ?? AvailabilityStatus.ONLINE,
      latitude: fix.latitude,
      longitude: fix.longitude,
      heading: fix.heading,
      speedMps: fix.speedMps,
      city: city?.name ?? null,
      cityId: city?.id ?? null,
      accuracyM: fix.accuracyM,
      recordedAt: fix.recordedAt,
      motionStatus: fix.status,
      stale: false,
      rideId: ride?.id ?? null,
      at: new Date().toISOString(),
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

    // Bytes go to Azure Blob (dev storage locally) via StoredFile — never local disk.
    const { storageService } = await import('../storage/storage.service');
    const { StoredFileOwnerType } = await import('@prisma/client');
    const stored = await storageService.storeBytesDirect({
      ownerId: pilotId, ownerType: StoredFileOwnerType.PILOT, category: 'PILOT_PROFILE',
      documentType: 'PROFILE_PHOTO', buffer, mimeType: mime, fileName,
    });
    const storageKey = `${stored.containerName}/${stored.blobName}`;
    const uploadedAt = new Date();
    let pilotDocumentId: string | null = null;
    await prisma.$transaction(async (tx) => {
      const doc = await tx.pilotDocument.create({
        data: {
          id: randomUUID(),
          pilotId,
          type: DocumentType.PROFILE_PHOTO,
          storedFileId: stored.id,
          storageKey,
          fileName: stored.originalFileName,
          mimeType: stored.mimeType,
          status: 'PENDING',
        },
      });
      pilotDocumentId = doc.id;
      await tx.pilot.update({
        where: { id: pilotId },
        data: { avatarUrl: storageKey },
      });
    });

    return {
      remoteRef: storageKey,
      storedFileId: stored.id,
      pilotDocumentId,
      uploadedAt: uploadedAt.toISOString(),
      bytes: buffer.length,
    };
  }
}

export const pilotsService = new PilotsService();

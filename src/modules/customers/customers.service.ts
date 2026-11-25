import { createHash, randomUUID } from 'crypto';
import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
import {
  CustomerPaymentMethodType,
  ExperienceMode,
  Gender,
  NotificationChannel,
  Prisma,
  SavedPlaceKind,
  UserStatus,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { env } from '../../config/env';
import { AppError } from '../../common/errors/AppError';
import { revokeAllUserTokens } from '../auth/token.service';
import { modesService } from '../modes/modes.service';

const PROFESSIONS = new Set([
  'student',
  'working_professional',
  'business_owner',
  'medical_professional',
  'educator',
  'influencer',
  'homemaker',
  'retired',
  'other',
]);
const LANGUAGES = new Set(['en', 'hi', 'te', 'ur']);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/i;

function publicMediaUrl(storageKey: string | null | undefined): string | null {
  if (!storageKey) return null;
  if (/^https?:\/\//i.test(storageKey)) return storageKey;
  const base = env().API_BASE_URL.replace(/\/$/, '');
  return `${base}/uploads/${storageKey.replace(/^\/+/, '')}`;
}

export class CustomersService {
  async getMe(customerId: string) {
    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
      include: {
        user: { select: { phone: true, email: true, status: true, createdAt: true } },
        modeSetting: true,
        modeEligibilities: true,
        emergencyContacts: true,
      },
    });
    if (!customer) throw AppError.notFound('Customer not found');

    const sheEligible = modesService.isSheEligible(customer);
    const silverEligible = modesService.isSilverEligible(customer);

    return {
      ...customer,
      avatarUrl: publicMediaUrl(customer.avatarUrl),
      eligibility: {
        she: sheEligible,
        silver: silverEligible,
        combined: sheEligible && silverEligible,
      },
    };
  }

  async updateMe(
    customerId: string,
    input: {
      firstName?: string;
      lastName?: string;
      gender?: Gender;
      dateOfBirth?: string;
      experience?: ExperienceMode;
      preferredMode?: ExperienceMode;
      email?: string | null;
      profession?: string | null;
      preferredLanguage?: string | null;
    },
  ) {
    const existing = await prisma.customer.findUnique({
      where: { id: customerId },
      select: { dateOfBirth: true, dobVerified: true, userId: true },
    });
    if (!existing) throw AppError.notFound('Customer not found');

    const data: Prisma.CustomerUpdateInput = {};
    if (input.firstName !== undefined) data.firstName = input.firstName;
    if (input.lastName !== undefined) data.lastName = input.lastName;
    if (input.gender !== undefined) data.gender = input.gender;

    let nextDob = existing.dateOfBirth;
    let nextVerified = existing.dobVerified;

    if (input.dateOfBirth !== undefined) {
      nextDob = new Date(input.dateOfBirth);
      data.dateOfBirth = nextDob;
      // Changing DOB invalidates prior admin verification — never keep a stale verify flag.
      const changed =
        !existing.dateOfBirth ||
        existing.dateOfBirth.toISOString().slice(0, 10) !== nextDob.toISOString().slice(0, 10);
      if (changed) {
        nextVerified = false;
        data.dobVerified = false;
      }
    }

    const silverEligible = modesService.isSilverEligible({
      dateOfBirth: nextDob,
      dobVerified: nextVerified,
    });

    if (
      (input.experience === ExperienceMode.SILVER ||
        input.preferredMode === ExperienceMode.SILVER) &&
      !silverEligible
    ) {
      throw new AppError(
        'Silver Mode requires a verified date of birth with age 60+',
        403,
        'ELIGIBILITY_DENIED',
      );
    }

    if (input.experience !== undefined) data.experience = input.experience;

    if (input.profession !== undefined) {
      const profession = input.profession?.trim() || null;
      if (profession && !PROFESSIONS.has(profession)) {
        throw AppError.validation('Invalid profession');
      }
      data.profession = profession;
    }

    if (input.preferredLanguage !== undefined) {
      const language = input.preferredLanguage?.trim().toLowerCase() || null;
      if (language && !LANGUAGES.has(language)) {
        throw AppError.validation('Unsupported language');
      }
      data.preferredLanguage = language;
    }

    if (input.email !== undefined) {
      const trimmed = input.email?.trim() || null;
      if (trimmed && !EMAIL_RE.test(trimmed)) {
        throw AppError.validation('Invalid email address');
      }
      if (trimmed) {
        const clash = await prisma.user.findFirst({
          where: {
            email: trimmed,
            NOT: { id: existing.userId },
            deletedAt: null,
          },
          select: { id: true },
        });
        if (clash) {
          throw AppError.conflict('Email is already in use', 'CONFLICT');
        }
      }
      await prisma.user.update({
        where: { id: existing.userId },
        data: { email: trimmed },
      });
    }

    await prisma.customer.update({
      where: { id: customerId },
      data,
    });

    if (input.preferredMode) {
      await prisma.customerModeSetting.upsert({
        where: { customerId },
        create: { customerId, preferredMode: input.preferredMode },
        update: { preferredMode: input.preferredMode },
      });
    }

    return this.getMe(customerId);
  }

  /**
   * Store customer avatar (base64 JSON — matches Pilot selfie upload pattern for RN clients).
   */
  async uploadAvatar(
    customerId: string,
    input: { imageBase64: string; mimeType: string; fileName?: string },
  ) {
    const mime = (input.mimeType || 'image/jpeg').toLowerCase();
    if (!mime.startsWith('image/')) {
      throw AppError.badRequest('Avatar must be an image');
    }

    const cleaned = input.imageBase64.replace(/^data:[^;]+;base64,/, '').replace(/\s/g, '');
    let buffer: Buffer;
    try {
      buffer = Buffer.from(cleaned, 'base64');
    } catch {
      throw AppError.badRequest('Invalid avatar payload');
    }
    if (!buffer.length) throw AppError.badRequest('Avatar file is empty');
    if (buffer.length > 5 * 1024 * 1024) {
      throw AppError.badRequest('Avatar is too large (max 5 MB)');
    }

    const customer = await prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw AppError.notFound('Customer not found');

    const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
    const fileName = (input.fileName || `avatar.${ext}`).replace(/[^\w.\-]+/g, '_');
    const hash = createHash('sha256').update(buffer).digest('hex').slice(0, 16);
    const storageKey = `customers/${customerId}/avatar-${hash}.${ext}`;

    const uploadsRoot = join(process.cwd(), 'uploads');
    await mkdir(join(uploadsRoot, 'customers', customerId), { recursive: true });
    await writeFile(join(uploadsRoot, storageKey), buffer);

    const uploadedAt = new Date();
    await prisma.customer.update({
      where: { id: customerId },
      data: { avatarUrl: storageKey },
    });

    return {
      avatarUrl: publicMediaUrl(storageKey),
      remoteRef: storageKey,
      fileName,
      uploadedAt: uploadedAt.toISOString(),
      bytes: buffer.length,
    };
  }

  async removeAvatar(customerId: string) {
    const customer = await prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw AppError.notFound('Customer not found');
    await prisma.customer.update({
      where: { id: customerId },
      data: { avatarUrl: null },
    });
    return this.getMe(customerId);
  }

  async getPreferences(customerId: string) {
    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
      select: {
        userId: true,
        experience: true,
        modeSetting: true,
      },
    });
    if (!customer) throw AppError.notFound('Customer not found');

    const prefs = await prisma.notificationPreference.findMany({
      where: { userId: customer.userId },
    });

    const byChannel = Object.fromEntries(prefs.map((p) => [p.channel, p.enabled])) as Partial<
      Record<NotificationChannel, boolean>
    >;

    return {
      preferredMode: customer.modeSetting?.preferredMode ?? customer.experience,
      sheEnabled: customer.modeSetting?.sheEnabled ?? false,
      silverEnabled: customer.modeSetting?.silverEnabled ?? false,
      sheFallbackPolicy: customer.modeSetting?.sheFallbackPolicy ?? 'FAIL_WITH_MESSAGE',
      notifications: {
        push: byChannel.PUSH ?? true,
        sms: byChannel.SMS ?? true,
        inApp: byChannel.IN_APP ?? true,
        email: byChannel.EMAIL ?? false,
      },
    };
  }

  async updatePreferences(
    customerId: string,
    input: {
      preferredMode?: ExperienceMode;
      sheEnabled?: boolean;
      silverEnabled?: boolean;
      notifications?: {
        push?: boolean;
        sms?: boolean;
        inApp?: boolean;
        email?: boolean;
      };
    },
  ) {
    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true, userId: true, dateOfBirth: true, dobVerified: true },
    });
    if (!customer) throw AppError.notFound('Customer not found');

    if (input.preferredMode === ExperienceMode.SILVER) {
      const silverEligible = modesService.isSilverEligible({
        dateOfBirth: customer.dateOfBirth,
        dobVerified: customer.dobVerified,
      });
      if (!silverEligible) {
        throw new AppError(
          'Silver Mode requires a verified date of birth with age 60+',
          403,
          'ELIGIBILITY_DENIED',
        );
      }
    }

    const modeData: Prisma.CustomerModeSettingUpsertArgs['create'] = {
      customerId,
      preferredMode: input.preferredMode ?? ExperienceMode.STANDARD,
      sheEnabled: input.sheEnabled ?? false,
      silverEnabled: input.silverEnabled ?? false,
    };

    await prisma.customerModeSetting.upsert({
      where: { customerId },
      create: modeData,
      update: {
        ...(input.preferredMode !== undefined ? { preferredMode: input.preferredMode } : {}),
        ...(input.sheEnabled !== undefined ? { sheEnabled: input.sheEnabled } : {}),
        ...(input.silverEnabled !== undefined ? { silverEnabled: input.silverEnabled } : {}),
      },
    });

    if (input.notifications) {
      const channelMap: Array<{ channel: NotificationChannel; enabled: boolean | undefined }> = [
        { channel: NotificationChannel.PUSH, enabled: input.notifications.push },
        { channel: NotificationChannel.SMS, enabled: input.notifications.sms },
        { channel: NotificationChannel.IN_APP, enabled: input.notifications.inApp },
        { channel: NotificationChannel.EMAIL, enabled: input.notifications.email },
      ];
      for (const row of channelMap) {
        if (row.enabled === undefined) continue;
        await prisma.notificationPreference.upsert({
          where: {
            userId_channel: { userId: customer.userId, channel: row.channel },
          },
          create: {
            id: randomUUID(),
            userId: customer.userId,
            channel: row.channel,
            enabled: row.enabled,
          },
          update: { enabled: row.enabled },
        });
      }
    }

    return this.getPreferences(customerId);
  }

  async listEmergencyContacts(customerId: string) {
    return prisma.emergencyContact.findMany({
      where: { customerId },
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
    });
  }

  async addEmergencyContact(
    customerId: string,
    input: { name: string; phone: string; relation?: string; isPrimary?: boolean },
  ) {
    const customer = await prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw AppError.notFound('Customer not found');

    const { sosService } = await import('../sos/sos.service');
    return sosService.addEmergencyContact(customer.userId, {
      name: input.name,
      phone: input.phone,
      relationship: input.relation,
      relation: input.relation,
      isPrimary: input.isPrimary,
      customerId,
    });
  }

  /** Soft-delete the authenticated customer account and revoke all sessions. */
  async deleteAccount(customerId: string) {
    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
      select: { userId: true, user: { select: { deletedAt: true } } },
    });
    if (!customer) throw AppError.notFound('Customer not found');
    if (customer.user.deletedAt) {
      return { deleted: true };
    }

    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: customer.userId },
        data: {
          status: UserStatus.DELETED,
          deletedAt: new Date(),
          email: null,
        },
      });
      await tx.customer.update({
        where: { id: customerId },
        data: { avatarUrl: null },
      });
    });
    await revokeAllUserTokens(customer.userId);
    return { deleted: true };
  }

  async listSavedPlaces(customerId: string) {
    return prisma.savedPlace.findMany({
      where: { customerId },
      orderBy: [{ kind: 'asc' }, { createdAt: 'asc' }],
    });
  }

  async upsertSavedPlace(
    customerId: string,
    input: {
      id?: string;
      kind?: SavedPlaceKind;
      label: string;
      address?: string;
      latitude: number;
      longitude: number;
      placeId?: string;
    },
  ) {
    const label = input.label.trim();
    if (label.length < 2) throw AppError.validation('Place label is required');

    if (input.id) {
      const existing = await prisma.savedPlace.findFirst({
        where: { id: input.id, customerId },
      });
      if (!existing) throw AppError.notFound('Saved place not found');
      return prisma.savedPlace.update({
        where: { id: existing.id },
        data: {
          kind: input.kind ?? existing.kind,
          label,
          address: input.address?.trim() || null,
          latitude: input.latitude,
          longitude: input.longitude,
          placeId: input.placeId ?? existing.placeId,
        },
      });
    }

    return prisma.savedPlace.create({
      data: {
        id: randomUUID(),
        customerId,
        kind: input.kind ?? SavedPlaceKind.OTHER,
        label,
        address: input.address?.trim() || null,
        latitude: input.latitude,
        longitude: input.longitude,
        placeId: input.placeId,
      },
    });
  }

  async deleteSavedPlace(customerId: string, placeId: string) {
    const existing = await prisma.savedPlace.findFirst({
      where: { id: placeId, customerId },
    });
    if (!existing) throw AppError.notFound('Saved place not found');
    await prisma.savedPlace.delete({ where: { id: placeId } });
    return { deleted: true };
  }

  async listPaymentMethods(customerId: string) {
    return prisma.customerPaymentMethod.findMany({
      where: { customerId },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
  }

  async addPaymentMethod(
    customerId: string,
    input: {
      type: CustomerPaymentMethodType;
      label: string;
      detail?: string;
      vpa?: string;
      provider?: string;
      fingerprint?: string;
      last4?: string;
      isDefault?: boolean;
    },
  ) {
    const label = input.label.trim();
    if (!label) throw AppError.validation('Payment method label is required');

    if (input.fingerprint) {
      const dup = await prisma.customerPaymentMethod.findFirst({
        where: { customerId, fingerprint: input.fingerprint },
      });
      if (dup) {
        return prisma.customerPaymentMethod.update({
          where: { id: dup.id },
          data: {
            label,
            detail: input.detail,
            vpa: input.vpa,
            provider: input.provider,
            last4: input.last4,
            isDefault: input.isDefault ?? dup.isDefault,
          },
        });
      }
    }

    const makeDefault = input.isDefault === true;
    if (makeDefault) {
      await prisma.customerPaymentMethod.updateMany({
        where: { customerId, isDefault: true },
        data: { isDefault: false },
      });
    }

    return prisma.customerPaymentMethod.create({
      data: {
        id: randomUUID(),
        customerId,
        type: input.type,
        label,
        detail: input.detail,
        vpa: input.vpa,
        provider: input.provider,
        fingerprint: input.fingerprint,
        last4: input.last4,
        isDefault: makeDefault,
      },
    });
  }

  async deletePaymentMethod(customerId: string, methodId: string) {
    const existing = await prisma.customerPaymentMethod.findFirst({
      where: { id: methodId, customerId },
    });
    if (!existing) throw AppError.notFound('Payment method not found');
    await prisma.customerPaymentMethod.delete({ where: { id: methodId } });
    return { deleted: true };
  }

  async setDefaultPaymentMethod(customerId: string, methodId: string) {
    const existing = await prisma.customerPaymentMethod.findFirst({
      where: { id: methodId, customerId },
    });
    if (!existing) throw AppError.notFound('Payment method not found');
    await prisma.$transaction([
      prisma.customerPaymentMethod.updateMany({
        where: { customerId, isDefault: true },
        data: { isDefault: false },
      }),
      prisma.customerPaymentMethod.update({
        where: { id: methodId },
        data: { isDefault: true },
      }),
    ]);
    return this.listPaymentMethods(customerId);
  }

  async createSupportTicket(
    customerId: string,
    input: { subject: string; body: string },
  ) {
    const subject = input.subject.trim();
    const body = input.body.trim();
    if (subject.length < 3) throw AppError.validation('Subject must be at least 3 characters');
    if (body.length < 5) throw AppError.validation('Message must be at least 5 characters');

    return prisma.supportTicket.create({
      data: {
        customerId,
        subject: subject.slice(0, 200),
        body,
        status: 'OPEN',
      },
    });
  }

  async listMySupportTickets(customerId: string) {
    return prisma.supportTicket.findMany({
      where: { customerId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }
}

export const customersService = new CustomersService();

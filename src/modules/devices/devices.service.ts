import { prisma } from '../../config/database';
import { AppError } from '../../common/errors/AppError';
import { logger } from '../../config/logger';

export class DevicesService {
  async register(input: {
    userId: string;
    token: string;
    platform: 'ios' | 'android' | 'web';
  }) {
    const token = input.token.trim();
    if (token.length < 20 || token.length > 4096) {
      throw AppError.badRequest('Invalid device token');
    }

    const existing = await prisma.deviceToken.findUnique({ where: { token } });
    if (existing && existing.userId !== input.userId) {
      // Token moved devices / accounts — reassign.
      await prisma.deviceToken.update({
        where: { token },
        data: {
          userId: input.userId,
          platform: input.platform,
          isActive: true,
        },
      });
    } else {
      await prisma.deviceToken.upsert({
        where: { token },
        create: {
          userId: input.userId,
          token,
          platform: input.platform,
          isActive: true,
        },
        update: {
          platform: input.platform,
          isActive: true,
        },
      });
    }

    logger.info(
      { event: 'DEVICE_TOKEN_REGISTERED', userId: input.userId, platform: input.platform },
      'Device token registered',
    );
    return { registered: true };
  }

  async unregister(userId: string, token: string) {
    await prisma.deviceToken.updateMany({
      where: { userId, token },
      data: { isActive: false },
    });
    return { unregistered: true };
  }
}

export const devicesService = new DevicesService();

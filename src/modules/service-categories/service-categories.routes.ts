import { Router } from 'express';
import { prisma } from '../../config/database';
import { sendSuccess } from '../../common/utils/response';

export const serviceCategoriesRouter = Router();

serviceCategoriesRouter.get('/', async (_req, res, next) => {
  try {
    const items = await prisma.serviceCategory.findMany({
      where: { isActive: true },
      include: {
        vehicleCategory: true,
        pricingConfigs: {
          where: { isActive: true },
          orderBy: { version: 'desc' },
          take: 1,
          select: {
            id: true,
            currency: true,
            baseFare: true,
            perKmRate: true,
            perMinuteRate: true,
            waitingPerMinute: true,
            freeWaitingMinutes: true,
            bookingFee: true,
            minimumFare: true,
            cancellationFee: true,
            taxPercent: true,
            cityId: true,
            zoneId: true,
          },
        },
      },
      orderBy: { name: 'asc' },
    });
    sendSuccess(
      res,
      items.map((c) => {
        const pricing = c.pricingConfigs[0] ?? null;
        return {
          id: c.id,
          code: c.code,
          name: c.name,
          description: c.description,
          vehicleCategoryId: c.vehicleCategoryId,
          vehicleCategoryCode: c.vehicleCategory.code,
          capacity: c.vehicleCategory.capacity,
          // A category without an active pricing configuration cannot be
          // quoted or booked — clients must hide/disable it, not invent fares.
          bookable: pricing != null,
          pricing: pricing
            ? {
                pricingConfigurationId: pricing.id,
                currency: pricing.currency,
                baseFare: Number(pricing.baseFare),
                perKmRate: Number(pricing.perKmRate),
                perMinuteRate: Number(pricing.perMinuteRate),
                waitingPerMinute: Number(pricing.waitingPerMinute),
                freeWaitingMinutes: pricing.freeWaitingMinutes,
                bookingFee: Number(pricing.bookingFee),
                minimumFare: Number(pricing.minimumFare),
                cancellationFee: Number(pricing.cancellationFee),
                taxPercent: Number(pricing.taxPercent),
                cityId: pricing.cityId,
                zoneId: pricing.zoneId,
              }
            : null,
        };
      }),
    );
  } catch (error) {
    next(error);
  }
});

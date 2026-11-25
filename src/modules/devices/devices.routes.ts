import { Router } from 'express';
import { UserType } from '@prisma/client';
import { z } from 'zod';
import { authenticate, authorize } from '../../common/middleware/authenticate';
import { validateRequest } from '../../common/middleware/validateRequest';
import { sendSuccess } from '../../common/utils/response';
import { devicesService } from './devices.service';

export const devicesRouter = Router();

const registerSchema = z.object({
  token: z.string().min(20).max(4096),
  platform: z.enum(['ios', 'android', 'web']),
});

const unregisterSchema = z.object({
  token: z.string().min(20).max(4096),
});

devicesRouter.use(authenticate, authorize(UserType.CUSTOMER, UserType.PILOT));

devicesRouter.post(
  '/',
  validateRequest({ body: registerSchema }),
  async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const result = await devicesService.register({
        userId,
        token: req.body.token,
        platform: req.body.platform,
      });
      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  },
);

devicesRouter.delete(
  '/',
  validateRequest({ body: unregisterSchema }),
  async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const result = await devicesService.unregister(userId, req.body.token);
      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  },
);

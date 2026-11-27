import { Router } from 'express';
import { requirePermission } from '../../common/middleware/authenticate';
import { validateRequest } from '../../common/middleware/validateRequest';
import { sendSuccess } from '../../common/utils/response';
import { platformSettingsPatchSchema } from './platform-settings.schemas';
import { getPlatformSettings, updatePlatformSettings } from './platform-settings.service';

/** Mounted at /admin/settings (authenticate + ADMIN guard applied by the parent admin router). */
export const platformSettingsRouter = Router();

platformSettingsRouter.get('/general', requirePermission('settings:read'), async (_req, res, next) => {
  try {
    sendSuccess(res, await getPlatformSettings());
  } catch (error) {
    next(error);
  }
});

platformSettingsRouter.patch(
  '/general',
  requirePermission('settings:write'),
  validateRequest({ body: platformSettingsPatchSchema }),
  async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await updatePlatformSettings(req.body, {
          actorId: req.user!.id,
          ipAddress: req.ip,
          userAgent: req.header('user-agent'),
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

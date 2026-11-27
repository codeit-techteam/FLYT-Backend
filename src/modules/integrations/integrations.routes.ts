import { Router } from 'express';
import { requirePermission } from '../../common/middleware/authenticate';
import { sendSuccess } from '../../common/utils/response';
import { getIntegrationHealth } from './integrations.service';

/** Mounted at /admin/integrations (authenticate + ADMIN guard applied by the parent admin router). */
export const integrationsRouter = Router();

integrationsRouter.get('/health', requirePermission('integrations:read'), async (_req, res, next) => {
  try {
    sendSuccess(res, await getIntegrationHealth());
  } catch (error) {
    next(error);
  }
});

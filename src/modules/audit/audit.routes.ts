import { Router } from 'express';
import { requirePermission } from '../../common/middleware/authenticate';
import { validateRequest } from '../../common/middleware/validateRequest';
import { auditController } from './audit.controller';
import { auditLogListQuerySchema, auditLogParamsSchema } from './audit.schemas';

/** Mounted at /admin/audit-logs — replaces the legacy thin list with filtered + detail APIs. */
export const auditRouter = Router();

auditRouter.get(
  '/',
  requirePermission('audit_logs:read'),
  validateRequest({ query: auditLogListQuerySchema }),
  auditController.list,
);

auditRouter.get(
  '/:id',
  requirePermission('audit_logs:read'),
  validateRequest({ params: auditLogParamsSchema }),
  auditController.detail,
);

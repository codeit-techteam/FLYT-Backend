import { Router } from 'express';
import { requirePermission } from '../../common/middleware/authenticate';
import { validateRequest } from '../../common/middleware/validateRequest';
import { adminTeamController } from './admin-team.controller';
import {
  adminTeamListQuerySchema,
  adminTeamParamsSchema,
  inviteAdminSchema,
  invitationParamsSchema,
  updateAdminCitiesSchema,
  updateAdminRoleSchema,
} from './admin-team.schemas';

/** Mounted at /admin/team (authenticate + ADMIN already applied by parent). */
export const adminTeamRouter = Router();

adminTeamRouter.get(
  '/roles',
  requirePermission('admin_users:read'),
  adminTeamController.roles,
);

adminTeamRouter.get(
  '/',
  requirePermission('admin_users:read'),
  validateRequest({ query: adminTeamListQuerySchema }),
  adminTeamController.list,
);

adminTeamRouter.get(
  '/:adminId',
  requirePermission('admin_users:read'),
  validateRequest({ params: adminTeamParamsSchema }),
  adminTeamController.detail,
);

adminTeamRouter.post(
  '/invite',
  requirePermission('admin_users:invite'),
  validateRequest({ body: inviteAdminSchema }),
  adminTeamController.invite,
);

adminTeamRouter.post(
  '/invitations/:invitationId/resend',
  requirePermission('admin_users:invite'),
  validateRequest({ params: invitationParamsSchema }),
  adminTeamController.resendInvitation,
);

adminTeamRouter.post(
  '/invitations/:invitationId/revoke',
  requirePermission('admin_users:write'),
  validateRequest({ params: invitationParamsSchema }),
  adminTeamController.revokeInvitation,
);

adminTeamRouter.patch(
  '/:adminId/role',
  requirePermission('admin_users:write'),
  validateRequest({ params: adminTeamParamsSchema, body: updateAdminRoleSchema }),
  adminTeamController.updateRole,
);

adminTeamRouter.patch(
  '/:adminId/cities',
  requirePermission('admin_users:write'),
  validateRequest({ params: adminTeamParamsSchema, body: updateAdminCitiesSchema }),
  adminTeamController.updateCities,
);

adminTeamRouter.post(
  '/:adminId/suspend',
  requirePermission('admin_users:write'),
  validateRequest({ params: adminTeamParamsSchema }),
  adminTeamController.suspend,
);

adminTeamRouter.post(
  '/:adminId/reactivate',
  requirePermission('admin_users:write'),
  validateRequest({ params: adminTeamParamsSchema }),
  adminTeamController.reactivate,
);

adminTeamRouter.post(
  '/:adminId/deactivate',
  requirePermission('admin_users:write'),
  validateRequest({ params: adminTeamParamsSchema }),
  adminTeamController.deactivate,
);

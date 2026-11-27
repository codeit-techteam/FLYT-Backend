import type { NextFunction, Request, Response } from 'express';
import { sendSuccess } from '../../common/utils/response';
import { adminTeamService } from './admin-team.service';

function actorCtx(req: Request) {
  return {
    actorId: req.user!.id,
    actorRoles: req.user!.roles,
    ipAddress: req.ip,
    userAgent: req.header('user-agent'),
  };
}

export const adminTeamController = {
  list: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminTeamService.list(req.query as never));
    } catch (error) {
      next(error);
    }
  },

  detail: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminTeamService.getDetail(req.params.adminId!));
    } catch (error) {
      next(error);
    }
  },

  roles: async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminTeamService.listRoles());
    } catch (error) {
      next(error);
    }
  },

  invite: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminTeamService.invite(req.body, actorCtx(req)), 201);
    } catch (error) {
      next(error);
    }
  },

  resendInvitation: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminTeamService.resendInvitation(req.params.invitationId!, actorCtx(req)),
      );
    } catch (error) {
      next(error);
    }
  },

  revokeInvitation: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminTeamService.revokeInvitation(req.params.invitationId!, actorCtx(req)),
      );
    } catch (error) {
      next(error);
    }
  },

  updateRole: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminTeamService.updateRole(req.params.adminId!, req.body.role, actorCtx(req)),
      );
    } catch (error) {
      next(error);
    }
  },

  updateCities: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminTeamService.updateCities(
          req.params.adminId!,
          req.body.allowedCityIds,
          actorCtx(req),
        ),
      );
    } catch (error) {
      next(error);
    }
  },

  suspend: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminTeamService.suspend(req.params.adminId!, actorCtx(req)));
    } catch (error) {
      next(error);
    }
  },

  reactivate: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminTeamService.reactivate(req.params.adminId!, actorCtx(req)));
    } catch (error) {
      next(error);
    }
  },

  deactivate: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminTeamService.deactivate(req.params.adminId!, actorCtx(req)));
    } catch (error) {
      next(error);
    }
  },

  getInvitation: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminTeamService.getInvitationByToken(req.params.token!));
    } catch (error) {
      next(error);
    }
  },

  acceptInvitation: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminTeamService.acceptInvitation(req.body, {
          ipAddress: req.ip,
          userAgent: req.header('user-agent'),
        }),
      );
    } catch (error) {
      next(error);
    }
  },
};

import type { NextFunction, Request, Response } from 'express';
import { sendSuccess } from '../../common/utils/response';
import { getAuditLog, listAuditLogs } from './audit.service';

export const auditController = {
  list: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      // `req.query` is already parsed/coerced by validateRequest.
      sendSuccess(res, await listAuditLogs(req.query as never));
    } catch (error) {
      next(error);
    }
  },
  detail: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await getAuditLog(req.params.id!));
    } catch (error) {
      next(error);
    }
  },
};

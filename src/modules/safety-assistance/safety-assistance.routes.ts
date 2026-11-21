import { Router } from 'express';
import { SafetyAssistanceClosedReason, SafetyAssistanceStatus, UserType } from '@prisma/client';
import { z } from 'zod';
import { authenticate, authorize } from '../../common/middleware/authenticate';
import { validateRequest } from '../../common/middleware/validateRequest';
import { AppError } from '../../common/errors/AppError';
import { sendSuccess } from '../../common/utils/response';
import { safetyAssistanceService } from './safety-assistance.service';

export const safetyAssistanceRouter = Router();

const sessionIdParams = z.object({ sessionId: z.string().uuid() });

/** Provider webhook — no JWT; signature verified inside the voice provider. */
safetyAssistanceRouter.post('/call/webhook', async (req, res, next) => {
  try {
    sendSuccess(res, await safetyAssistanceService.handleCallWebhook(req.headers, req.body));
  } catch (error) {
    next(error);
  }
});

const customerRouter = Router();
customerRouter.use(authenticate, authorize(UserType.CUSTOMER));

customerRouter.post(
  '/request',
  validateRequest({
    body: z.object({ rideId: z.string().uuid() }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      const session = await safetyAssistanceService.requestAssistance(
        req.user.customerId,
        req.body.rideId,
      );
      // Auto-initiate call when an operator was assigned immediately
      if (session.status === 'ASSIGNED' && session.assignedOperatorId) {
        const withCall = await safetyAssistanceService.initiateCall(session.id, req.user.id);
        sendSuccess(res, withCall.session, 201);
        return;
      }
      sendSuccess(res, session, 201);
    } catch (error) {
      next(error);
    }
  },
);

customerRouter.get('/active', async (req, res, next) => {
  try {
    if (!req.user?.customerId) throw AppError.forbidden();
    sendSuccess(res, await safetyAssistanceService.getActiveForCustomer(req.user.customerId));
  } catch (error) {
    next(error);
  }
});

customerRouter.get(
  '/:sessionId',
  validateRequest({ params: sessionIdParams }),
  async (req, res, next) => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      sendSuccess(
        res,
        await safetyAssistanceService.getSession(req.params.sessionId!, {
          customerId: req.user.customerId,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

customerRouter.post(
  '/:sessionId/cancel',
  validateRequest({ params: sessionIdParams }),
  async (req, res, next) => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      sendSuccess(
        res,
        await safetyAssistanceService.cancelByCustomer(req.user.customerId, req.params.sessionId!),
      );
    } catch (error) {
      next(error);
    }
  },
);

customerRouter.post(
  '/:sessionId/end',
  validateRequest({ params: sessionIdParams }),
  async (req, res, next) => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      sendSuccess(
        res,
        await safetyAssistanceService.cancelByCustomer(req.user.customerId, req.params.sessionId!),
      );
    } catch (error) {
      next(error);
    }
  },
);

customerRouter.post(
  '/:sessionId/retry-call',
  validateRequest({ params: sessionIdParams }),
  async (req, res, next) => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      await safetyAssistanceService.getSession(req.params.sessionId!, {
        customerId: req.user.customerId,
      });
      const result = await safetyAssistanceService.retryCall(req.params.sessionId!, req.user.id);
      sendSuccess(res, result.session);
    } catch (error) {
      next(error);
    }
  },
);

safetyAssistanceRouter.use(customerRouter);

export const adminSafetyAssistanceRouter = Router();
adminSafetyAssistanceRouter.use(authenticate, authorize(UserType.ADMIN));

adminSafetyAssistanceRouter.get('/stats', async (_req, res, next) => {
  try {
    sendSuccess(res, await safetyAssistanceService.getDashboardStats());
  } catch (error) {
    next(error);
  }
});

adminSafetyAssistanceRouter.get(
  '/',
  validateRequest({
    query: z.object({
      status: z.nativeEnum(SafetyAssistanceStatus).optional(),
      limit: z.coerce.number().int().positive().max(200).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await safetyAssistanceService.listSessions({
          status: req.query.status as SafetyAssistanceStatus | undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyAssistanceRouter.get(
  '/:sessionId',
  validateRequest({ params: sessionIdParams }),
  async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await safetyAssistanceService.getSession(req.params.sessionId!, {
          adminId: req.user?.adminId,
          userId: req.user?.id,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyAssistanceRouter.post(
  '/:sessionId/assign',
  validateRequest({ params: sessionIdParams }),
  async (req, res, next) => {
    try {
      if (!req.user?.id) throw AppError.forbidden();
      sendSuccess(res, await safetyAssistanceService.acceptSession(req.params.sessionId!, req.user.id));
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyAssistanceRouter.post(
  '/:sessionId/reassign',
  validateRequest({
    params: sessionIdParams,
    body: z.object({ operatorId: z.string().uuid() }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.id) throw AppError.forbidden();
      sendSuccess(
        res,
        await safetyAssistanceService.reassign(
          req.params.sessionId!,
          req.body.operatorId,
          req.user.id,
        ),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyAssistanceRouter.post(
  '/:sessionId/escalate',
  validateRequest({
    params: sessionIdParams,
    body: z.object({ notes: z.string().max(1000).optional() }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.id) throw AppError.forbidden();
      sendSuccess(
        res,
        await safetyAssistanceService.escalateToSos(
          req.params.sessionId!,
          req.user.id,
          req.body.notes,
        ),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyAssistanceRouter.post(
  '/:sessionId/notes',
  validateRequest({
    params: sessionIdParams,
    body: z.object({ note: z.string().min(1).max(2000) }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.id) throw AppError.forbidden();
      sendSuccess(
        res,
        await safetyAssistanceService.addNote(req.params.sessionId!, req.body.note, req.user.id),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyAssistanceRouter.post(
  '/:sessionId/end',
  validateRequest({
    params: sessionIdParams,
    body: z
      .object({
        reason: z.nativeEnum(SafetyAssistanceClosedReason).optional(),
      })
      .optional(),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.id) throw AppError.forbidden();
      sendSuccess(
        res,
        await safetyAssistanceService.endByOperatorOrAdmin(
          req.params.sessionId!,
          req.body?.reason ?? SafetyAssistanceClosedReason.OPERATOR_ENDED,
          req.user.id,
        ),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyAssistanceRouter.post(
  '/:sessionId/retry-call',
  validateRequest({ params: sessionIdParams }),
  async (req, res, next) => {
    try {
      if (!req.user?.id) throw AppError.forbidden();
      const result = await safetyAssistanceService.retryCall(req.params.sessionId!, req.user.id);
      sendSuccess(res, result.session);
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyAssistanceRouter.get(
  '/:sessionId/pilot-location',
  validateRequest({ params: sessionIdParams }),
  async (req, res, next) => {
    try {
      if (!req.user?.id) throw AppError.forbidden();
      sendSuccess(
        res,
        await safetyAssistanceService.getPilotLocationForSession(req.params.sessionId!, req.user.id),
      );
    } catch (error) {
      next(error);
    }
  },
);

export const adminSafetyOperatorsRouter = Router();
adminSafetyOperatorsRouter.use(authenticate, authorize(UserType.ADMIN));

adminSafetyOperatorsRouter.get('/', async (_req, res, next) => {
  try {
    sendSuccess(res, await safetyAssistanceService.listOperators());
  } catch (error) {
    next(error);
  }
});

adminSafetyOperatorsRouter.post(
  '/',
  validateRequest({
    body: z.object({
      userId: z.string().uuid(),
      displayName: z.string().min(1).max(120),
      phone: z.string().min(8).max(20),
      avatarUrl: z.string().url().optional(),
      isAvailable: z.boolean().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      sendSuccess(res, await safetyAssistanceService.upsertOperator(req.body), 201);
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyOperatorsRouter.patch(
  '/:operatorId',
  validateRequest({
    params: z.object({ operatorId: z.string().uuid() }),
    body: z.object({
      isAvailable: z.boolean().optional(),
      displayName: z.string().min(1).max(120).optional(),
      phone: z.string().min(8).max(20).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await safetyAssistanceService.updateOperator(req.params.operatorId!, req.body),
      );
    } catch (error) {
      next(error);
    }
  },
);

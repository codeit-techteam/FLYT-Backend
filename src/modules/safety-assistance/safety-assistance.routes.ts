import { Router } from 'express';
import {
  SafetyAssistanceClosedReason,
  SafetyAssistancePriority,
  SafetyAssistanceStatus,
  SafetyOperatorEmploymentType,
  SafetyOperatorShift,
  SafetyOperatorStatus,
  UserType,
} from '@prisma/client';
import { z } from 'zod';
import { authenticate, authorize } from '../../common/middleware/authenticate';
import { validateRequest } from '../../common/middleware/validateRequest';
import { AppError } from '../../common/errors/AppError';
import { sendSuccess } from '../../common/utils/response';
import { safetyAssistanceService } from './safety-assistance.service';
import { operatorWorkforceService } from './operator-workforce';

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

const historyQuerySchema = z.object({
  status: z.nativeEnum(SafetyAssistanceStatus).optional(),
  priority: z.nativeEnum(SafetyAssistancePriority).optional(),
  operatorId: z.string().uuid().optional(),
  customerId: z.string().uuid().optional(),
  rideId: z.string().uuid().optional(),
  city: z.string().max(80).optional(),
  closedReason: z.nativeEnum(SafetyAssistanceClosedReason).optional(),
  escalated: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  reassigned: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  includeEscalated: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  q: z.string().max(120).optional(),
  dateField: z.enum(['requested', 'closed']).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  limit: z.coerce.number().int().positive().max(200).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
  sortBy: z.enum(['requestedAt', 'closedAt', 'assignedAt', 'status']).optional(),
  sortDir: z.enum(['asc', 'desc']).optional(),
});

adminSafetyAssistanceRouter.get('/stats', async (_req, res, next) => {
  try {
    sendSuccess(res, await safetyAssistanceService.getDashboardStats());
  } catch (error) {
    next(error);
  }
});

adminSafetyAssistanceRouter.get('/provider-health', async (_req, res, next) => {
  try {
    sendSuccess(res, safetyAssistanceService.getProviderHealth());
  } catch (error) {
    next(error);
  }
});

adminSafetyAssistanceRouter.get(
  '/history/stats',
  validateRequest({ query: historyQuerySchema }),
  async (req, res, next) => {
    try {
      sendSuccess(res, await safetyAssistanceService.getHistoryStats(req.query as never));
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyAssistanceRouter.get(
  '/history/export',
  validateRequest({ query: historyQuerySchema }),
  async (req, res, next) => {
    try {
      if (!req.user?.id) throw AppError.forbidden();
      const result = await safetyAssistanceService.exportHistory(req.query as never, req.user.id);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="flyt-assistance-history-${new Date().toISOString().slice(0, 10)}.csv"`,
      );
      res.status(200).send(result.csv);
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyAssistanceRouter.get(
  '/history',
  validateRequest({ query: historyQuerySchema }),
  async (req, res, next) => {
    try {
      sendSuccess(res, await safetyAssistanceService.listHistory(req.query as never));
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyAssistanceRouter.get(
  '/',
  validateRequest({
    query: z.object({
      status: z.nativeEnum(SafetyAssistanceStatus).optional(),
      priority: z.nativeEnum(SafetyAssistancePriority).optional(),
      operatorId: z.string().uuid().optional(),
      q: z.string().max(120).optional(),
      activeOnly: z
        .enum(['true', 'false'])
        .optional()
        .transform((v) => v === 'true'),
      historyOnly: z
        .enum(['true', 'false'])
        .optional()
        .transform((v) => v === 'true'),
      limit: z.coerce.number().int().positive().max(200).optional(),
      offset: z.coerce.number().int().nonnegative().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await safetyAssistanceService.listSessions({
          status: req.query.status as SafetyAssistanceStatus | undefined,
          priority: req.query.priority as SafetyAssistancePriority | undefined,
          operatorId: req.query.operatorId as string | undefined,
          q: req.query.q as string | undefined,
          activeOnly: req.query.activeOnly as boolean | undefined,
          historyOnly: req.query.historyOnly as boolean | undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
          offset: req.query.offset ? Number(req.query.offset) : undefined,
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
      const result = await safetyAssistanceService.escalateToSos(
        req.params.sessionId!,
        req.user.id,
        req.body.notes,
      );
      // Return session as primary payload for admin clients; include incident link.
      sendSuccess(res, { ...result.session, linkedIncidentId: result.incident.id });
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyAssistanceRouter.post(
  '/:sessionId/priority',
  validateRequest({
    params: sessionIdParams,
    body: z.object({ priority: z.nativeEnum(SafetyAssistancePriority) }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.id) throw AppError.forbidden();
      sendSuccess(
        res,
        await safetyAssistanceService.updatePriority(
          req.params.sessionId!,
          req.body.priority,
          req.user.id,
        ),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyAssistanceRouter.get(
  '/:sessionId/timeline',
  validateRequest({ params: sessionIdParams }),
  async (req, res, next) => {
    try {
      sendSuccess(res, await safetyAssistanceService.getTimeline(req.params.sessionId!));
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyAssistanceRouter.get(
  '/:sessionId/investigation',
  validateRequest({ params: sessionIdParams }),
  async (req, res, next) => {
    try {
      sendSuccess(res, await safetyAssistanceService.getInvestigation(req.params.sessionId!));
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyAssistanceRouter.get(
  '/:sessionId/map-context',
  validateRequest({ params: sessionIdParams }),
  async (req, res, next) => {
    try {
      if (!req.user?.id) throw AppError.forbidden();
      sendSuccess(
        res,
        await safetyAssistanceService.getSessionMapContext(req.params.sessionId!, req.user.id),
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
    body: z.object({
      note: z.string().min(1).max(2000),
      noteType: z
        .enum(['INVESTIGATION', 'FOLLOW_UP', 'OPERATIONAL', 'RESOLUTION', 'GENERAL'])
        .optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.id) throw AppError.forbidden();
      sendSuccess(
        res,
        await safetyAssistanceService.addNote(
          req.params.sessionId!,
          req.body.note,
          req.user.id,
          req.body.noteType ?? 'GENERAL',
        ),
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
    body: z.object({
      reason: z.nativeEnum(SafetyAssistanceClosedReason).optional(),
      resolutionNotes: z.string().min(3).max(2000),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.id) throw AppError.forbidden();
      sendSuccess(
        res,
        await safetyAssistanceService.endByOperatorOrAdmin(
          req.params.sessionId!,
          req.body.reason ?? SafetyAssistanceClosedReason.OPERATOR_ENDED,
          req.user.id,
          req.body.resolutionNotes,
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

const indianOrE164Phone = z
  .string()
  .min(8)
  .max(20)
  .refine((v) => /^\+91[6-9]\d{9}$/.test(v) || /^[6-9]\d{9}$/.test(v) || /^\+\d{8,15}$/.test(v), {
    message: 'Phone must be a valid Indian mobile or E.164 number',
  });

const operatorCreateBody = z.object({
  userId: z.string().uuid(),
  displayName: z.string().min(1).max(120),
  phone: indianOrE164Phone,
  alternatePhone: indianOrE164Phone.optional().nullable(),
  email: z.string().email().max(255).optional().nullable(),
  avatarUrl: z.string().url().optional().nullable(),
  city: z.string().max(80).optional().nullable(),
  department: z.string().max(80).optional().nullable(),
  roleTitle: z.string().max(80).optional().nullable(),
  team: z.string().max(80).optional().nullable(),
  shift: z.nativeEnum(SafetyOperatorShift).optional().nullable(),
  employmentType: z.nativeEnum(SafetyOperatorEmploymentType).optional().nullable(),
  joiningDate: z.string().optional().nullable(),
  dateOfBirth: z.string().optional().nullable(),
  gender: z.string().max(32).optional().nullable(),
  emergencyContactName: z.string().max(120).optional().nullable(),
  emergencyContactPhone: indianOrE164Phone.optional().nullable(),
  supervisorId: z.string().uuid().optional().nullable(),
  canHandleAssistance: z.boolean().optional(),
  canHandleSos: z.boolean().optional(),
  canEscalateIncidents: z.boolean().optional(),
  isSupervisor: z.boolean().optional(),
  isAvailable: z.boolean().optional(),
  operatorStatus: z.nativeEnum(SafetyOperatorStatus).optional(),
  maxConcurrentSessions: z.number().int().min(1).max(10).optional(),
  shiftStartsAt: z.string().datetime().optional().nullable(),
  shiftEndsAt: z.string().datetime().optional().nullable(),
});

adminSafetyOperatorsRouter.get('/stats', async (_req, res, next) => {
  try {
    sendSuccess(res, await operatorWorkforceService.getWorkforceStats());
  } catch (error) {
    next(error);
  }
});

adminSafetyOperatorsRouter.get(
  '/',
  validateRequest({
    query: z.object({
      status: z.nativeEnum(SafetyOperatorStatus).optional(),
      isAvailable: z
        .enum(['true', 'false'])
        .optional()
        .transform((v) => (v === undefined ? undefined : v === 'true')),
      city: z.string().max(80).optional(),
      shift: z.nativeEnum(SafetyOperatorShift).optional(),
      department: z.string().max(80).optional(),
      hasActiveSession: z
        .enum(['true', 'false'])
        .optional()
        .transform((v) => (v === undefined ? undefined : v === 'true')),
      joinedFrom: z.string().optional(),
      joinedTo: z.string().optional(),
      q: z.string().max(120).optional(),
      limit: z.coerce.number().int().positive().max(200).optional(),
      offset: z.coerce.number().int().nonnegative().optional(),
      /** When true, return paginated { operators, total }. Default: flat array for legacy clients. */
      paged: z
        .enum(['true', 'false'])
        .optional()
        .transform((v) => v === 'true'),
    }),
  }),
  async (req, res, next) => {
    try {
      const q = req.query as {
        status?: SafetyOperatorStatus;
        isAvailable?: boolean;
        city?: string;
        shift?: SafetyOperatorShift;
        department?: string;
        hasActiveSession?: boolean;
        joinedFrom?: string;
        joinedTo?: string;
        q?: string;
        limit?: number;
        offset?: number;
        paged?: boolean;
      };

      const hasFilters = Boolean(
        q.status ||
          q.isAvailable !== undefined ||
          q.city ||
          q.shift ||
          q.department ||
          q.hasActiveSession !== undefined ||
          q.joinedFrom ||
          q.joinedTo ||
          q.q ||
          q.limit ||
          q.offset ||
          q.paged,
      );

      if (hasFilters) {
        sendSuccess(
          res,
          await safetyAssistanceService.listOperatorsPaged({
            status: q.status,
            isAvailable: q.isAvailable,
            city: q.city,
            shift: q.shift,
            department: q.department,
            hasActiveSession: q.hasActiveSession,
            joinedFrom: q.joinedFrom,
            joinedTo: q.joinedTo,
            q: q.q,
            limit: q.limit,
            offset: q.offset,
          }),
        );
        return;
      }

      sendSuccess(res, await safetyAssistanceService.listOperators());
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyOperatorsRouter.get(
  '/:operatorId',
  validateRequest({ params: z.object({ operatorId: z.string().uuid() }) }),
  async (req, res, next) => {
    try {
      sendSuccess(res, await operatorWorkforceService.getOperator(req.params.operatorId!));
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyOperatorsRouter.get(
  '/:operatorId/performance',
  validateRequest({
    params: z.object({ operatorId: z.string().uuid() }),
    query: z.object({
      range: z.enum(['today', '7d', '30d', 'custom']).optional(),
      from: z.string().optional(),
      to: z.string().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await operatorWorkforceService.getPerformance(req.params.operatorId!, {
          range: req.query.range as 'today' | '7d' | '30d' | 'custom' | undefined,
          from: req.query.from as string | undefined,
          to: req.query.to as string | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyOperatorsRouter.get(
  '/:operatorId/audit',
  validateRequest({
    params: z.object({ operatorId: z.string().uuid() }),
    query: z.object({
      limit: z.coerce.number().int().positive().max(200).optional(),
      offset: z.coerce.number().int().nonnegative().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await operatorWorkforceService.getAuditEvents(req.params.operatorId!, {
          limit: req.query.limit ? Number(req.query.limit) : undefined,
          offset: req.query.offset ? Number(req.query.offset) : undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyOperatorsRouter.post(
  '/',
  validateRequest({ body: operatorCreateBody }),
  async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await safetyAssistanceService.upsertOperator(
          req.body,
          req.user?.id,
          req.ip,
        ),
        201,
      );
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
      operatorStatus: z.nativeEnum(SafetyOperatorStatus).optional(),
      displayName: z.string().min(1).max(120).optional(),
      phone: indianOrE164Phone.optional(),
      alternatePhone: indianOrE164Phone.optional().nullable(),
      email: z.string().email().max(255).optional().nullable(),
      avatarUrl: z.string().url().optional().nullable(),
      city: z.string().max(80).optional().nullable(),
      department: z.string().max(80).optional().nullable(),
      roleTitle: z.string().max(80).optional().nullable(),
      team: z.string().max(80).optional().nullable(),
      shift: z.nativeEnum(SafetyOperatorShift).optional().nullable(),
      employmentType: z.nativeEnum(SafetyOperatorEmploymentType).optional().nullable(),
      joiningDate: z.string().optional().nullable(),
      dateOfBirth: z.string().optional().nullable(),
      gender: z.string().max(32).optional().nullable(),
      emergencyContactName: z.string().max(120).optional().nullable(),
      emergencyContactPhone: indianOrE164Phone.optional().nullable(),
      supervisorId: z.string().uuid().optional().nullable(),
      canHandleAssistance: z.boolean().optional(),
      canHandleSos: z.boolean().optional(),
      canEscalateIncidents: z.boolean().optional(),
      isSupervisor: z.boolean().optional(),
      maxConcurrentSessions: z.number().int().min(1).max(10).optional(),
      shiftStartsAt: z.string().datetime().optional().nullable(),
      shiftEndsAt: z.string().datetime().optional().nullable(),
      supervisorOverride: z.boolean().optional(),
      reason: z.string().max(500).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await safetyAssistanceService.updateOperator(
          req.params.operatorId!,
          req.body,
          req.user?.id,
          req.ip,
        ),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyOperatorsRouter.post(
  '/:operatorId/status',
  validateRequest({
    params: z.object({ operatorId: z.string().uuid() }),
    body: z.object({
      operatorStatus: z.nativeEnum(SafetyOperatorStatus),
      reason: z.string().max(500).optional(),
      suspendedUntil: z.string().datetime().optional(),
      supervisorOverride: z.boolean().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await operatorWorkforceService.updateStatus(
          req.params.operatorId!,
          req.body,
          req.user?.id,
          req.ip,
        ),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyOperatorsRouter.post(
  '/:operatorId/suspend',
  validateRequest({
    params: z.object({ operatorId: z.string().uuid() }),
    body: z.object({
      reason: z.string().min(3).max(500),
      suspendedUntil: z.string().datetime().optional(),
      supervisorOverride: z.boolean().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await operatorWorkforceService.suspend(req.params.operatorId!, req.body, req.user?.id, req.ip),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyOperatorsRouter.post(
  '/:operatorId/reactivate',
  validateRequest({
    params: z.object({ operatorId: z.string().uuid() }),
    body: z.object({ reason: z.string().max(500).optional() }).optional(),
  }),
  async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await operatorWorkforceService.reactivate(
          req.params.operatorId!,
          req.user?.id,
          req.ip,
          req.body?.reason,
        ),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSafetyOperatorsRouter.post(
  '/:operatorId/shift',
  validateRequest({
    params: z.object({ operatorId: z.string().uuid() }),
    body: z.object({
      shift: z.nativeEnum(SafetyOperatorShift),
      shiftStartsAt: z.string().datetime().optional().nullable(),
      shiftEndsAt: z.string().datetime().optional().nullable(),
      reason: z.string().max(500).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await operatorWorkforceService.assignShift(
          req.params.operatorId!,
          req.body,
          req.user?.id,
          req.ip,
        ),
      );
    } catch (error) {
      next(error);
    }
  },
);

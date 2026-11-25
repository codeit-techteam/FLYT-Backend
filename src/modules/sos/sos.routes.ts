import { Router } from 'express';
import { UserType } from '@prisma/client';
import { z } from 'zod';
import { authenticate, authorize } from '../../common/middleware/authenticate';
import { validateRequest } from '../../common/middleware/validateRequest';
import { AppError } from '../../common/errors/AppError';
import { sendSuccess } from '../../common/utils/response';
import { sosService } from './sos.service';
import { sosAdminService } from './sos-admin.service';
import { sosCompensationService } from './sos-compensation.service';
import { sosDispatchService } from './sos-dispatch.service';
import { sosResponderService } from './sos-responder.service';
import { safetyReportsService } from './safety-reports.service';
import { SafetyReportStatus } from '@prisma/client';

const locationBody = z.object({
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  accuracy: z.number().positive().max(5000).optional(),
  recordedAt: z.string().datetime().optional(),
  activeRideId: z.string().uuid().optional(),
  incidentType: z
    .enum(['CUSTOMER_SOS', 'PILOT_SOS', 'ASSISTANCE_ESCALATION', 'MANUAL_ADMIN'])
    .optional(),
  source: z.string().max(64).optional(),
  notes: z.string().max(500).optional(),
  idempotencyKey: z.string().max(128).optional(),
});

const contactBody = z.object({
  name: z.string().min(1).max(120),
  phone: z.string().min(10).max(20),
  relationship: z.string().max(64).optional(),
  relation: z.string().max(64).optional(),
  isPrimary: z.boolean().optional(),
  notifyOnSos: z.boolean().optional(),
});

// ── User SOS routes (Customer + Pilot) ───────────────────────────────────────

export const sosRouter = Router();

sosRouter.use(authenticate);

sosRouter.post(
  '/trigger',
  authorize(UserType.CUSTOMER, UserType.PILOT),
  validateRequest({ body: locationBody }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      const headerIdempotency = req.header('Idempotency-Key') ?? undefined;
      sendSuccess(
        res,
        await sosService.trigger({
          userId: req.user.id,
          userType: req.user.userType as 'CUSTOMER' | 'PILOT',
          customerId: req.user.customerId,
          pilotId: req.user.pilotId,
          ...req.body,
          idempotencyKey: req.body.idempotencyKey ?? headerIdempotency,
        }),
        201,
      );
    } catch (error) {
      next(error);
    }
  },
);

sosRouter.get('/active', authorize(UserType.CUSTOMER, UserType.PILOT), async (req, res, next) => {
  try {
    if (!req.user) throw AppError.forbidden();
    sendSuccess(res, await sosService.getActiveForUser(req.user.id));
  } catch (error) {
    next(error);
  }
});

sosRouter.get('/', authorize(UserType.CUSTOMER, UserType.PILOT), async (req, res, next) => {
  try {
    if (!req.user) throw AppError.forbidden();
    sendSuccess(res, await sosService.listForUser(req.user.id));
  } catch (error) {
    next(error);
  }
});

sosRouter.get(
  '/emergency-contacts',
  authorize(UserType.CUSTOMER, UserType.PILOT),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(res, await sosService.listEmergencyContacts(req.user.id));
    } catch (error) {
      next(error);
    }
  },
);

sosRouter.post(
  '/emergency-contacts',
  authorize(UserType.CUSTOMER, UserType.PILOT),
  validateRequest({ body: contactBody }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosService.addEmergencyContact(req.user.id, {
          ...req.body,
          customerId: req.user.customerId,
        }),
        201,
      );
    } catch (error) {
      next(error);
    }
  },
);

sosRouter.patch(
  '/emergency-contacts/:contactId',
  authorize(UserType.CUSTOMER, UserType.PILOT),
  validateRequest({
    body: contactBody.partial().extend({
      allowLiveLink: z.boolean().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosService.updateEmergencyContact(req.user.id, req.params.contactId!, req.body),
      );
    } catch (error) {
      next(error);
    }
  },
);

sosRouter.delete(
  '/emergency-contacts/:contactId',
  authorize(UserType.CUSTOMER, UserType.PILOT),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosService.deleteEmergencyContact(req.user.id, req.params.contactId!),
      );
    } catch (error) {
      next(error);
    }
  },
);

sosRouter.post(
  '/emergency-contacts/:contactId/verify',
  authorize(UserType.CUSTOMER, UserType.PILOT),
  validateRequest({
    body: z.object({
      otp: z.string().min(4).max(8).optional(),
      requestOtp: z.boolean().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      if (req.body.requestOtp || !req.body.otp) {
        sendSuccess(
          res,
          await sosService.requestContactVerification(req.user.id, req.params.contactId!),
        );
        return;
      }
      sendSuccess(
        res,
        await sosService.verifyEmergencyContact(
          req.user.id,
          req.params.contactId!,
          req.body.otp,
        ),
      );
    } catch (error) {
      next(error);
    }
  },
);

const reportBody = z.object({
  category: z.string().min(1).max(64),
  description: z.string().min(10).max(4000),
  rideId: z.string().uuid().optional(),
  tripId: z.string().uuid().optional(),
  occurredAt: z.string().datetime().optional(),
  preferredContactMethod: z.enum(['phone', 'email', 'in_app']).optional(),
  evidenceUri: z.string().min(1).max(2048).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  accuracy: z.number().positive().max(5000).optional(),
  idempotencyKey: z.string().max(128).optional(),
});

sosRouter.post(
  '/reports',
  authorize(UserType.CUSTOMER, UserType.PILOT),
  validateRequest({ body: reportBody }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      const headerIdempotency = req.header('Idempotency-Key') ?? undefined;
      const result = await safetyReportsService.create({
        userId: req.user.id,
        userType: req.user.userType as 'CUSTOMER' | 'PILOT',
        customerId: req.user.customerId,
        pilotId: req.user.pilotId,
        category: req.body.category,
        description: req.body.description,
        rideId: req.body.rideId ?? req.body.tripId,
        occurredAt: req.body.occurredAt,
        preferredContactMethod: req.body.preferredContactMethod,
        evidenceUri: req.body.evidenceUri,
        latitude: req.body.latitude,
        longitude: req.body.longitude,
        accuracy: req.body.accuracy,
        idempotencyKey: req.body.idempotencyKey ?? headerIdempotency,
      });
      sendSuccess(res, result.report, result.duplicated ? 200 : 201);
    } catch (error) {
      next(error);
    }
  },
);

sosRouter.get('/reports', authorize(UserType.CUSTOMER, UserType.PILOT), async (req, res, next) => {
  try {
    if (!req.user) throw AppError.forbidden();
    sendSuccess(
      res,
      await safetyReportsService.listForUser(req.user.id, {
        limit: req.query.limit ? Number(req.query.limit) : undefined,
        offset: req.query.offset ? Number(req.query.offset) : undefined,
      }),
    );
  } catch (error) {
    next(error);
  }
});

sosRouter.get(
  '/reports/:reportId',
  authorize(UserType.CUSTOMER, UserType.PILOT),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(res, await safetyReportsService.getForUser(req.params.reportId!, req.user.id));
    } catch (error) {
      next(error);
    }
  },
);

sosRouter.get(
  '/:incidentId',
  authorize(UserType.CUSTOMER, UserType.PILOT, UserType.ADMIN),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosService.getIncidentForActor(req.params.incidentId!, {
          userId: req.user.id,
          userType: req.user.userType,
          customerId: req.user.customerId,
          pilotId: req.user.pilotId,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

sosRouter.post(
  '/:incidentId/cancel',
  authorize(UserType.CUSTOMER, UserType.PILOT),
  validateRequest({
    body: z.object({ reason: z.string().max(500).optional() }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosService.cancel(
          req.params.incidentId!,
          {
            userId: req.user.id,
            userType: req.user.userType,
            customerId: req.user.customerId,
            pilotId: req.user.pilotId,
          },
          req.body.reason,
        ),
      );
    } catch (error) {
      next(error);
    }
  },
);

sosRouter.post(
  '/:incidentId/false-alarm',
  authorize(UserType.CUSTOMER, UserType.PILOT),
  validateRequest({
    body: z.object({ reason: z.string().max(500).optional() }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosService.falseAlarm(
          req.params.incidentId!,
          {
            userId: req.user.id,
            userType: req.user.userType,
            customerId: req.user.customerId,
            pilotId: req.user.pilotId,
          },
          req.body.reason,
        ),
      );
    } catch (error) {
      next(error);
    }
  },
);

sosRouter.post(
  '/:incidentId/location',
  authorize(UserType.CUSTOMER, UserType.PILOT),
  validateRequest({
    body: z.object({
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
      accuracy: z.number().positive().max(5000).optional(),
      heading: z.number().optional(),
      speed: z.number().optional(),
      recordedAt: z.string().datetime().optional(),
      source: z.string().max(32).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosService.updateLocation({
          incidentId: req.params.incidentId!,
          userId: req.user.id,
          ...req.body,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

sosRouter.get(
  '/:incidentId/location',
  authorize(UserType.CUSTOMER, UserType.PILOT, UserType.ADMIN),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      // Access check via getIncidentForActor
      await sosService.getIncidentForActor(req.params.incidentId!, {
        userId: req.user.id,
        userType: req.user.userType,
        customerId: req.user.customerId,
        pilotId: req.user.pilotId,
      });
      sendSuccess(res, await sosService.getLatestLocation(req.params.incidentId!));
    } catch (error) {
      next(error);
    }
  },
);

// ── Pilot responder routes ───────────────────────────────────────────────────

export const pilotSosResponderRouter = Router();

pilotSosResponderRouter.use(authenticate, authorize(UserType.PILOT));

pilotSosResponderRouter.post('/opt-in', async (req, res, next) => {
  try {
    if (!req.user?.pilotId) throw AppError.forbidden();
    // Persist opt-in then return the full status payload so clients avoid a second round-trip.
    await sosResponderService.optIn(req.user.pilotId);
    sendSuccess(res, await sosResponderService.getStatus(req.user.pilotId));
  } catch (error) {
    next(error);
  }
});

pilotSosResponderRouter.post('/opt-out', async (req, res, next) => {
  try {
    if (!req.user?.pilotId) throw AppError.forbidden();
    await sosResponderService.optOut(req.user.pilotId);
    sendSuccess(res, await sosResponderService.getStatus(req.user.pilotId));
  } catch (error) {
    next(error);
  }
});

pilotSosResponderRouter.get('/status', async (req, res, next) => {
  try {
    if (!req.user?.pilotId) throw AppError.forbidden();
    sendSuccess(res, await sosResponderService.getStatus(req.user.pilotId));
  } catch (error) {
    next(error);
  }
});

pilotSosResponderRouter.get('/offers', async (req, res, next) => {
  try {
    if (!req.user?.pilotId) throw AppError.forbidden();
    sendSuccess(res, await sosResponderService.listOffers(req.user.pilotId));
  } catch (error) {
    next(error);
  }
});

pilotSosResponderRouter.post('/offers/:offerId/accept', async (req, res, next) => {
  try {
    if (!req.user?.pilotId) throw AppError.forbidden();
    sendSuccess(
      res,
      await sosDispatchService.acceptOffer(req.params.offerId!, req.user.pilotId),
    );
  } catch (error) {
    next(error);
  }
});

pilotSosResponderRouter.post(
  '/offers/:offerId/reject',
  validateRequest({
    body: z.object({ reason: z.string().max(500).optional() }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.pilotId) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosDispatchService.rejectOffer(
          req.params.offerId!,
          req.user.pilotId,
          req.body.reason,
        ),
      );
    } catch (error) {
      next(error);
    }
  },
);

pilotSosResponderRouter.post('/:incidentId/en-route', async (req, res, next) => {
  try {
    if (!req.user?.pilotId) throw AppError.forbidden();
    sendSuccess(
      res,
      await sosDispatchService.markEnRoute(req.params.incidentId!, req.user.pilotId),
    );
  } catch (error) {
    next(error);
  }
});

pilotSosResponderRouter.post('/:incidentId/arrived', async (req, res, next) => {
  try {
    if (!req.user?.pilotId) throw AppError.forbidden();
    sendSuccess(
      res,
      await sosDispatchService.markArrived(req.params.incidentId!, req.user.pilotId),
    );
  } catch (error) {
    next(error);
  }
});

pilotSosResponderRouter.post(
  '/:incidentId/complete',
  validateRequest({
    body: z.object({ notes: z.string().max(1000).optional() }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.pilotId) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosDispatchService.markComplete(
          req.params.incidentId!,
          req.user.pilotId,
          req.body.notes,
        ),
      );
    } catch (error) {
      next(error);
    }
  },
);

// ── Admin SOS routes ─────────────────────────────────────────────────────────

export const adminSosRouter = Router();

adminSosRouter.use(authenticate, authorize(UserType.ADMIN));

adminSosRouter.get('/dashboard', async (_req, res, next) => {
  try {
    sendSuccess(res, await sosAdminService.getDashboardKpis());
  } catch (error) {
    next(error);
  }
});

adminSosRouter.get('/incidents', async (req, res, next) => {
  try {
    sendSuccess(
      res,
      await sosAdminService.listIncidents({
        status: req.query.status as never,
        triggeredByRole: req.query.triggeredByRole as string | undefined,
        unassigned: req.query.unassigned === 'true',
        limit: req.query.limit ? Number(req.query.limit) : undefined,
        offset: req.query.offset ? Number(req.query.offset) : undefined,
      }),
    );
  } catch (error) {
    next(error);
  }
});

adminSosRouter.get('/incidents/:incidentId', async (req, res, next) => {
  try {
    sendSuccess(res, await sosAdminService.getIncident(req.params.incidentId!));
  } catch (error) {
    next(error);
  }
});

adminSosRouter.post(
  '/incidents/:incidentId/acknowledge',
  validateRequest({ body: z.object({ notes: z.string().max(1000).optional() }) }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosAdminService.acknowledge(req.params.incidentId!, req.user.id, req.body.notes),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSosRouter.post(
  '/incidents/:incidentId/notes',
  validateRequest({ body: z.object({ notes: z.string().min(1).max(2000) }) }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosAdminService.addNote(req.params.incidentId!, req.user.id, req.body.notes),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSosRouter.post(
  '/incidents/:incidentId/escalate',
  validateRequest({
    body: z.object({
      notes: z.string().max(2000).optional(),
      externalReference: z.string().max(128).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosAdminService.escalate(req.params.incidentId!, req.user.id, req.body),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSosRouter.post(
  '/incidents/:incidentId/resolve',
  validateRequest({
    body: z.object({
      reason: z.string().max(2000).optional(),
      close: z.boolean().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosAdminService.resolve(req.params.incidentId!, req.user.id, req.body),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSosRouter.post(
  '/incidents/:incidentId/assign-responder',
  validateRequest({
    body: z.object({
      pilotId: z.string().uuid(),
      notes: z.string().max(1000).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosAdminService.assignResponder(
          req.params.incidentId!,
          req.user.id,
          req.body.pilotId,
          req.body.notes,
        ),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSosRouter.post(
  '/incidents/:incidentId/reassign-responder',
  validateRequest({
    body: z.object({
      pilotId: z.string().uuid(),
      notes: z.string().max(1000).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosAdminService.reassignResponder(
          req.params.incidentId!,
          req.user.id,
          req.body.pilotId,
          req.body.notes,
        ),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSosRouter.post(
  '/incidents/:incidentId/verify-assistance',
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosAdminService.verifyAssistanceAndEstimateCompensation(
          req.params.incidentId!,
          req.user.id,
        ),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSosRouter.post('/incidents/:incidentId/expand-search', async (req, res, next) => {
  try {
    if (!req.user) throw AppError.forbidden();
    sendSuccess(
      res,
      await sosAdminService.expandSearch(req.params.incidentId!, req.user.id),
    );
  } catch (error) {
    next(error);
  }
});

adminSosRouter.get('/responders', async (_req, res, next) => {
  try {
    sendSuccess(res, await sosAdminService.listResponders());
  } catch (error) {
    next(error);
  }
});

adminSosRouter.get('/compensation', async (req, res, next) => {
  try {
    sendSuccess(
      res,
      await sosCompensationService.list({
        approvalStatus: req.query.approvalStatus as never,
      }),
    );
  } catch (error) {
    next(error);
  }
});

adminSosRouter.post('/compensation/:compensationId/approve', async (req, res, next) => {
  try {
    if (!req.user) throw AppError.forbidden();
    sendSuccess(
      res,
      await sosCompensationService.approve(req.params.compensationId!, req.user.id),
    );
  } catch (error) {
    next(error);
  }
});

adminSosRouter.post(
  '/compensation/:compensationId/reject',
  validateRequest({
    body: z.object({ reason: z.string().max(1000).optional() }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosCompensationService.reject(
          req.params.compensationId!,
          req.user.id,
          req.body.reason,
        ),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSosRouter.get('/reports', async (req, res, next) => {
  try {
    const status = req.query.status
      ? (String(req.query.status).toUpperCase() as SafetyReportStatus)
      : undefined;
    if (status && !Object.values(SafetyReportStatus).includes(status)) {
      throw AppError.badRequest('Invalid report status filter');
    }
    sendSuccess(
      res,
      await safetyReportsService.listForAdmin({
        status,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
        offset: req.query.offset ? Number(req.query.offset) : undefined,
      }),
    );
  } catch (error) {
    next(error);
  }
});

adminSosRouter.post(
  '/reports/:reportId/status',
  validateRequest({
    body: z.object({
      status: z.enum([
        'SUBMITTED',
        'UNDER_REVIEW',
        'NEEDS_INFO',
        'RESOLVED',
        'CLOSED',
        'REJECTED',
      ]),
      adminNotes: z.string().max(2000).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await safetyReportsService.updateStatus(req.params.reportId!, req.user.id, {
          status: req.body.status as SafetyReportStatus,
          adminNotes: req.body.adminNotes,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

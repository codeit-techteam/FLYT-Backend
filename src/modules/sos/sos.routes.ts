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
import { sosResponderAdminService } from './sos-responder-admin.service';
import { safetyReportsService } from './safety-reports.service';
import {
  SafetyReportCategory,
  SafetyReportNoteType,
  SafetyReportReporterRole,
  SafetyReportSeverity,
  SafetyReportStatus,
} from '@prisma/client';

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

pilotSosResponderRouter.post(
  '/opt-out',
  validateRequest({
    body: z.object({ reason: z.string().max(500).optional() }).optional(),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.pilotId) throw AppError.forbidden();
      await sosResponderService.optOut(req.user.pilotId, req.body?.reason);
      sendSuccess(res, await sosResponderService.getStatus(req.user.pilotId));
    } catch (error) {
      next(error);
    }
  },
);

pilotSosResponderRouter.post(
  '/pause',
  validateRequest({
    body: z.object({ reason: z.string().max(500).optional() }).optional(),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.pilotId) throw AppError.forbidden();
      await sosResponderService.pause(req.user.pilotId, req.body?.reason);
      sendSuccess(res, await sosResponderService.getStatus(req.user.pilotId));
    } catch (error) {
      next(error);
    }
  },
);

pilotSosResponderRouter.post('/resume', async (req, res, next) => {
  try {
    if (!req.user?.pilotId) throw AppError.forbidden();
    await sosResponderService.resume(req.user.pilotId);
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

const adminIncidentListQuery = z.object({
  status: z.string().optional(),
  statuses: z.string().optional(),
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
  triggeredByRole: z.enum(['CUSTOMER', 'PILOT', 'ADMIN', 'SYSTEM']).optional(),
  unassigned: z.enum(['true', 'false']).optional(),
  needsIntervention: z.enum(['true', 'false']).optional(),
  activeOnly: z.enum(['true', 'false']).optional(),
  q: z.string().max(120).optional(),
  rideId: z.string().uuid().optional(),
  incidentId: z.string().max(64).optional(),
  city: z.string().max(100).optional(),
  cityId: z.string().max(64).optional(),
  assignedResponderPilotId: z.string().uuid().optional(),
  dateFrom: z.string().min(4).max(40).optional(),
  dateTo: z.string().min(4).max(40).optional(),
  sort: z.enum(['createdAt_desc', 'createdAt_asc', 'severity_desc', 'age_desc']).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

adminSosRouter.get('/dashboard', async (_req, res, next) => {
  try {
    sendSuccess(res, await sosAdminService.getDashboardKpis());
  } catch (error) {
    next(error);
  }
});

adminSosRouter.get(
  '/analytics',
  validateRequest({
    query: z.object({
      dateFrom: z.string().min(4).max(40).optional(),
      dateTo: z.string().min(4).max(40).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await sosAdminService.getAnalytics({
          dateFrom: req.query.dateFrom as string | undefined,
          dateTo: req.query.dateTo as string | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSosRouter.get(
  '/incidents',
  validateRequest({ query: adminIncidentListQuery }),
  async (req, res, next) => {
    try {
      const q = req.query as z.infer<typeof adminIncidentListQuery>;
      const statuses = q.statuses
        ? (q.statuses.split(',').map((s) => s.trim()).filter(Boolean) as never[])
        : undefined;
      sendSuccess(
        res,
        await sosAdminService.listIncidents({
          status: q.status as never,
          statuses,
          severity: q.severity,
          triggeredByRole: q.triggeredByRole,
          unassigned: q.unassigned === 'true',
          needsIntervention: q.needsIntervention === 'true',
          activeOnly: q.activeOnly === 'true',
          q: q.q,
          rideId: q.rideId,
          incidentId: q.incidentId,
          city: q.city,
          cityId: q.cityId,
          assignedResponderPilotId: q.assignedResponderPilotId,
          dateFrom: q.dateFrom,
          dateTo: q.dateTo,
          sort: q.sort,
          limit: q.limit,
          offset: q.offset,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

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
  '/incidents/:incidentId/cancel-responder',
  validateRequest({
    body: z.object({
      reason: z.string().max(1000).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosAdminService.cancelResponderAssignment(
          req.params.incidentId!,
          req.user.id,
          req.body,
        ),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSosRouter.get(
  '/incidents/:incidentId/eligible-responders',
  validateRequest({
    query: z.object({
      radiusMeters: z.coerce.number().int().min(500).max(50000).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await sosResponderAdminService.listEligibleForIncident(req.params.incidentId!, {
          radiusMeters: req.query.radiusMeters
            ? Number(req.query.radiusMeters)
            : undefined,
        }),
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

adminSosRouter.post(
  '/incidents/:incidentId/reopen',
  validateRequest({
    body: z.object({ reason: z.string().max(2000).optional() }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosAdminService.reopen(req.params.incidentId!, req.user.id, req.body),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSosRouter.post(
  '/incidents/:incidentId/false-alarm',
  validateRequest({
    body: z.object({ reason: z.string().max(2000).optional() }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosAdminService.markFalseAlarm(req.params.incidentId!, req.user.id, req.body),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSosRouter.get('/responders/metrics', async (_req, res, next) => {
  try {
    sendSuccess(res, await sosResponderAdminService.getMetrics());
  } catch (error) {
    next(error);
  }
});

adminSosRouter.get(
  '/responders',
  validateRequest({
    query: z.object({
      status: z
        .enum([
          'ALL',
          'AVAILABLE',
          'RESPONDING',
          'BUSY',
          'OFFLINE',
          'LOCATION_STALE',
          'INELIGIBLE',
          'OPTED_OUT',
          'PAUSED',
        ])
        .optional(),
      city: z.string().max(100).optional(),
      accountStatus: z.string().max(40).optional(),
      q: z.string().max(120).optional(),
      sort: z
        .enum([
          'recently_active',
          'gps_freshness',
          'availability',
          'response_count',
          'response_rate',
        ])
        .optional(),
      includeOptedOut: z.enum(['true', 'false']).optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
      offset: z.coerce.number().int().min(0).optional(),
      relativeToLat: z.coerce.number().min(-90).max(90).optional(),
      relativeToLng: z.coerce.number().min(-180).max(180).optional(),
      paged: z.enum(['true', 'false']).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const q = req.query as {
        status?: string;
        city?: string;
        accountStatus?: string;
        q?: string;
        sort?: string;
        includeOptedOut?: string;
        limit?: number;
        offset?: number;
        relativeToLat?: number;
        relativeToLng?: number;
        paged?: string;
      };
      const usePaged =
        q.paged === 'true' ||
        q.status != null ||
        q.city != null ||
        q.q != null ||
        q.sort != null ||
        q.limit != null ||
        q.offset != null;

      if (!usePaged) {
        sendSuccess(res, await sosAdminService.listResponders());
        return;
      }

      sendSuccess(
        res,
        await sosResponderAdminService.listResponders({
          status: (q.status as never) ?? 'ALL',
          city: q.city,
          accountStatus: q.accountStatus,
          q: q.q,
          sort: q.sort as never,
          includeOptedOut: q.includeOptedOut === 'true',
          limit: q.limit,
          offset: q.offset,
          relativeToLat: q.relativeToLat,
          relativeToLng: q.relativeToLng,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSosRouter.get('/responders/:pilotId', async (req, res, next) => {
  try {
    sendSuccess(res, await sosResponderAdminService.getResponder(req.params.pilotId!));
  } catch (error) {
    next(error);
  }
});

adminSosRouter.get('/responders/:pilotId/history', async (req, res, next) => {
  try {
    sendSuccess(res, await sosResponderAdminService.getResponderHistory(req.params.pilotId!));
  } catch (error) {
    next(error);
  }
});

adminSosRouter.patch(
  '/responders/:pilotId/participation',
  validateRequest({
    body: z.object({
      action: z.enum(['enable', 'disable']),
      reason: z.string().max(1000).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await sosResponderAdminService.setParticipation(
          req.params.pilotId!,
          req.user.id,
          req.body,
        ),
      );
    } catch (error) {
      next(error);
    }
  },
);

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

const REPORT_STATUS_ENUM = z.enum([
  'SUBMITTED',
  'ACKNOWLEDGED',
  'UNDER_REVIEW',
  'UNDER_INVESTIGATION',
  'NEEDS_INFO',
  'ESCALATED',
  'RESOLVED',
  'CLOSED',
  'REJECTED',
]);

const REPORT_SEVERITY_ENUM = z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']);

function parseReportDate(value: unknown): Date | undefined {
  if (!value) return undefined;
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? undefined : d;
}

adminSosRouter.get('/reports/metrics', async (req, res, next) => {
  try {
    sendSuccess(
      res,
      await safetyReportsService.getMetrics({
        from: parseReportDate(req.query.from),
        to: parseReportDate(req.query.to),
      }),
    );
  } catch (error) {
    next(error);
  }
});

adminSosRouter.get('/reports/analytics', async (req, res, next) => {
  try {
    sendSuccess(
      res,
      await safetyReportsService.getAnalytics({
        from: parseReportDate(req.query.from),
        to: parseReportDate(req.query.to),
      }),
    );
  } catch (error) {
    next(error);
  }
});

adminSosRouter.get('/reports/assignees', async (_req, res, next) => {
  try {
    sendSuccess(res, await safetyReportsService.listAssignees());
  } catch (error) {
    next(error);
  }
});

adminSosRouter.get('/reports/export', async (req, res, next) => {
  try {
    if (!req.user) throw AppError.forbidden();
    const status = req.query.status
      ? (String(req.query.status).toUpperCase() as SafetyReportStatus)
      : undefined;
    const severity = req.query.severity
      ? (String(req.query.severity).toUpperCase() as SafetyReportSeverity)
      : undefined;
    const result = await safetyReportsService.exportCsv(req.user.id, {
      status,
      severity,
      category: req.query.category
        ? (String(req.query.category).toUpperCase() as SafetyReportCategory)
        : undefined,
      reporterRole: req.query.reporterRole
        ? (String(req.query.reporterRole).toUpperCase() as SafetyReportReporterRole)
        : undefined,
      assignedToAdminId: req.query.assignedToAdminId
        ? String(req.query.assignedToAdminId)
        : undefined,
      q: req.query.q ? String(req.query.q) : undefined,
      from: parseReportDate(req.query.from),
      to: parseReportDate(req.query.to),
      sort: (req.query.sort as 'newest' | 'oldest' | 'severity' | 'updated' | 'pending_longest') || 'newest',
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="safety-incident-reports-${new Date().toISOString().slice(0, 10)}.csv"`,
    );
    res.status(200).send(result.csv);
  } catch (error) {
    next(error);
  }
});

adminSosRouter.get('/reports', async (req, res, next) => {
  try {
    const status = req.query.status
      ? (String(req.query.status).toUpperCase() as SafetyReportStatus)
      : undefined;
    if (status && !Object.values(SafetyReportStatus).includes(status)) {
      throw AppError.badRequest('Invalid report status filter');
    }
    const severity = req.query.severity
      ? (String(req.query.severity).toUpperCase() as SafetyReportSeverity)
      : undefined;
    if (severity && !Object.values(SafetyReportSeverity).includes(severity)) {
      throw AppError.badRequest('Invalid severity filter');
    }
    const category = req.query.category
      ? (String(req.query.category).toUpperCase() as SafetyReportCategory)
      : undefined;
    if (category && !Object.values(SafetyReportCategory).includes(category)) {
      throw AppError.badRequest('Invalid category filter');
    }
    const reporterRole = req.query.reporterRole
      ? (String(req.query.reporterRole).toUpperCase() as SafetyReportReporterRole)
      : undefined;
    if (reporterRole && !Object.values(SafetyReportReporterRole).includes(reporterRole)) {
      throw AppError.badRequest('Invalid reporter role filter');
    }

    let rideRelated: boolean | undefined;
    if (req.query.rideRelated === 'true') rideRelated = true;
    if (req.query.rideRelated === 'false') rideRelated = false;

    sendSuccess(
      res,
      await safetyReportsService.listForAdmin({
        status,
        severity,
        category,
        reporterRole,
        assignedToAdminId:
          req.query.assignedToAdminId === 'unassigned'
            ? null
            : req.query.assignedToAdminId
              ? String(req.query.assignedToAdminId)
              : undefined,
        cityId: req.query.cityId ? String(req.query.cityId) : undefined,
        q: req.query.q ? String(req.query.q) : undefined,
        rideRelated,
        from: parseReportDate(req.query.from),
        to: parseReportDate(req.query.to),
        sort:
          (req.query.sort as 'newest' | 'oldest' | 'severity' | 'updated' | 'pending_longest') ||
          'newest',
        limit: req.query.limit ? Number(req.query.limit) : undefined,
        offset: req.query.offset ? Number(req.query.offset) : undefined,
      }),
    );
  } catch (error) {
    next(error);
  }
});

adminSosRouter.get('/reports/:reportId', async (req, res, next) => {
  try {
    if (!req.user) throw AppError.forbidden();
    sendSuccess(res, await safetyReportsService.getForAdmin(req.params.reportId!, req.user.id));
  } catch (error) {
    next(error);
  }
});

adminSosRouter.get('/reports/:reportId/timeline', async (req, res, next) => {
  try {
    if (!req.user) throw AppError.forbidden();
    const detail = await safetyReportsService.getForAdmin(req.params.reportId!, req.user.id);
    sendSuccess(res, detail.timeline);
  } catch (error) {
    next(error);
  }
});

adminSosRouter.post(
  '/reports/:reportId/status',
  validateRequest({
    body: z.object({
      status: REPORT_STATUS_ENUM,
      adminNotes: z.string().max(2000).optional(),
      reason: z.string().max(2000).optional(),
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
          reason: req.body.reason,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSosRouter.patch(
  '/reports/:reportId/severity',
  validateRequest({
    body: z.object({
      severity: REPORT_SEVERITY_ENUM,
      reason: z.string().min(3).max(2000),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await safetyReportsService.updateSeverity(req.params.reportId!, req.user.id, {
          severity: req.body.severity as SafetyReportSeverity,
          reason: req.body.reason,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSosRouter.patch(
  '/reports/:reportId/assignment',
  validateRequest({
    body: z.object({
      assignedToAdminId: z.string().uuid().nullable(),
      reason: z.string().max(2000).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await safetyReportsService.assign(req.params.reportId!, req.user.id, {
          assignedToAdminId: req.body.assignedToAdminId,
          reason: req.body.reason,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSosRouter.post(
  '/reports/:reportId/notes',
  validateRequest({
    body: z.object({
      body: z.string().min(1).max(4000),
      noteType: z.enum(['INTERNAL', 'INVESTIGATION', 'RESOLUTION']).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await safetyReportsService.addNote(req.params.reportId!, req.user.id, {
          body: req.body.body,
          noteType: req.body.noteType as SafetyReportNoteType | undefined,
        }),
        201,
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSosRouter.post(
  '/reports/:reportId/escalate',
  validateRequest({
    body: z.object({ reason: z.string().min(3).max(2000) }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await safetyReportsService.escalate(req.params.reportId!, req.user.id, {
          reason: req.body.reason,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSosRouter.post(
  '/reports/:reportId/resolve',
  validateRequest({
    body: z.object({
      resolutionCategory: z.string().min(1).max(64),
      resolutionSummary: z.string().min(10).max(4000),
      actionTaken: z.string().max(4000).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await safetyReportsService.resolve(req.params.reportId!, req.user.id, {
          resolutionCategory: req.body.resolutionCategory,
          resolutionSummary: req.body.resolutionSummary,
          actionTaken: req.body.actionTaken,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSosRouter.post(
  '/reports/:reportId/close',
  validateRequest({
    body: z.object({ reason: z.string().max(2000).optional() }).optional(),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await safetyReportsService.close(req.params.reportId!, req.user.id, {
          reason: req.body?.reason,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

adminSosRouter.post(
  '/reports/:reportId/reopen',
  validateRequest({
    body: z.object({ reason: z.string().min(3).max(2000) }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user) throw AppError.forbidden();
      sendSuccess(
        res,
        await safetyReportsService.reopen(req.params.reportId!, req.user.id, {
          reason: req.body.reason,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

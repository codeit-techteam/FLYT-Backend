import { Router } from 'express';
import { UserType } from '@prisma/client';
import { z } from 'zod';
import { authenticate, authorize, requireRoles } from '../../common/middleware/authenticate';
import { validateRequest } from '../../common/middleware/validateRequest';
import { AppError } from '../../common/errors/AppError';
import { sendSuccess } from '../../common/utils/response';
import { pricingService } from './pricing.service';
import { surgePricingService } from './services/surge-pricing.service';
import { pricingConfigurationService } from './services/pricing-configuration.service';
import { fareQuoteService } from './services/fare-quote.service';
import { DEFAULT_SURGE_THRESHOLDS } from './surge.constants';
import { getSocketGateway } from '../../config/socket';
import { SURGE_ROOMS } from './surge.constants';

const thresholdSchema = z.object({
  minPressure: z.number().nonnegative(),
  maxPressure: z.number().positive().nullable(),
  multiplier: z.number().min(1).max(5),
});

const policyBodySchema = z.object({
  name: z.string().min(2).max(160),
  cityId: z.string().min(1).max(64),
  zoneId: z.string().uuid().nullable().optional(),
  categoryId: z.string().uuid().nullable().optional(),
  h3CellId: z.string().max(32).nullable().optional(),
  enabled: z.boolean().optional(),
  priority: z.number().int().min(0).max(10_000).optional(),
  demandWindowSeconds: z.number().int().positive().optional(),
  minimumDemand: z.number().int().nonnegative().optional(),
  minimumSupply: z.number().int().nonnegative().optional(),
  maximumMultiplier: z.number().min(1).max(5).optional(),
  entryPressure: z.number().nonnegative().optional(),
  exitPressure: z.number().nonnegative().optional(),
  smoothingAlpha: z.number().min(0.05).max(1).optional(),
  neighbourRingK: z.number().int().min(0).max(3).optional(),
  maxDataAgeSeconds: z.number().int().positive().optional(),
  unmetDemandMultiplier: z.number().min(1).max(5).optional(),
  thresholds: z.array(thresholdSchema).min(1).optional(),
  surgeableComponents: z.array(z.string()).optional(),
  daysOfWeek: z.array(z.number().int().min(0).max(6)).optional(),
  activeFromMinute: z.number().int().min(0).max(1440).nullable().optional(),
  activeToMinute: z.number().int().min(0).max(1440).nullable().optional(),
  effectiveFrom: z.coerce.date().optional(),
  effectiveUntil: z.coerce.date().nullable().optional(),
  published: z.boolean().optional(),
});

// ─── Customer / authenticated pricing ────────────────────────────────────────

export const pricingRouter = Router();
pricingRouter.use(authenticate);

pricingRouter.get(
  '/estimate',
  authorize(UserType.CUSTOMER),
  validateRequest({
    query: z.object({
      pickupLat: z.coerce.number().min(-90).max(90),
      pickupLng: z.coerce.number().min(-180).max(180),
      dropLat: z.coerce.number().min(-90).max(90),
      dropLng: z.coerce.number().min(-180).max(180),
      serviceCategoryId: z.string().uuid(),
      mode: z.enum(['STANDARD', 'SHE', 'SILVER']).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      const q = req.query as unknown as {
        pickupLat: number;
        pickupLng: number;
        dropLat: number;
        dropLng: number;
        serviceCategoryId: string;
        mode?: 'STANDARD' | 'SHE' | 'SILVER';
      };
      const result = await pricingService.quote({
        customerId: req.user.customerId,
        serviceCategoryId: q.serviceCategoryId,
        pickup: { lat: q.pickupLat, lng: q.pickupLng },
        drop: { lat: q.dropLat, lng: q.dropLng },
        mode: q.mode,
      });
      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  },
);

pricingRouter.post(
  '/quotes',
  authorize(UserType.CUSTOMER),
  validateRequest({
    body: z.object({
      serviceCategoryId: z.string().uuid(),
      pickup: z.object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        address: z.string().optional(),
      }),
      drop: z.object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        address: z.string().optional(),
      }),
      mode: z.enum(['STANDARD', 'SHE', 'SILVER']).optional(),
      idempotencyKey: z.string().min(8).max(128).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      const result = await pricingService.quote({
        customerId: req.user.customerId,
        ...req.body,
      });
      sendSuccess(res, result, 201);
    } catch (error) {
      next(error);
    }
  },
);

pricingRouter.get(
  '/quotes/:quoteId',
  authorize(UserType.CUSTOMER),
  validateRequest({ params: z.object({ quoteId: z.string().uuid() }) }),
  async (req, res, next) => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      const quote = await fareQuoteService.getQuote(String(req.params.quoteId), req.user.customerId);
      sendSuccess(res, fareQuoteService.mapPublic(quote));
    } catch (error) {
      next(error);
    }
  },
);

pricingRouter.post(
  '/quotes/:quoteId/accept',
  authorize(UserType.CUSTOMER),
  validateRequest({
    params: z.object({ quoteId: z.string().uuid() }),
    body: z.object({
      paymentMethod: z.enum(['RAZORPAY', 'CASH']).default('CASH'),
      idempotencyKey: z.string().min(8).max(128).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      // Delegate to bookings so ride + quote lock stay atomic.
      const { bookingsService } = await import('../bookings/bookings.service');
      const ride = await bookingsService.createRide(req.user.customerId, {
        quoteId: String(req.params.quoteId),
        paymentMethod: req.body.paymentMethod,
        idempotencyKey: req.body.idempotencyKey,
      });
      sendSuccess(res, ride, 201);
    } catch (error) {
      next(error);
    }
  },
);

pricingRouter.post(
  '/quotes/:quoteId/cancel',
  authorize(UserType.CUSTOMER),
  validateRequest({ params: z.object({ quoteId: z.string().uuid() }) }),
  async (req, res, next) => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      const quote = await fareQuoteService.cancelQuote(String(req.params.quoteId), req.user.customerId);
      sendSuccess(res, fareQuoteService.mapPublic(quote));
    } catch (error) {
      next(error);
    }
  },
);

pricingRouter.get(
  '/surge/current',
  authorize(UserType.CUSTOMER, UserType.PILOT, UserType.ADMIN),
  validateRequest({
    query: z.object({
      categoryId: z.string().uuid(),
      lat: z.coerce.number().min(-90).max(90).optional(),
      lng: z.coerce.number().min(-180).max(180).optional(),
      h3CellId: z.string().max(32).optional(),
      cityId: z.string().max(64).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const q = req.query as unknown as {
        categoryId: string;
        lat?: number;
        lng?: number;
        h3CellId?: string;
        cityId?: string;
      };
      const current = await surgePricingService.getCurrent(q);
      // Do not expose raw customer GPS; return multiplier + eligibility only.
      sendSuccess(res, {
        appliedMultiplier: current?.appliedMultiplier ?? 1,
        eligibilityStatus: current?.eligibilityStatus ?? 'INELIGIBLE',
        demandPressure: current?.demandPressure ?? 0,
        activeDemand: current?.activeDemand ?? 0,
        availableSupply: current?.availableSupply ?? 0,
        calculatedAt: current?.calculatedAt ?? null,
        degraded: current?.degraded ?? false,
        h3CellId: current?.h3CellId ?? q.h3CellId ?? null,
        categoryId: q.categoryId,
      });
    } catch (error) {
      next(error);
    }
  },
);

// ─── Admin surge configuration ───────────────────────────────────────────────

export const pricingAdminRouter = Router();
pricingAdminRouter.use(authenticate, authorize(UserType.ADMIN));

pricingAdminRouter.get('/surge', async (req, res, next) => {
  try {
    const policies = await pricingConfigurationService.list({
      cityId: req.query.cityId as string | undefined,
      enabled:
        req.query.enabled === 'true' ? true : req.query.enabled === 'false' ? false : undefined,
    });
    sendSuccess(res, {
      policies,
      defaults: { thresholds: DEFAULT_SURGE_THRESHOLDS },
      activeSnapshots: await surgePricingService.listActiveSnapshots(
        req.query.cityId as string | undefined,
      ),
    });
  } catch (error) {
    next(error);
  }
});

pricingAdminRouter.post(
  '/surge',
  requireRoles('admin'),
  validateRequest({ body: policyBodySchema }),
  async (req, res, next) => {
    try {
      if (!req.user?.adminId) throw AppError.forbidden();
      const policy = await pricingConfigurationService.create(req.user.adminId, req.body);
      getSocketGateway()?.emitToRoom(
        SURGE_ROOMS.admin(),
        'admin:pricing:surge:configuration:changed',
        { policyId: policy.id, action: 'CREATED' },
      );
      sendSuccess(res, policy, 201);
    } catch (error) {
      next(error);
    }
  },
);

pricingAdminRouter.patch(
  '/surge/:policyId',
  requireRoles('admin'),
  validateRequest({
    params: z.object({ policyId: z.string().uuid() }),
    body: policyBodySchema.partial().refine((b) => Object.keys(b).length > 0, {
      message: 'No fields to update',
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.adminId) throw AppError.forbidden();
      const policy = await pricingConfigurationService.update(
        req.user.adminId,
        String(req.params.policyId),
        req.body,
      );
      getSocketGateway()?.emitToRoom(
        SURGE_ROOMS.admin(),
        'admin:pricing:surge:configuration:changed',
        { policyId: policy.id, action: 'UPDATED' },
      );
      sendSuccess(res, policy);
    } catch (error) {
      next(error);
    }
  },
);

pricingAdminRouter.post(
  '/surge/:policyId/enable',
  requireRoles('admin'),
  validateRequest({ params: z.object({ policyId: z.string().uuid() }) }),
  async (req, res, next) => {
    try {
      if (!req.user?.adminId) throw AppError.forbidden();
      const policy = await pricingConfigurationService.setEnabled(
        req.user.adminId,
        String(req.params.policyId),
        true,
      );
      getSocketGateway()?.emitToRoom(
        SURGE_ROOMS.admin(),
        'admin:pricing:surge:configuration:changed',
        { policyId: policy.id, action: 'ENABLED' },
      );
      sendSuccess(res, policy);
    } catch (error) {
      next(error);
    }
  },
);

pricingAdminRouter.post(
  '/surge/:policyId/disable',
  requireRoles('admin'),
  validateRequest({ params: z.object({ policyId: z.string().uuid() }) }),
  async (req, res, next) => {
    try {
      if (!req.user?.adminId) throw AppError.forbidden();
      const policy = await pricingConfigurationService.setEnabled(
        req.user.adminId,
        String(req.params.policyId),
        false,
      );
      getSocketGateway()?.emitToRoom(
        SURGE_ROOMS.admin(),
        'admin:pricing:surge:configuration:changed',
        { policyId: policy.id, action: 'DISABLED' },
      );
      sendSuccess(res, policy);
    } catch (error) {
      next(error);
    }
  },
);

pricingAdminRouter.post(
  '/surge/:policyId/publish',
  requireRoles('admin'),
  validateRequest({ params: z.object({ policyId: z.string().uuid() }) }),
  async (req, res, next) => {
    try {
      if (!req.user?.adminId) throw AppError.forbidden();
      const policy = await pricingConfigurationService.publish(
        req.user.adminId,
        String(req.params.policyId),
      );
      getSocketGateway()?.emitToRoom(
        SURGE_ROOMS.admin(),
        'admin:pricing:surge:configuration:changed',
        { policyId: policy.id, action: 'PUBLISHED' },
      );
      sendSuccess(res, policy);
    } catch (error) {
      next(error);
    }
  },
);

pricingAdminRouter.post(
  '/surge/:policyId/preview',
  requireRoles('admin'),
  validateRequest({
    params: z.object({ policyId: z.string().uuid() }),
    body: z.object({
      activeDemand: z.number().int().nonnegative(),
      availableSupply: z.number().int().nonnegative(),
      previousApplied: z.number().min(1).optional(),
      previousSmoothedPressure: z.number().nonnegative().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.adminId) throw AppError.forbidden();
      const preview = await surgePricingService.preview({
        policyId: String(req.params.policyId),
        ...req.body,
      });
      await pricingConfigurationService.recordPreview(
        req.user.adminId,
        String(req.params.policyId),
        preview,
      );
      sendSuccess(res, preview);
    } catch (error) {
      next(error);
    }
  },
);

pricingAdminRouter.post(
  '/surge/emergency-disable',
  requireRoles('admin'),
  validateRequest({
    body: z.object({
      reason: z.string().min(3).max(500),
      cityId: z.string().min(1).max(64).optional(),
      zoneId: z.string().uuid().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.adminId) throw AppError.forbidden();
      const scope = await pricingConfigurationService.emergencyDisable(
        req.user.adminId,
        req.body.reason,
        { cityId: req.body.cityId, zoneId: req.body.zoneId },
      );
      getSocketGateway()?.emitToRoom(SURGE_ROOMS.admin(), 'pricing:surge:disabled', {
        reason: req.body.reason,
        ...scope,
      });
      sendSuccess(res, { emergencyDisabled: true, ...scope });
    } catch (error) {
      next(error);
    }
  },
);

pricingAdminRouter.post(
  '/surge/emergency-enable',
  requireRoles('admin'),
  validateRequest({
    body: z
      .object({
        cityId: z.string().min(1).max(64).optional(),
        zoneId: z.string().uuid().optional(),
      })
      .optional(),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.adminId) throw AppError.forbidden();
      const body = (req.body ?? {}) as { cityId?: string; zoneId?: string };
      const scope = await pricingConfigurationService.emergencyEnable(req.user.adminId, {
        cityId: body.cityId,
        zoneId: body.zoneId,
      });
      getSocketGateway()?.emitToRoom(
        SURGE_ROOMS.admin(),
        'admin:pricing:surge:configuration:changed',
        { action: 'EMERGENCY_ENABLED', ...scope },
      );
      sendSuccess(res, { emergencyDisabled: false, ...scope });
    } catch (error) {
      next(error);
    }
  },
);

pricingAdminRouter.get(
  '/surge/cells',
  validateRequest({
    query: z.object({
      cityId: z.string().min(1).max(64).optional(),
      limit: z.coerce.number().int().positive().max(500).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const q = req.query as unknown as { cityId?: string; limit?: number };
      sendSuccess(res, await surgePricingService.listCells(q.cityId, q.limit ?? 200));
    } catch (error) {
      next(error);
    }
  },
);

pricingAdminRouter.get(
  '/surge/cells/:cellId',
  validateRequest({
    params: z.object({ cellId: z.string().min(1).max(32) }),
    query: z.object({ cityId: z.string().min(1).max(64).optional() }),
  }),
  async (req, res, next) => {
    try {
      const detail = await surgePricingService.getCellDetail(
        String(req.params.cellId),
        req.query.cityId as string | undefined,
      );
      if (!detail) throw AppError.notFound('Surge cell not found');
      sendSuccess(res, detail);
    } catch (error) {
      next(error);
    }
  },
);

pricingAdminRouter.get('/surge/history', async (req, res, next) => {
  try {
    sendSuccess(
      res,
      await pricingConfigurationService.listAudits(
        req.query.policyId as string | undefined,
        req.query.limit ? Number(req.query.limit) : 50,
      ),
    );
  } catch (error) {
    next(error);
  }
});

pricingAdminRouter.get('/surge/analytics', async (req, res, next) => {
  try {
    sendSuccess(res, await surgePricingService.analytics(req.query.cityId as string | undefined));
  } catch (error) {
    next(error);
  }
});

import { Router } from 'express';
import { UserType } from '@prisma/client';
import { z } from 'zod';
import { authenticate, authorize, requirePermission } from '../../common/middleware/authenticate';
import { validateRequest } from '../../common/middleware/validateRequest';
import { adminController } from './admin.controller';
import { adminTeamRouter } from '../admin-team/admin-team.routes';
import { auditRouter } from '../audit/audit.routes';
import { platformSettingsRouter } from '../platform-settings/platform-settings.routes';
import { integrationsRouter } from '../integrations/integrations.routes';

export const adminRouter = Router();

adminRouter.use(authenticate, authorize(UserType.ADMIN));

adminRouter.get('/cities', adminController.cities);
adminRouter.get('/dashboard', requirePermission('dashboard:read'), adminController.dashboard);
adminRouter.get('/analytics/bundle', requirePermission('dashboard:read'), adminController.analyticsBundle);
adminRouter.get('/analytics/zones', requirePermission('dashboard:read'), adminController.zoneAnalytics);
adminRouter.get('/analytics/city-snapshot', requirePermission('dashboard:read'), adminController.citySnapshot);
adminRouter.get('/live-operations', requirePermission('rides:read'), adminController.liveOperations);
adminRouter.get('/fleet/pilots', requirePermission('pilots:read'), adminController.fleetPilots);
adminRouter.get('/search', requirePermission('dashboard:read'), adminController.search);
// Audit logs are served by auditRouter mounted at /admin/audit-logs

adminRouter.get(
  '/schedule-settings',
  requirePermission('settings:read'),
  adminController.getScheduleSettings,
);
adminRouter.patch(
  '/schedule-settings',
  requirePermission('settings:schedule:write'),
  validateRequest({
    body: z
      .object({
        enabled: z.boolean().optional(),
        minLeadMinutes: z.number().int().min(5).max(180).optional(),
        maxHoursAhead: z.number().int().min(1).max(168).optional(),
        dispatchLeadMinutes: z.number().int().min(5).max(60).optional(),
        offerTimeoutSeconds: z.number().int().positive().max(600).optional(),
        arrivalBufferMinutes: z.number().int().min(0).max(30).optional(),
        freeCancelMinutes: z.number().int().min(0).max(240).optional(),
        pilotPrepMinutes: z.number().int().min(0).max(60).optional(),
        quoteTtlSeconds: z.number().int().min(60).max(1800).optional(),
        reminderMinutes: z.array(z.number().int().positive().max(1440)).max(10).optional(),
        maxReschedules: z.number().int().min(0).max(20).optional(),
        rescheduleCutoffMinutes: z.number().int().min(0).max(240).optional(),
        lateCancelFee: z.number().min(0).max(5000).optional(),
        allowedCategoryIds: z.array(z.string().uuid()).optional(),
        allowedZoneIds: z.array(z.string().uuid()).optional(),
      })
      .strict()
      .superRefine((val, ctx) => {
        if (
          val.minLeadMinutes != null &&
          val.maxHoursAhead != null &&
          val.maxHoursAhead * 60 <= val.minLeadMinutes
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'maxHoursAhead must exceed minLeadMinutes',
            path: ['maxHoursAhead'],
          });
        }
      }),
  }),
  adminController.updateScheduleSettings,
);

adminRouter.get('/rides', requirePermission('rides:read'), adminController.rides);
adminRouter.get('/scheduled-rides', requirePermission('rides:read'), adminController.scheduledRides);
adminRouter.get(
  '/rides/:rideId/dispatch-diagnostics',
  requirePermission('rides:read'),
  adminController.rideDispatchDiagnostics,
);
adminRouter.get('/rides/:rideId', requirePermission('rides:read'), adminController.rideDetail);

adminRouter.get('/pilots', requirePermission('pilots:read'), adminController.pilots);
adminRouter.get(
  '/pilots/:pilotId',
  requirePermission('pilots:read'),
  validateRequest({ params: z.object({ pilotId: z.string().uuid() }) }),
  adminController.pilotDetail,
);
adminRouter.post(
  '/pilots/:pilotId/approve',
  requirePermission('pilots:write'),
  validateRequest({
    params: z.object({ pilotId: z.string().uuid() }),
    body: z.object({ notes: z.string().max(2000).optional() }).optional(),
  }),
  adminController.approvePilot,
);
adminRouter.post(
  '/pilots/:pilotId/reject',
  requirePermission('pilots:write'),
  validateRequest({
    params: z.object({ pilotId: z.string().uuid() }),
    body: z.object({ reason: z.string().min(3).max(2000) }),
  }),
  adminController.rejectPilot,
);
adminRouter.patch(
  '/pilots/:pilotId/status',
  requirePermission('pilots:write'),
  validateRequest({
    params: z.object({ pilotId: z.string().uuid() }),
    body: z.object({
      status: z.enum(['ACTIVE', 'SUSPENDED', 'INACTIVE']),
      reason: z.string().max(2000).optional(),
    }),
  }),
  adminController.setPilotStatus,
);
adminRouter.patch(
  '/pilots/:pilotId/she-eligibility',
  validateRequest({
    params: z.object({ pilotId: z.string().uuid() }),
    body: z.object({ sheEligible: z.boolean() }),
  }),
  adminController.setPilotSheEligibility,
);
adminRouter.get(
  '/pilots/:pilotId/documents',
  requirePermission('pilots:read'),
  validateRequest({ params: z.object({ pilotId: z.string().uuid() }) }),
  adminController.pilotDocuments,
);
adminRouter.get(
  '/pilots/:pilotId/documents/:documentId',
  requirePermission('pilots:read'),
  validateRequest({
    params: z.object({
      pilotId: z.string().uuid(),
      documentId: z.string().uuid(),
    }),
  }),
  adminController.pilotDocumentView,
);
adminRouter.post(
  '/pilots/:pilotId/documents/:documentId/review',
  requirePermission('pilots:write'),
  validateRequest({
    params: z.object({
      pilotId: z.string().uuid(),
      documentId: z.string().uuid(),
    }),
    body: z.object({
      decision: z.enum(['APPROVED', 'REJECTED']),
      reason: z.string().max(2000).optional(),
    }),
  }),
  adminController.reviewPilotDocument,
);
adminRouter.post(
  '/pilots/:pilotId/documents/:documentId/verify',
  requirePermission('pilots:write'),
  validateRequest({
    params: z.object({ pilotId: z.string().uuid(), documentId: z.string().uuid() }),
    body: z.object({ reason: z.string().max(2000).optional() }).optional(),
  }),
  adminController.verifyPilotDocument,
);
adminRouter.post(
  '/pilots/:pilotId/documents/:documentId/reject',
  requirePermission('pilots:write'),
  validateRequest({
    params: z.object({ pilotId: z.string().uuid(), documentId: z.string().uuid() }),
    body: z.object({ reason: z.string().min(3).max(2000) }),
  }),
  adminController.rejectPilotDocument,
);
adminRouter.get(
  '/customers/:customerId/media',
  requirePermission('customers:read'),
  validateRequest({ params: z.object({ customerId: z.string().uuid() }) }),
  adminController.customerMedia,
);

adminRouter.get('/customers', adminController.customers);
adminRouter.get(
  '/customers/:customerId',
  validateRequest({ params: z.object({ customerId: z.string().uuid() }) }),
  adminController.customerDetail,
);
adminRouter.patch(
  '/customers/:customerId/status',
  validateRequest({
    params: z.object({ customerId: z.string().uuid() }),
    body: z.object({
      status: z.enum(['ACTIVE', 'SUSPENDED']),
      reason: z.string().max(2000).optional(),
    }),
  }),
  adminController.setCustomerStatus,
);
adminRouter.post(
  '/customers/:customerId/verify-dob',
  validateRequest({
    params: z.object({ customerId: z.string().uuid() }),
  }),
  adminController.verifyCustomerDob,
);

adminRouter.get('/finance/overview', adminController.financeOverview);
adminRouter.get('/payments', adminController.payments);
adminRouter.get(
  '/payments/:paymentId',
  validateRequest({ params: z.object({ paymentId: z.string().uuid() }) }),
  adminController.paymentDetail,
);
adminRouter.get('/commissions', adminController.commissions);
adminRouter.get('/payouts', adminController.payouts);
adminRouter.post(
  '/payouts/:payoutId/mark-paid',
  validateRequest({
    params: z.object({ payoutId: z.string().uuid() }),
    body: z.object({ reference: z.string().max(128).optional() }).optional(),
  }),
  adminController.markPayoutPaid,
);
adminRouter.get('/cash-collections', adminController.cashCollections);
adminRouter.post(
  '/cash-collections/:collectionId/settle',
  validateRequest({
    params: z.object({ collectionId: z.string().uuid() }),
  }),
  adminController.settleCashCollection,
);
adminRouter.get('/pricing-configurations', adminController.pricingConfigurations);
adminRouter.get('/pricing-catalog', adminController.pricingCatalog);
adminRouter.post(
  '/pricing-configurations',
  validateRequest({
    body: z
      .object({
        serviceCategoryId: z.string().uuid(),
        vehicleCategoryId: z.string().uuid(),
        cityId: z.string().min(1).max(64).nullable().optional(),
        zoneId: z.string().uuid().nullable().optional(),
        currency: z.string().length(3).optional(),
        baseFare: z.number().nonnegative().max(100_000),
        perKmRate: z.number().nonnegative().max(10_000),
        perMinuteRate: z.number().nonnegative().max(10_000),
        waitingPerMinute: z.number().nonnegative().max(10_000).optional(),
        freeWaitingMinutes: z.number().int().nonnegative().max(240).optional(),
        bookingFee: z.number().nonnegative().max(100_000).optional(),
        nightSurchargePercent: z.number().min(0).max(100).optional(),
        nightStartMinute: z.number().int().min(0).max(1440).nullable().optional(),
        nightEndMinute: z.number().int().min(0).max(1440).nullable().optional(),
        airportSurcharge: z.number().nonnegative().max(100_000).optional(),
        taxPercent: z.number().min(0).max(100).optional(),
        minimumFare: z.number().nonnegative().max(100_000),
        cancellationFee: z.number().nonnegative().max(100_000).optional(),
        commissionPercent: z.number().min(0).max(100),
        isActive: z.boolean().optional(),
        effectiveFrom: z.string().datetime().optional(),
        effectiveTo: z.string().datetime().nullable().optional(),
      })
      .strict(),
  }),
  adminController.createPricingConfiguration,
);
adminRouter.post(
  '/pricing-configurations/:configId/duplicate',
  validateRequest({ params: z.object({ configId: z.string().uuid() }) }),
  adminController.duplicatePricingConfiguration,
);
adminRouter.get(
  '/pricing-configurations/:configId/history',
  validateRequest({ params: z.object({ configId: z.string().uuid() }) }),
  adminController.pricingConfigurationHistory,
);
adminRouter.patch(
  '/pricing-configurations/:configId',
  validateRequest({
    params: z.object({ configId: z.string().uuid() }),
    body: z
      .object({
        baseFare: z.number().nonnegative().max(100_000).optional(),
        perKmRate: z.number().nonnegative().max(10_000).optional(),
        perMinuteRate: z.number().nonnegative().max(10_000).optional(),
        waitingPerMinute: z.number().nonnegative().max(10_000).optional(),
        freeWaitingMinutes: z.number().int().nonnegative().max(240).optional(),
        bookingFee: z.number().nonnegative().max(100_000).optional(),
        nightSurchargePercent: z.number().min(0).max(100).optional(),
        nightStartMinute: z.number().int().min(0).max(1440).nullable().optional(),
        nightEndMinute: z.number().int().min(0).max(1440).nullable().optional(),
        airportSurcharge: z.number().nonnegative().max(100_000).optional(),
        taxPercent: z.number().min(0).max(100).optional(),
        minimumFare: z.number().nonnegative().max(100_000).optional(),
        cancellationFee: z.number().nonnegative().max(100_000).optional(),
        commissionPercent: z.number().min(0).max(100).optional(),
        isActive: z.boolean().optional(),
        cityId: z.string().min(1).max(64).nullable().optional(),
        zoneId: z.string().uuid().nullable().optional(),
        effectiveFrom: z.string().datetime().optional(),
        effectiveTo: z.string().datetime().nullable().optional(),
      })
      .strict(),
  }),
  adminController.updatePricingConfiguration,
);

adminRouter.get('/vehicles', adminController.vehicles);
adminRouter.get(
  '/vehicles/:vehicleId',
  validateRequest({ params: z.object({ vehicleId: z.string().uuid() }) }),
  adminController.vehicleDetail,
);
adminRouter.patch(
  '/vehicles/:vehicleId/status',
  validateRequest({
    params: z.object({ vehicleId: z.string().uuid() }),
    body: z.object({
      status: z.enum(['PENDING', 'ACTIVE', 'INACTIVE', 'REJECTED']),
      reason: z.string().max(2000).optional(),
    }),
  }),
  adminController.setVehicleStatus,
);

adminRouter.get('/support-tickets', adminController.supportTickets);
adminRouter.get(
  '/support-tickets/:ticketId',
  validateRequest({ params: z.object({ ticketId: z.string().uuid() }) }),
  adminController.supportTicketDetail,
);
adminRouter.patch(
  '/support-tickets/:ticketId',
  validateRequest({
    params: z.object({ ticketId: z.string().uuid() }),
    body: z
      .object({
        status: z.enum(['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']).optional(),
        assignedTo: z.string().uuid().nullable().optional(),
        assignToSelf: z.boolean().optional(),
      })
      .strict(),
  }),
  adminController.updateSupportTicket,
);

adminRouter.get('/promotions', adminController.promotions);
adminRouter.post(
  '/promotions',
  validateRequest({
    body: z
      .object({
        code: z.string().min(2).max(64),
        description: z.string().max(500).optional(),
        discountType: z.enum(['percent', 'flat', 'PERCENT', 'FLAT']),
        discountValue: z.number().nonnegative().max(100_000),
        maxUses: z.number().int().positive().nullable().optional(),
        startsAt: z.string().datetime({ offset: true }).or(z.string().datetime()),
        endsAt: z.string().datetime({ offset: true }).or(z.string().datetime()),
        isActive: z.boolean().optional(),
      })
      .strict(),
  }),
  adminController.createPromotion,
);
adminRouter.patch(
  '/promotions/:promotionId',
  validateRequest({
    params: z.object({ promotionId: z.string().uuid() }),
    body: z
      .object({
        description: z.string().max(500).nullable().optional(),
        discountType: z.enum(['percent', 'flat', 'PERCENT', 'FLAT']).optional(),
        discountValue: z.number().nonnegative().max(100_000).optional(),
        maxUses: z.number().int().positive().nullable().optional(),
        startsAt: z.string().datetime({ offset: true }).or(z.string().datetime()).optional(),
        endsAt: z.string().datetime({ offset: true }).or(z.string().datetime()).optional(),
        isActive: z.boolean().optional(),
      })
      .strict(),
  }),
  adminController.updatePromotion,
);

// Administration governance (team, audit, settings, integrations)
adminRouter.use('/team', adminTeamRouter);
adminRouter.use('/audit-logs', auditRouter);
adminRouter.use('/settings', platformSettingsRouter);
adminRouter.use('/integrations', integrationsRouter);

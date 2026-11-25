import { Router } from 'express';
import { UserType } from '@prisma/client';
import { z } from 'zod';
import { authenticate, authorize } from '../../common/middleware/authenticate';
import { validateRequest } from '../../common/middleware/validateRequest';
import { adminController } from './admin.controller';

export const adminRouter = Router();

adminRouter.use(authenticate, authorize(UserType.ADMIN));

adminRouter.get('/dashboard', adminController.dashboard);
adminRouter.get('/live-operations', adminController.liveOperations);
adminRouter.get('/fleet/pilots', adminController.fleetPilots);
adminRouter.get('/search', adminController.search);
adminRouter.get('/audit-logs', adminController.auditLogs);

adminRouter.get('/schedule-settings', adminController.getScheduleSettings);
adminRouter.patch(
  '/schedule-settings',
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
      .strict(),
  }),
  adminController.updateScheduleSettings,
);

adminRouter.get('/rides', adminController.rides);
adminRouter.get('/scheduled-rides', adminController.scheduledRides);
adminRouter.get('/rides/:rideId/dispatch-diagnostics', adminController.rideDispatchDiagnostics);
adminRouter.get('/rides/:rideId', adminController.rideDetail);

adminRouter.get('/pilots', adminController.pilots);
adminRouter.get(
  '/pilots/:pilotId',
  validateRequest({ params: z.object({ pilotId: z.string().uuid() }) }),
  adminController.pilotDetail,
);
adminRouter.post(
  '/pilots/:pilotId/approve',
  validateRequest({
    params: z.object({ pilotId: z.string().uuid() }),
    body: z.object({ notes: z.string().max(2000).optional() }).optional(),
  }),
  adminController.approvePilot,
);
adminRouter.post(
  '/pilots/:pilotId/reject',
  validateRequest({
    params: z.object({ pilotId: z.string().uuid() }),
    body: z.object({ reason: z.string().min(3).max(2000) }),
  }),
  adminController.rejectPilot,
);
adminRouter.patch(
  '/pilots/:pilotId/status',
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
  '/pilots/:pilotId/documents/:documentId',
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
        minimumFare: z.number().nonnegative().max(100_000).optional(),
        cancellationFee: z.number().nonnegative().max(100_000).optional(),
        commissionPercent: z.number().min(0).max(100).optional(),
        isActive: z.boolean().optional(),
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

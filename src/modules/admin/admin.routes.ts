import { Router } from 'express';
import { UserType } from '@prisma/client';
import { z } from 'zod';
import { authenticate, authorize } from '../../common/middleware/authenticate';
import { validateRequest } from '../../common/middleware/validateRequest';
import { adminController } from './admin.controller';

export const adminRouter = Router();

adminRouter.use(authenticate, authorize(UserType.ADMIN));

adminRouter.get('/dashboard', adminController.dashboard);
adminRouter.get('/rides', adminController.rides);
adminRouter.get('/rides/:rideId/dispatch-diagnostics', adminController.rideDispatchDiagnostics);
adminRouter.get('/rides/:rideId', adminController.rideDetail);
adminRouter.get('/pilots', adminController.pilots);
adminRouter.patch(
  '/pilots/:pilotId/she-eligibility',
  validateRequest({
    params: z.object({ pilotId: z.string().uuid() }),
    body: z.object({ sheEligible: z.boolean() }),
  }),
  adminController.setPilotSheEligibility,
);
adminRouter.get('/customers', adminController.customers);
adminRouter.post(
  '/customers/:customerId/verify-dob',
  validateRequest({
    params: z.object({ customerId: z.string().uuid() }),
  }),
  adminController.verifyCustomerDob,
);
adminRouter.get('/payments', adminController.payments);

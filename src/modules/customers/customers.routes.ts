import { Router } from 'express';
import { UserType } from '@prisma/client';
import { z } from 'zod';
import { authenticate, authorize } from '../../common/middleware/authenticate';
import { validateRequest } from '../../common/middleware/validateRequest';
import {
  avatarUploadSchema,
  customersController,
  emergencyContactSchema,
  paymentMethodSchema,
  savedPlaceSchema,
  updateCustomerSchema,
  updatePreferencesSchema,
} from './customers.controller';

export const customersRouter = Router();

customersRouter.use(authenticate, authorize(UserType.CUSTOMER));

customersRouter.get('/me', customersController.me);
customersRouter.patch(
  '/me',
  validateRequest({ body: updateCustomerSchema }),
  customersController.updateMe,
);
customersRouter.delete('/me', customersController.deleteMe);

customersRouter.post(
  '/me/avatar',
  validateRequest({ body: avatarUploadSchema }),
  customersController.uploadAvatar,
);
customersRouter.delete('/me/avatar', customersController.removeAvatar);

customersRouter.get('/me/preferences', customersController.getPreferences);
customersRouter.patch(
  '/me/preferences',
  validateRequest({ body: updatePreferencesSchema }),
  customersController.updatePreferences,
);

customersRouter.get('/me/emergency-contacts', customersController.listEmergencyContacts);
customersRouter.post(
  '/me/emergency-contacts',
  validateRequest({ body: emergencyContactSchema }),
  customersController.addEmergencyContact,
);

customersRouter.get('/me/saved-places', customersController.listSavedPlaces);
customersRouter.post(
  '/me/saved-places',
  validateRequest({ body: savedPlaceSchema }),
  customersController.upsertSavedPlace,
);
customersRouter.delete(
  '/me/saved-places/:placeId',
  validateRequest({ params: z.object({ placeId: z.string().uuid() }) }),
  customersController.deleteSavedPlace,
);

customersRouter.get('/me/payment-methods', customersController.listPaymentMethods);
customersRouter.post(
  '/me/payment-methods',
  validateRequest({ body: paymentMethodSchema }),
  customersController.addPaymentMethod,
);
customersRouter.delete(
  '/me/payment-methods/:methodId',
  validateRequest({ params: z.object({ methodId: z.string().uuid() }) }),
  customersController.deletePaymentMethod,
);
customersRouter.post(
  '/me/payment-methods/:methodId/default',
  validateRequest({ params: z.object({ methodId: z.string().uuid() }) }),
  customersController.setDefaultPaymentMethod,
);

customersRouter.get('/me/support-tickets', customersController.listMySupportTickets);
customersRouter.post(
  '/me/support-tickets',
  validateRequest({
    body: z
      .object({
        subject: z.string().min(3).max(200),
        body: z.string().min(5).max(5000),
      })
      .strict(),
  }),
  customersController.createSupportTicket,
);

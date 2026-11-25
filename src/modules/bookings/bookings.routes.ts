import { Router } from 'express';
import { UserType } from '@prisma/client';
import { authenticate, authorize } from '../../common/middleware/authenticate';
import { validateRequest } from '../../common/middleware/validateRequest';
import { bookingsController } from './bookings.controller';
import {
  cancelRideSchema,
  createRideSchema,
  createTipSchema,
  listRidesQuerySchema,
  quoteSchema,
  rateCardSchema,
  rateRideSchema,
  rescheduleRideSchema,
  rideIdParams,
  tipOrderParams,
  verifyTipSchema,
} from './bookings.schemas';

export const bookingsRouter = Router();

bookingsRouter.use(authenticate);

bookingsRouter.post(
  '/quote',
  authorize(UserType.CUSTOMER),
  validateRequest({ body: quoteSchema }),
  bookingsController.quote,
);

bookingsRouter.post(
  '/rate-card',
  authorize(UserType.CUSTOMER),
  validateRequest({ body: rateCardSchema }),
  bookingsController.rateCard,
);

bookingsRouter.post(
  '/',
  authorize(UserType.CUSTOMER),
  validateRequest({ body: createRideSchema }),
  bookingsController.create,
);

// Static paths MUST be registered before /:rideId
bookingsRouter.get('/active', authorize(UserType.CUSTOMER), bookingsController.active);

bookingsRouter.get(
  '/',
  authorize(UserType.CUSTOMER),
  validateRequest({ query: listRidesQuerySchema }),
  bookingsController.list,
);

bookingsRouter.get(
  '/:rideId',
  validateRequest({ params: rideIdParams }),
  bookingsController.get,
);

bookingsRouter.get(
  '/:rideId/status',
  validateRequest({ params: rideIdParams }),
  bookingsController.status,
);

bookingsRouter.get(
  '/:rideId/pilot-location',
  authorize(UserType.CUSTOMER, UserType.ADMIN),
  validateRequest({ params: rideIdParams }),
  bookingsController.pilotLocation,
);

bookingsRouter.get(
  '/:rideId/events',
  validateRequest({ params: rideIdParams }),
  bookingsController.events,
);

bookingsRouter.get(
  '/:rideId/otp',
  authorize(UserType.CUSTOMER),
  validateRequest({ params: rideIdParams }),
  bookingsController.otp,
);

bookingsRouter.post(
  '/:rideId/otp/resend',
  authorize(UserType.CUSTOMER),
  validateRequest({ params: rideIdParams }),
  bookingsController.resendOtp,
);

bookingsRouter.post(
  '/:rideId/cancel',
  validateRequest({ params: rideIdParams, body: cancelRideSchema }),
  bookingsController.cancel,
);

bookingsRouter.post(
  '/:rideId/reschedule',
  authorize(UserType.CUSTOMER),
  validateRequest({ params: rideIdParams, body: rescheduleRideSchema }),
  bookingsController.reschedule,
);

bookingsRouter.post(
  '/:rideId/rating',
  authorize(UserType.CUSTOMER),
  validateRequest({ params: rideIdParams, body: rateRideSchema }),
  bookingsController.rate,
);

bookingsRouter.post(
  '/:rideId/tips',
  authorize(UserType.CUSTOMER),
  validateRequest({ params: rideIdParams, body: createTipSchema }),
  bookingsController.createTip,
);

bookingsRouter.post(
  '/:rideId/tips/:orderId/verify',
  authorize(UserType.CUSTOMER),
  validateRequest({ params: tipOrderParams, body: verifyTipSchema }),
  bookingsController.verifyTip,
);

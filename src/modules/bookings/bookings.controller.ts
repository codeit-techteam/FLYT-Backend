import type { NextFunction, Request, Response } from 'express';
import { UserType } from '@prisma/client';
import { AppError } from '../../common/errors/AppError';
import { sendSuccess } from '../../common/utils/response';
import { bookingsService } from './bookings.service';
import { tripsService } from '../trips/trips.service';

function resolveRequester(req: Request): {
  role: 'customer' | 'pilot' | 'admin' | undefined;
  requesterId: string | undefined;
} {
  if (req.user?.userType === UserType.CUSTOMER) {
    return { role: 'customer', requesterId: req.user.customerId };
  }
  if (req.user?.userType === UserType.PILOT) {
    return { role: 'pilot', requesterId: req.user.pilotId };
  }
  if (req.user?.userType === UserType.ADMIN) {
    return { role: 'admin', requesterId: req.user.adminId };
  }
  return { role: undefined, requesterId: undefined };
}

export class BookingsController {
  quote = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      const result = await bookingsService.createQuote(req.user.customerId, req.body);
      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  };

  rateCard = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      const result = await bookingsService.createRateCard(req.user.customerId, req.body);
      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  };

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      const result = await bookingsService.createRide(req.user.customerId, req.body);
      sendSuccess(res, result, 201);
    } catch (error) {
      next(error);
    }
  };

  active = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      const result = await bookingsService.getActiveRide(req.user.customerId);
      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  };

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      const result = await bookingsService.listCustomerRides(req.user.customerId, {
        cursor: typeof req.query.cursor === 'string' ? req.query.cursor : undefined,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
        status: req.query.status as never,
        rideType: req.query.rideType as never,
        statusGroup:
          req.query.statusGroup === 'completed' ||
          req.query.statusGroup === 'cancelled' ||
          req.query.statusGroup === 'scheduled' ||
          req.query.statusGroup === 'all'
            ? req.query.statusGroup
            : undefined,
      });
      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  };

  reschedule = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      const result = await bookingsService.rescheduleRide(
        req.params.rideId!,
        req.user.customerId,
        req.body,
      );
      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  };

  get = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const rideId = req.params.rideId!;
      const { role, requesterId } = resolveRequester(req);
      const result = await bookingsService.getRide(rideId, requesterId, role);
      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  };

  status = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const rideId = req.params.rideId!;
      const { role, requesterId } = resolveRequester(req);
      const result = await bookingsService.getRideStatus(rideId, requesterId, role);
      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  };

  pilotLocation = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const rideId = req.params.rideId!;
      const { role, requesterId } = resolveRequester(req);
      sendSuccess(res, await bookingsService.getAssignedPilotLocation(rideId, requesterId, role));
    } catch (error) {
      next(error);
    }
  };

  events = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const rideId = req.params.rideId!;
      const { role, requesterId } = resolveRequester(req);
      const result = await bookingsService.getRideEvents(rideId, requesterId, role);
      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  };

  otp = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      const result = await tripsService.getCustomerPickupOtp(
        req.params.rideId!,
        req.user.customerId,
      );
      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  };

  resendOtp = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      const result = await tripsService.resendPickupOtp(req.params.rideId!, req.user.customerId);
      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  };

  cancel = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await bookingsService.cancelRide(
        req.params.rideId!,
        {
          customerId: req.user?.customerId,
          pilotId: req.user?.pilotId,
          adminId: req.user?.adminId,
        },
        req.body,
      );
      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  };

  rate = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      const { rideFeedbackService } = await import('./ride-feedback.service');
      sendSuccess(
        res,
        await rideFeedbackService.submitRating(req.user.customerId, req.params.rideId!, req.body),
        201,
      );
    } catch (error) {
      next(error);
    }
  };

  createTip = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      const { rideFeedbackService } = await import('./ride-feedback.service');
      sendSuccess(
        res,
        await rideFeedbackService.createTipOrder(req.user.customerId, req.params.rideId!, req.body),
        201,
      );
    } catch (error) {
      next(error);
    }
  };

  verifyTip = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      const { rideFeedbackService } = await import('./ride-feedback.service');
      sendSuccess(
        res,
        await rideFeedbackService.verifyTip(
          req.user.customerId,
          req.params.rideId!,
          req.params.orderId!,
          req.body,
        ),
      );
    } catch (error) {
      next(error);
    }
  };
}

export const bookingsController = new BookingsController();

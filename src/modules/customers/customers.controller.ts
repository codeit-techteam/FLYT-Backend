import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import {
  CustomerPaymentMethodType,
  ExperienceMode,
  Gender,
  SavedPlaceKind,
} from '@prisma/client';
import { AppError } from '../../common/errors/AppError';
import { sendSuccess } from '../../common/utils/response';
import { customersService } from './customers.service';

export const updateCustomerSchema = z.object({
  firstName: z.string().min(1).max(100).optional(),
  lastName: z.string().min(1).max(100).optional(),
  gender: z.nativeEnum(Gender).optional(),
  dateOfBirth: z.string().date().optional(),
  experience: z.nativeEnum(ExperienceMode).optional(),
  preferredMode: z.nativeEnum(ExperienceMode).optional(),
  email: z.union([z.string().email().max(255), z.literal(''), z.null()]).optional(),
  profession: z
    .union([
      z.enum([
        'student',
        'working_professional',
        'business_owner',
        'medical_professional',
        'educator',
        'influencer',
        'homemaker',
        'retired',
        'other',
      ]),
      z.literal(''),
      z.null(),
    ])
    .optional(),
  preferredLanguage: z.union([z.enum(['en', 'hi', 'te', 'ur']), z.literal(''), z.null()]).optional(),
});

export const emergencyContactSchema = z.object({
  name: z.string().min(1).max(120),
  phone: z.string().min(10).max(20),
  relation: z.string().max(64).optional(),
  isPrimary: z.boolean().optional(),
});

export const avatarUploadSchema = z.object({
  imageBase64: z.string().min(32).max(8_000_000),
  mimeType: z.string().min(3).max(64),
  fileName: z.string().max(255).optional(),
});

export const updatePreferencesSchema = z.object({
  preferredMode: z.nativeEnum(ExperienceMode).optional(),
  sheEnabled: z.boolean().optional(),
  silverEnabled: z.boolean().optional(),
  notifications: z
    .object({
      push: z.boolean().optional(),
      sms: z.boolean().optional(),
      inApp: z.boolean().optional(),
      email: z.boolean().optional(),
    })
    .optional(),
});

export const savedPlaceSchema = z.object({
  id: z.string().uuid().optional(),
  kind: z.nativeEnum(SavedPlaceKind).optional(),
  label: z.string().min(2).max(120),
  address: z.string().max(500).optional(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  placeId: z.string().max(255).optional(),
});

export const paymentMethodSchema = z.object({
  type: z.nativeEnum(CustomerPaymentMethodType),
  label: z.string().min(1).max(120),
  detail: z.string().max(255).optional(),
  vpa: z.string().max(120).optional(),
  provider: z.string().max(64).optional(),
  fingerprint: z.string().max(128).optional(),
  last4: z.string().max(4).optional(),
  isDefault: z.boolean().optional(),
});

export class CustomersController {
  me = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      sendSuccess(res, await customersService.getMe(req.user.customerId));
    } catch (error) {
      next(error);
    }
  };

  updateMe = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      sendSuccess(res, await customersService.updateMe(req.user.customerId, req.body));
    } catch (error) {
      next(error);
    }
  };

  deleteMe = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      sendSuccess(res, await customersService.deleteAccount(req.user.customerId));
    } catch (error) {
      next(error);
    }
  };

  uploadAvatar = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      sendSuccess(res, await customersService.uploadAvatar(req.user.customerId, req.body), 201);
    } catch (error) {
      next(error);
    }
  };

  removeAvatar = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      sendSuccess(res, await customersService.removeAvatar(req.user.customerId));
    } catch (error) {
      next(error);
    }
  };

  getPreferences = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      sendSuccess(res, await customersService.getPreferences(req.user.customerId));
    } catch (error) {
      next(error);
    }
  };

  updatePreferences = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      sendSuccess(res, await customersService.updatePreferences(req.user.customerId, req.body));
    } catch (error) {
      next(error);
    }
  };

  listEmergencyContacts = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      sendSuccess(res, await customersService.listEmergencyContacts(req.user.customerId));
    } catch (error) {
      next(error);
    }
  };

  addEmergencyContact = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      sendSuccess(
        res,
        await customersService.addEmergencyContact(req.user.customerId, req.body),
        201,
      );
    } catch (error) {
      next(error);
    }
  };

  listSavedPlaces = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      sendSuccess(res, await customersService.listSavedPlaces(req.user.customerId));
    } catch (error) {
      next(error);
    }
  };

  upsertSavedPlace = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      const created = !req.body.id;
      sendSuccess(
        res,
        await customersService.upsertSavedPlace(req.user.customerId, req.body),
        created ? 201 : 200,
      );
    } catch (error) {
      next(error);
    }
  };

  deleteSavedPlace = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      sendSuccess(
        res,
        await customersService.deleteSavedPlace(req.user.customerId, String(req.params.placeId)),
      );
    } catch (error) {
      next(error);
    }
  };

  listPaymentMethods = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      sendSuccess(res, await customersService.listPaymentMethods(req.user.customerId));
    } catch (error) {
      next(error);
    }
  };

  addPaymentMethod = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      sendSuccess(res, await customersService.addPaymentMethod(req.user.customerId, req.body), 201);
    } catch (error) {
      next(error);
    }
  };

  deletePaymentMethod = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      sendSuccess(
        res,
        await customersService.deletePaymentMethod(
          req.user.customerId,
          String(req.params.methodId),
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  setDefaultPaymentMethod = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      sendSuccess(
        res,
        await customersService.setDefaultPaymentMethod(
          req.user.customerId,
          String(req.params.methodId),
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  createSupportTicket = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      sendSuccess(
        res,
        await customersService.createSupportTicket(req.user.customerId, req.body),
        201,
      );
    } catch (error) {
      next(error);
    }
  };

  listMySupportTickets = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.customerId) throw AppError.forbidden();
      sendSuccess(res, await customersService.listMySupportTickets(req.user.customerId));
    } catch (error) {
      next(error);
    }
  };
}

export const customersController = new CustomersController();

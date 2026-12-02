import { Router } from 'express';
import { UserType } from '@prisma/client';
import { z } from 'zod';
import { authenticate, authorize, requirePermission } from '../../common/middleware/authenticate';
import { validateRequest } from '../../common/middleware/validateRequest';
import { AppError } from '../../common/errors/AppError';
import { prisma } from '../../config/database';
import { sendSuccess } from '../../common/utils/response';

/**
 * Admin service catalogue management.
 *
 * Production databases start empty: without vehicle/service categories the
 * Admin pricing screen has nothing to price and GET /service-categories
 * returns []. These endpoints close that gap — an admin with pricing:write
 * creates categories here, then attaches business-approved fares via
 * POST /admin/pricing-configurations. No fare values are seeded by code.
 */
export const serviceCategoriesAdminRouter = Router();
serviceCategoriesAdminRouter.use(authenticate, authorize(UserType.ADMIN));

const codeSchema = z
  .string()
  .min(2)
  .max(64)
  .regex(/^[A-Z0-9_]+$/, 'Code must be uppercase letters, digits and underscores');

serviceCategoriesAdminRouter.get('/', requirePermission('pricing:read'), async (_req, res, next) => {
  try {
    const [serviceCategories, vehicleCategories] = await Promise.all([
      prisma.serviceCategory.findMany({
        include: {
          vehicleCategory: true,
          _count: { select: { pricingConfigs: { where: { isActive: true } } } },
        },
        orderBy: { name: 'asc' },
      }),
      prisma.vehicleCategory.findMany({ orderBy: { sortOrder: 'asc' } }),
    ]);
    sendSuccess(res, {
      serviceCategories: serviceCategories.map((c) => ({
        id: c.id,
        code: c.code,
        name: c.name,
        description: c.description,
        vehicleCategoryId: c.vehicleCategoryId,
        vehicleCategoryCode: c.vehicleCategory.code,
        capacity: c.vehicleCategory.capacity,
        isActive: c.isActive,
        activePricingCount: c._count.pricingConfigs,
        bookable: c.isActive && c._count.pricingConfigs > 0,
      })),
      vehicleCategories,
    });
  } catch (error) {
    next(error);
  }
});

serviceCategoriesAdminRouter.post(
  '/vehicle-categories',
  requirePermission('pricing:write'),
  validateRequest({
    body: z.object({
      code: codeSchema,
      name: z.string().min(2).max(120),
      description: z.string().max(500).optional(),
      capacity: z.number().int().min(1).max(20),
      sortOrder: z.number().int().min(0).max(10_000).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const existing = await prisma.vehicleCategory.findUnique({ where: { code: req.body.code } });
      if (existing) throw AppError.validation(`Vehicle category ${req.body.code} already exists`);
      const row = await prisma.vehicleCategory.create({ data: req.body });
      await prisma.auditLog.create({
        data: {
          actorId: req.user!.id,
          action: 'VEHICLE_CATEGORY_CREATED',
          entityType: 'VehicleCategory',
          entityId: row.id,
          metadata: { code: row.code, capacity: row.capacity },
        },
      });
      sendSuccess(res, row, 201);
    } catch (error) {
      next(error);
    }
  },
);

serviceCategoriesAdminRouter.patch(
  '/vehicle-categories/:id',
  requirePermission('pricing:write'),
  validateRequest({
    params: z.object({ id: z.string().uuid() }),
    body: z
      .object({
        name: z.string().min(2).max(120).optional(),
        description: z.string().max(500).nullable().optional(),
        capacity: z.number().int().min(1).max(20).optional(),
        sortOrder: z.number().int().min(0).max(10_000).optional(),
        isActive: z.boolean().optional(),
      })
      .refine((b) => Object.keys(b).length > 0, { message: 'No fields to update' }),
  }),
  async (req, res, next) => {
    try {
      const row = await prisma.vehicleCategory.update({
        where: { id: String(req.params.id) },
        data: req.body,
      });
      sendSuccess(res, row);
    } catch (error) {
      next(error);
    }
  },
);

serviceCategoriesAdminRouter.post(
  '/',
  requirePermission('pricing:write'),
  validateRequest({
    body: z.object({
      code: codeSchema,
      name: z.string().min(2).max(120),
      description: z.string().max(500).optional(),
      vehicleCategoryId: z.string().uuid(),
      isActive: z.boolean().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const vehicle = await prisma.vehicleCategory.findUnique({
        where: { id: req.body.vehicleCategoryId },
      });
      if (!vehicle) throw AppError.validation('vehicleCategoryId does not exist');
      const existing = await prisma.serviceCategory.findUnique({ where: { code: req.body.code } });
      if (existing) throw AppError.validation(`Service category ${req.body.code} already exists`);
      const row = await prisma.serviceCategory.create({
        data: req.body,
        include: { vehicleCategory: true },
      });
      await prisma.auditLog.create({
        data: {
          actorId: req.user!.id,
          action: 'SERVICE_CATEGORY_CREATED',
          entityType: 'ServiceCategory',
          entityId: row.id,
          metadata: { code: row.code, vehicleCategoryCode: vehicle.code },
        },
      });
      sendSuccess(res, row, 201);
    } catch (error) {
      next(error);
    }
  },
);

serviceCategoriesAdminRouter.patch(
  '/:id',
  requirePermission('pricing:write'),
  validateRequest({
    params: z.object({ id: z.string().uuid() }),
    body: z
      .object({
        name: z.string().min(2).max(120).optional(),
        description: z.string().max(500).nullable().optional(),
        vehicleCategoryId: z.string().uuid().optional(),
        isActive: z.boolean().optional(),
      })
      .refine((b) => Object.keys(b).length > 0, { message: 'No fields to update' }),
  }),
  async (req, res, next) => {
    try {
      const row = await prisma.serviceCategory.update({
        where: { id: String(req.params.id) },
        data: req.body,
        include: { vehicleCategory: true },
      });
      sendSuccess(res, {
        id: row.id,
        code: row.code,
        name: row.name,
        description: row.description,
        vehicleCategoryId: row.vehicleCategoryId,
        vehicleCategoryCode: row.vehicleCategory.code,
        capacity: row.vehicleCategory.capacity,
        isActive: row.isActive,
      });
    } catch (error) {
      next(error);
    }
  },
);

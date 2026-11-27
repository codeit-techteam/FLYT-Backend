import { Router } from 'express';
import { UserType } from '@prisma/client';
import { z } from 'zod';
import { authenticate, authorize } from '../../common/middleware/authenticate';
import { validateRequest } from '../../common/middleware/validateRequest';
import { serviceAreasController } from './service-areas.controller';

export const serviceAreasAdminRouter = Router();

serviceAreasAdminRouter.use(authenticate, authorize(UserType.ADMIN));

const cityStatus = z.enum(['ACTIVE', 'INACTIVE', 'COMING_SOON', 'TEMPORARILY_SUSPENDED']);
const zoneStatus = z.enum([
  'ACTIVE',
  'INACTIVE',
  'COMING_SOON',
  'TEMPORARILY_SUSPENDED',
  'MAINTENANCE',
]);

const geoJsonSchema = z.union([z.string(), z.record(z.unknown()), z.null()]).optional();

serviceAreasAdminRouter.get('/overview', serviceAreasController.overview);

serviceAreasAdminRouter.post(
  '/geometry/validate',
  validateRequest({
    body: z
      .object({
        boundaryGeoJson: z.union([z.string(), z.record(z.unknown())]),
        cityId: z.string().max(64).optional(),
        excludeZoneId: z.string().uuid().optional(),
      })
      .strict(),
  }),
  serviceAreasController.validateGeometry,
);

serviceAreasAdminRouter.get('/cities', serviceAreasController.listCities);
serviceAreasAdminRouter.post(
  '/cities',
  validateRequest({
    body: z
      .object({
        id: z.string().min(2).max(64).optional(),
        code: z.string().min(2).max(32),
        name: z.string().min(2).max(120),
        state: z.string().min(2).max(80),
        country: z.string().min(2).max(80).optional(),
        timezone: z.string().min(2).max(64).optional(),
        currency: z.string().length(3).optional(),
        status: cityStatus.optional(),
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
        radiusKm: z.number().positive().max(500).optional(),
        boundaryGeoJson: geoJsonSchema,
        launchDate: z.string().datetime().nullable().optional(),
        acceptingBookings: z.boolean().optional(),
        supportedCategories: z.array(z.string()).nullable().optional(),
        supportedModes: z.array(z.string()).nullable().optional(),
      })
      .strict(),
  }),
  serviceAreasController.createCity,
);
serviceAreasAdminRouter.get(
  '/cities/:id',
  validateRequest({ params: z.object({ id: z.string().min(1).max(64) }) }),
  serviceAreasController.getCity,
);
serviceAreasAdminRouter.patch(
  '/cities/:id',
  validateRequest({
    params: z.object({ id: z.string().min(1).max(64) }),
    body: z
      .object({
        code: z.string().min(2).max(32).optional(),
        name: z.string().min(2).max(120).optional(),
        state: z.string().min(2).max(80).optional(),
        country: z.string().min(2).max(80).optional(),
        timezone: z.string().min(2).max(64).optional(),
        currency: z.string().length(3).optional(),
        latitude: z.number().min(-90).max(90).optional(),
        longitude: z.number().min(-180).max(180).optional(),
        radiusKm: z.number().positive().max(500).optional(),
        boundaryGeoJson: geoJsonSchema,
        launchDate: z.string().datetime().nullable().optional(),
        acceptingBookings: z.boolean().optional(),
        supportedCategories: z.array(z.string()).nullable().optional(),
        supportedModes: z.array(z.string()).nullable().optional(),
      })
      .strict(),
  }),
  serviceAreasController.updateCity,
);
serviceAreasAdminRouter.post(
  '/cities/:id/activate',
  validateRequest({
    params: z.object({ id: z.string().min(1).max(64) }),
    body: z.object({ reason: z.string().max(500).optional() }).optional(),
  }),
  serviceAreasController.activateCity,
);
serviceAreasAdminRouter.post(
  '/cities/:id/deactivate',
  validateRequest({
    params: z.object({ id: z.string().min(1).max(64) }),
    body: z.object({ reason: z.string().max(500).optional() }).optional(),
  }),
  serviceAreasController.deactivateCity,
);
serviceAreasAdminRouter.post(
  '/cities/:id/suspend',
  validateRequest({
    params: z.object({ id: z.string().min(1).max(64) }),
    body: z.object({ reason: z.string().max(500).optional() }).optional(),
  }),
  serviceAreasController.suspendCity,
);
serviceAreasAdminRouter.patch(
  '/cities/:id/modes',
  validateRequest({
    params: z.object({ id: z.string().min(1).max(64) }),
    body: z.object({ modes: z.array(z.string()).min(1) }).strict(),
  }),
  serviceAreasController.updateCityModes,
);

serviceAreasAdminRouter.get('/zones', serviceAreasController.listZones);
serviceAreasAdminRouter.post(
  '/zones',
  validateRequest({
    body: z
      .object({
        code: z.string().min(2).max(64),
        name: z.string().min(2).max(120),
        cityId: z.string().min(1).max(64),
        description: z.string().max(500).optional(),
        status: zoneStatus.optional(),
        priority: z.number().int().min(0).max(1000).optional(),
        boundaryGeoJson: geoJsonSchema,
        acceptingBookings: z.boolean().optional(),
        dispatchEnabled: z.boolean().optional(),
        scheduledRidesEnabled: z.boolean().optional(),
        operatingHours: z.unknown().nullable().optional(),
        supportedCategories: z.array(z.string()).nullable().optional(),
        supportedModes: z.array(z.string()).nullable().optional(),
      })
      .strict(),
  }),
  serviceAreasController.createZone,
);
serviceAreasAdminRouter.get(
  '/zones/:id',
  validateRequest({ params: z.object({ id: z.string().uuid() }) }),
  serviceAreasController.getZone,
);
serviceAreasAdminRouter.patch(
  '/zones/:id',
  validateRequest({
    params: z.object({ id: z.string().uuid() }),
    body: z
      .object({
        name: z.string().min(2).max(120).optional(),
        description: z.string().max(500).nullable().optional(),
        priority: z.number().int().min(0).max(1000).optional(),
        acceptingBookings: z.boolean().optional(),
        dispatchEnabled: z.boolean().optional(),
        scheduledRidesEnabled: z.boolean().optional(),
        operatingHours: z.unknown().nullable().optional(),
        supportedCategories: z.array(z.string()).nullable().optional(),
        supportedModes: z.array(z.string()).nullable().optional(),
      })
      .strict(),
  }),
  serviceAreasController.updateZone,
);
serviceAreasAdminRouter.post(
  '/zones/:id/activate',
  validateRequest({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({ reason: z.string().max(500).optional() }).optional(),
  }),
  serviceAreasController.activateZone,
);
serviceAreasAdminRouter.post(
  '/zones/:id/deactivate',
  validateRequest({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({ reason: z.string().max(500).optional() }).optional(),
  }),
  serviceAreasController.deactivateZone,
);
serviceAreasAdminRouter.post(
  '/zones/:id/suspend',
  validateRequest({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({ reason: z.string().max(500).optional() }).optional(),
  }),
  serviceAreasController.suspendZone,
);
serviceAreasAdminRouter.post(
  '/zones/:id/resume',
  validateRequest({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({ reason: z.string().max(500).optional() }).optional(),
  }),
  serviceAreasController.resumeZone,
);
serviceAreasAdminRouter.post(
  '/zones/:id/duplicate',
  validateRequest({ params: z.object({ id: z.string().uuid() }) }),
  serviceAreasController.duplicateZone,
);
serviceAreasAdminRouter.delete(
  '/zones/:id',
  validateRequest({ params: z.object({ id: z.string().uuid() }) }),
  serviceAreasController.deleteZone,
);

serviceAreasAdminRouter.get(
  '/zones/:id/geometry',
  validateRequest({ params: z.object({ id: z.string().uuid() }) }),
  serviceAreasController.getGeometry,
);
serviceAreasAdminRouter.put(
  '/zones/:id/geometry',
  validateRequest({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({ boundaryGeoJson: z.union([z.string(), z.record(z.unknown())]) }).strict(),
  }),
  serviceAreasController.updateGeometry,
);
serviceAreasAdminRouter.post(
  '/zones/:id/geometry/validate',
  validateRequest({
    params: z.object({ id: z.string().uuid() }),
    body: z
      .object({
        boundaryGeoJson: z.union([z.string(), z.record(z.unknown())]),
        cityId: z.string().max(64).optional(),
        excludeZoneId: z.string().uuid().optional(),
      })
      .strict(),
  }),
  serviceAreasController.validateGeometry,
);

serviceAreasAdminRouter.get(
  '/zones/:id/availability',
  validateRequest({ params: z.object({ id: z.string().uuid() }) }),
  serviceAreasController.getAvailability,
);
serviceAreasAdminRouter.put(
  '/zones/:id/availability',
  validateRequest({
    params: z.object({ id: z.string().uuid() }),
    body: z
      .object({
        acceptingBookings: z.boolean().optional(),
        dispatchEnabled: z.boolean().optional(),
        scheduledRidesEnabled: z.boolean().optional(),
        operatingHours: z.unknown().nullable().optional(),
        restrictionReason: z.string().max(500).nullable().optional(),
        restrictionStartsAt: z.string().datetime().nullable().optional(),
        restrictionEndsAt: z.string().datetime().nullable().optional(),
      })
      .strict(),
  }),
  serviceAreasController.updateAvailability,
);

serviceAreasAdminRouter.get(
  '/zones/:id/performance',
  validateRequest({ params: z.object({ id: z.string().uuid() }) }),
  serviceAreasController.zonePerformance,
);

serviceAreasAdminRouter.get('/categories', serviceAreasController.listCategories);
serviceAreasAdminRouter.patch(
  '/categories/:id',
  validateRequest({
    params: z.object({ id: z.string().uuid() }),
    body: z
      .object({
        name: z.string().min(2).max(120).optional(),
        description: z.string().max(500).nullable().optional(),
        capacity: z.number().int().min(1).max(20).optional(),
        isActive: z.boolean().optional(),
        sortOrder: z.number().int().min(0).max(1000).optional(),
      })
      .strict(),
  }),
  serviceAreasController.updateCategory,
);

serviceAreasAdminRouter.get('/modes', serviceAreasController.getModes);
serviceAreasAdminRouter.get('/configuration/validate', serviceAreasController.validateConfig);
serviceAreasAdminRouter.get('/audit-logs', serviceAreasController.auditLogs);
serviceAreasAdminRouter.get(
  '/coverage',
  validateRequest({
    query: z.object({
      lat: z.coerce.number().min(-90).max(90),
      lng: z.coerce.number().min(-180).max(180),
    }),
  }),
  serviceAreasController.resolveCoverage,
);

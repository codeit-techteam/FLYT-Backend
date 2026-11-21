import { Router } from 'express';
import { UserType } from '@prisma/client';
import { z } from 'zod';
import { authenticate, authorize, requireRoles } from '../../common/middleware/authenticate';
import { validateRequest } from '../../common/middleware/validateRequest';
import { AppError } from '../../common/errors/AppError';
import { sendSuccess } from '../../common/utils/response';
import { heatmapService } from './services/heatmap.service';
import { HEATMAP_SUPPORTED_RESOLUTIONS } from './heatmap.constants';
import { resolveCityIdFromBounds } from '../geo/cities';

const boundsSchema = z.object({
  northEast: z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
  }),
  southWest: z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
  }),
});

const initialQuery = z.object({
  cityId: z.string().min(1).max(64).optional(),
  categoryId: z.string().uuid(),
  resolution: z.coerce.number().int().optional(),
  neLat: z.coerce.number().optional(),
  neLng: z.coerce.number().optional(),
  swLat: z.coerce.number().optional(),
  swLng: z.coerce.number().optional(),
});

export const heatmapRouter = Router();

heatmapRouter.use(authenticate);

heatmapRouter.get(
  '/initial',
  authorize(UserType.PILOT, UserType.ADMIN),
  validateRequest({ query: initialQuery }),
  async (req, res, next) => {
    try {
      const q = req.query as unknown as z.infer<typeof initialQuery>;
      const bounds =
        q.neLat !== undefined &&
        q.neLng !== undefined &&
        q.swLat !== undefined &&
        q.swLng !== undefined
          ? {
              northEast: { latitude: q.neLat, longitude: q.neLng },
              southWest: { latitude: q.swLat, longitude: q.swLng },
            }
          : undefined;

      if (q.resolution && !(HEATMAP_SUPPORTED_RESOLUTIONS as readonly number[]).includes(q.resolution)) {
        throw AppError.badRequest('Unsupported H3 resolution');
      }

      sendSuccess(
        res,
        await heatmapService.getInitial({
          cityId: q.cityId,
          categoryId: q.categoryId,
          bounds,
          resolution: q.resolution,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

heatmapRouter.get(
  '/zones',
  authorize(UserType.PILOT, UserType.ADMIN),
  validateRequest({
    query: z.object({ cityId: z.string().min(1).max(64).optional() }),
  }),
  async (req, res, next) => {
    try {
      sendSuccess(res, await heatmapService.listZones(req.query.cityId as string | undefined));
    } catch (error) {
      next(error);
    }
  },
);

heatmapRouter.get(
  '/cells',
  authorize(UserType.PILOT, UserType.ADMIN),
  validateRequest({
    query: initialQuery,
  }),
  async (req, res, next) => {
    try {
      const q = req.query as unknown as z.infer<typeof initialQuery>;
      const bounds =
        q.neLat !== undefined &&
        q.neLng !== undefined &&
        q.swLat !== undefined &&
        q.swLng !== undefined
          ? {
              northEast: { latitude: q.neLat, longitude: q.neLng },
              southWest: { latitude: q.swLat, longitude: q.swLng },
            }
          : undefined;
      const payload = await heatmapService.getInitial({
        cityId: q.cityId,
        categoryId: q.categoryId,
        bounds,
        resolution: q.resolution,
      });
      sendSuccess(res, { cells: payload.cells, updatedAt: payload.updatedAt });
    } catch (error) {
      next(error);
    }
  },
);

heatmapRouter.get(
  '/cells/:h3CellId',
  authorize(UserType.PILOT, UserType.ADMIN),
  validateRequest({
    params: z.object({ h3CellId: z.string().min(5).max(32) }),
    query: z.object({
      categoryId: z.string().uuid(),
      cityId: z.string().min(1).max(64).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const h3CellId = String(req.params.h3CellId ?? '');
      sendSuccess(
        res,
        await heatmapService.getCell(
          h3CellId,
          String(req.query.categoryId),
          req.query.cityId ? String(req.query.cityId) : undefined,
        ),
      );
    } catch (error) {
      next(error);
    }
  },
);

heatmapRouter.get(
  '/configuration',
  authorize(UserType.PILOT, UserType.ADMIN),
  validateRequest({
    query: z.object({ cityId: z.string().min(1).max(64).optional() }),
  }),
  async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await heatmapService.getConfiguration(req.query.cityId as string | undefined),
      );
    } catch (error) {
      next(error);
    }
  },
);

/** Compat endpoints expected by Pilot HttpDemandService (`/pilot/dispatch/*`). */
export const heatmapPilotCompatRouter = Router();
heatmapPilotCompatRouter.use(authenticate, authorize(UserType.PILOT));

heatmapPilotCompatRouter.post(
  '/dispatch/demand-heatmap',
  validateRequest({
    body: z.object({
      bounds: boundsSchema.optional(),
      categoryId: z.string().uuid().optional(),
      cityId: z.string().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.pilotId) throw AppError.forbidden();

      let categoryId = req.body.categoryId as string | undefined;
      if (!categoryId) {
        const { prisma } = await import('../../config/database');
        const vehicle = await prisma.vehicle.findFirst({
          where: { pilotId: req.user.pilotId, status: 'ACTIVE', isPrimary: true },
          select: { categoryId: true },
        });
        if (!vehicle) {
          sendSuccess(res, {
            cells: [],
            updatedAt: new Date().toISOString(),
            isDemo: false,
          });
          return;
        }
        const service = await prisma.serviceCategory.findFirst({
          where: { vehicleCategoryId: vehicle.categoryId, isActive: true },
          select: { id: true },
        });
        categoryId = service?.id;
        if (!categoryId) {
          sendSuccess(res, {
            cells: [],
            updatedAt: new Date().toISOString(),
            isDemo: false,
          });
          return;
        }
      }

      const initial = await heatmapService.getInitial({
        cityId: req.body.cityId,
        categoryId,
        bounds: req.body.bounds,
      });

      sendSuccess(res, {
        cells: initial.cells.map((c) => ({
          id: c.h3CellId,
          center: c.center,
          radiusMeters: 0,
          level: intensityToLegacyLevel(c.intensity),
          weight: Math.min(1, c.smoothedPressure / 5),
          vertices: c.vertices,
          activeDemandBand: bandLabel(c.activeDemand, 'demand'),
          supplyBand: bandLabel(c.availablePilots, 'supply'),
          intensity: c.intensity,
          color: c.color,
          demandPressure: c.demandPressure,
          calculatedAt: c.calculatedAt,
        })),
        updatedAt: initial.updatedAt,
        isDemo: false,
        bounds: req.body.bounds,
        resolution: initial.resolution,
        cityId: initial.cityId,
        categoryId: initial.categoryId,
        legend: initial.legend,
        staleAfterSeconds: initial.staleAfterSeconds,
      });
    } catch (error) {
      next(error);
    }
  },
);

heatmapPilotCompatRouter.post(
  '/dispatch/service-area',
  validateRequest({
    body: z.object({
      bounds: boundsSchema.optional(),
      cityId: z.string().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const cityId =
        req.body.cityId ??
        (req.body.bounds ? resolveCityIdFromBounds(req.body.bounds) : undefined);
      const zones = await heatmapService.listZones(cityId);
      sendSuccess(res, {
        polygons: zones.map((z) => ({
          id: z.id,
          name: z.name,
          coordinates: geoJsonToLatLngRing(z.boundaryGeoJson),
          source: 'backend' as const,
        })),
        updatedAt: new Date().toISOString(),
        isDemo: false,
      });
    } catch (error) {
      next(error);
    }
  },
);

export const heatmapAdminRouter = Router();

heatmapAdminRouter.use(authenticate, authorize(UserType.ADMIN));

heatmapAdminRouter.get('/configuration', async (req, res, next) => {
  try {
    sendSuccess(res, await heatmapService.listConfigurations(req.query.cityId as string | undefined));
  } catch (error) {
    next(error);
  }
});

heatmapAdminRouter.post(
  '/configuration',
  requireRoles('admin'),
  validateRequest({
    body: z.object({
      cityId: z.string().min(1).max(64),
      zoneId: z.string().uuid().nullable().optional(),
      categoryId: z.string().uuid().nullable().optional(),
      resolution: z.number().int().min(8).max(9).optional(),
      demandWindowSeconds: z.number().int().positive().optional(),
      pilotFreshnessSeconds: z.number().int().positive().optional(),
      greenThreshold: z.number().nonnegative().optional(),
      yellowThreshold: z.number().nonnegative().optional(),
      orangeThreshold: z.number().nonnegative().optional(),
      redThreshold: z.number().nonnegative().optional(),
      zeroSupplyIntensity: z.enum(['GREY', 'GREEN', 'YELLOW', 'ORANGE', 'RED']).optional(),
      emaAlpha: z.number().min(0.05).max(1).optional(),
      hysteresisMargin: z.number().nonnegative().optional(),
      broadcastIntervalMs: z.number().int().positive().optional(),
      snapshotIntervalSeconds: z.number().int().positive().optional(),
      enabled: z.boolean().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.adminId) throw AppError.forbidden();
      sendSuccess(
        res,
        await heatmapService.upsertConfiguration(req.user.adminId, req.body),
        201,
      );
    } catch (error) {
      next(error);
    }
  },
);

heatmapAdminRouter.patch(
  '/configuration/:id',
  requireRoles('admin'),
  validateRequest({
    params: z.object({ id: z.string().uuid() }),
    body: z
      .object({
        resolution: z.number().int().min(8).max(9).optional(),
        demandWindowSeconds: z.number().int().positive().optional(),
        pilotFreshnessSeconds: z.number().int().positive().optional(),
        greenThreshold: z.number().nonnegative().optional(),
        yellowThreshold: z.number().nonnegative().optional(),
        orangeThreshold: z.number().nonnegative().optional(),
        redThreshold: z.number().nonnegative().optional(),
        zeroSupplyIntensity: z.enum(['GREY', 'GREEN', 'YELLOW', 'ORANGE', 'RED']).optional(),
        emaAlpha: z.number().min(0.05).max(1).optional(),
        hysteresisMargin: z.number().nonnegative().optional(),
        broadcastIntervalMs: z.number().int().positive().optional(),
        snapshotIntervalSeconds: z.number().int().positive().optional(),
        enabled: z.boolean().optional(),
        cityId: z.string().optional(),
        zoneId: z.string().uuid().nullable().optional(),
        categoryId: z.string().uuid().nullable().optional(),
      })
      .refine((b) => Object.keys(b).length > 0, { message: 'No fields to update' }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.adminId) throw AppError.forbidden();
      const existing = await heatmapService.listConfigurations();
      const row = existing.find((c) => c.id === req.params.id);
      if (!row) throw AppError.notFound('Heatmap configuration not found');
      sendSuccess(
        res,
        await heatmapService.upsertConfiguration(req.user.adminId, {
          ...req.body,
          id: req.params.id,
          cityId: req.body.cityId ?? row.cityId,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

heatmapAdminRouter.get('/analytics', async (req, res, next) => {
  try {
    sendSuccess(
      res,
      await heatmapService.analytics({
        cityId: req.query.cityId as string | undefined,
        categoryId: req.query.categoryId as string | undefined,
        from: req.query.from ? new Date(String(req.query.from)) : undefined,
        to: req.query.to ? new Date(String(req.query.to)) : undefined,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
      }),
    );
  } catch (error) {
    next(error);
  }
});

heatmapAdminRouter.get('/zones', async (req, res, next) => {
  try {
    sendSuccess(res, await heatmapService.listZones(req.query.cityId as string | undefined));
  } catch (error) {
    next(error);
  }
});

heatmapAdminRouter.get('/health', async (req, res, next) => {
  try {
    sendSuccess(res, await heatmapService.health(req.query.cityId as string | undefined));
  } catch (error) {
    next(error);
  }
});

heatmapAdminRouter.post(
  '/recover',
  requireRoles('admin'),
  async (req, res, next) => {
    try {
      sendSuccess(res, await heatmapService.recover(req.body?.cityId));
    } catch (error) {
      next(error);
    }
  },
);

function intensityToLegacyLevel(
  intensity: string,
): 'low' | 'moderate' | 'high' | 'very_high' | 'insufficient' {
  if (intensity === 'RED') return 'very_high';
  if (intensity === 'ORANGE') return 'high';
  if (intensity === 'YELLOW') return 'moderate';
  if (intensity === 'GREY') return 'insufficient';
  return 'low';
}

function bandLabel(n: number, kind: 'demand' | 'supply'): string {
  if (n <= 0) return kind === 'demand' ? 'None' : 'None nearby';
  if (n <= 2) return 'Low';
  if (n <= 5) return 'Moderate';
  if (n <= 10) return 'High';
  return 'Very high';
}

function geoJsonToLatLngRing(geo: unknown): Array<{ latitude: number; longitude: number }> {
  if (!geo || typeof geo !== 'object') return [];
  const coords = (geo as { coordinates?: number[][][] }).coordinates?.[0];
  if (!coords) return [];
  return coords.map(([lng, lat]) => ({ latitude: lat!, longitude: lng! }));
}

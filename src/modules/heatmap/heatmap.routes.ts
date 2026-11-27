import { Router } from 'express';
import { UserType } from '@prisma/client';
import { z } from 'zod';
import { authenticate, authorize, requireRoles } from '../../common/middleware/authenticate';
import { validateRequest } from '../../common/middleware/validateRequest';
import { AppError } from '../../common/errors/AppError';
import { sendSuccess } from '../../common/utils/response';
import { heatmapService } from './services/heatmap.service';
import {
  HEATMAP_CONFIG_WRITE_ROLES,
  HEATMAP_SUPPORTED_RESOLUTIONS,
} from './heatmap.constants';
import {
  getHeatmapConfigView,
  listHeatmapConfigHistory,
  previewHeatmapConfiguration,
  resetHeatmapConfiguration,
  rollbackHeatmapConfiguration,
  saveHeatmapConfiguration,
  effectiveHeatmapConfiguration,
} from './services/heatmap-config.service';
import { resolveCityIdFromBounds } from '../geo/cities';
import { prisma } from '../../config/database';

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
  zoneId: z.string().uuid().optional(),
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
          zoneId: q.zoneId,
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
        zoneId: q.zoneId,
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

const configScope = z.object({
  scope: z.enum(['GLOBAL', 'CITY', 'ZONE', 'CATEGORY']),
  cityId: z.string().min(1).max(64).nullable().optional(),
  zoneId: z.string().uuid().nullable().optional(),
  categoryId: z.string().uuid().nullable().optional(),
});

const configPatch = z.object({
  resolution: z.number().int().nullable().optional(),
  demandWindowSeconds: z.number().int().nullable().optional(),
  pilotFreshnessSeconds: z.number().int().nullable().optional(),
  greenThreshold: z.number().nullable().optional(),
  yellowThreshold: z.number().nullable().optional(),
  orangeThreshold: z.number().nullable().optional(),
  redThreshold: z.number().nullable().optional(),
  zeroSupplyIntensity: z.enum(['GREY', 'GREEN', 'YELLOW', 'ORANGE', 'RED']).nullable().optional(),
  emaAlpha: z.number().nullable().optional(),
  hysteresisMargin: z.number().nullable().optional(),
  broadcastIntervalMs: z.number().int().nullable().optional(),
  snapshotIntervalSeconds: z.number().int().nullable().optional(),
  enabled: z.boolean().nullable().optional(),
});

function configPatchFromBody(body: z.infer<typeof configPatch>) {
  return Object.fromEntries(
    Object.entries(body).filter(([, value]) => value !== undefined),
  );
}

heatmapAdminRouter.get(
  '/configuration/effective',
  validateRequest({
    query: z.object({
      cityId: z.string().min(1).max(64).optional(),
      zoneId: z.string().uuid().optional(),
      categoryId: z.string().uuid().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await effectiveHeatmapConfiguration({
          cityId: req.query.cityId as string | undefined,
          zoneId: (req.query.zoneId as string | undefined) ?? null,
          categoryId: (req.query.categoryId as string | undefined) ?? null,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

heatmapAdminRouter.get(
  '/configuration/history',
  validateRequest({ query: configScope }),
  async (req, res, next) => {
    try {
      const q = req.query as unknown as z.infer<typeof configScope>;
      sendSuccess(res, await listHeatmapConfigHistory(q));
    } catch (error) {
      next(error);
    }
  },
);

heatmapAdminRouter.get(
  '/configuration',
  validateRequest({
    query: configScope.partial({ scope: true }),
  }),
  async (req, res, next) => {
    try {
      const q = req.query as unknown as z.infer<typeof configScope>;
      sendSuccess(
        res,
        await getHeatmapConfigView(req.user?.roles ?? [], {
          scope: q.scope ?? (q.cityId ? 'CITY' : 'GLOBAL'),
          cityId: q.cityId,
          zoneId: q.zoneId,
          categoryId: q.categoryId,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

heatmapAdminRouter.post(
  '/configuration/preview',
  validateRequest({
    body: z.object({
      cityId: z.string().min(1).max(64).nullable().optional(),
      resolution: z.number().int(),
      demandWindowSeconds: z.number().int(),
      pilotFreshnessSeconds: z.number().int(),
      greenThreshold: z.number(),
      yellowThreshold: z.number(),
      orangeThreshold: z.number(),
      redThreshold: z.number(),
    }),
  }),
  async (req, res, next) => {
    try {
      sendSuccess(res, await previewHeatmapConfiguration(req.body));
    } catch (error) {
      next(error);
    }
  },
);

heatmapAdminRouter.post(
  '/configuration/reset',
  requireRoles(...HEATMAP_CONFIG_WRITE_ROLES),
  validateRequest({
    body: configScope.extend({
      expectedVersion: z.number().int().nonnegative().nullable().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.adminId) throw AppError.forbidden();
      sendSuccess(
        res,
        await resetHeatmapConfiguration(req.user.adminId, req.user.roles, req.body),
      );
    } catch (error) {
      next(error);
    }
  },
);

heatmapAdminRouter.post(
  '/configuration/rollback',
  requireRoles(...HEATMAP_CONFIG_WRITE_ROLES),
  validateRequest({
    body: configScope.extend({
      auditId: z.string().uuid(),
      expectedVersion: z.number().int().nonnegative().nullable().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.adminId) throw AppError.forbidden();
      sendSuccess(
        res,
        await rollbackHeatmapConfiguration(req.user.adminId, req.user.roles, req.body),
      );
    } catch (error) {
      next(error);
    }
  },
);

heatmapAdminRouter.post(
  '/configuration',
  requireRoles(...HEATMAP_CONFIG_WRITE_ROLES),
  validateRequest({
    body: configScope.merge(configPatch).extend({
      expectedVersion: z.number().int().nonnegative().nullable().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.adminId) throw AppError.forbidden();
      const { scope, cityId, zoneId, categoryId, expectedVersion, ...fields } = req.body;
      sendSuccess(
        res,
        await saveHeatmapConfiguration(req.user.adminId, req.user.roles, {
          scope,
          cityId,
          zoneId,
          categoryId,
          expectedVersion,
          patch: configPatchFromBody(fields),
        }),
        201,
      );
    } catch (error) {
      next(error);
    }
  },
);

heatmapAdminRouter.patch(
  '/configuration/:id',
  requireRoles(...HEATMAP_CONFIG_WRITE_ROLES),
  validateRequest({
    params: z.object({ id: z.string().uuid() }),
    body: configPatch.extend({
      expectedVersion: z.number().int().nonnegative(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (!req.user?.adminId) throw AppError.forbidden();
      const existing = await prisma.heatmapConfiguration.findUnique({
        where: { id: String(req.params.id) },
      });
      if (!existing) throw AppError.notFound('Heatmap configuration not found');
      const { expectedVersion, ...fields } = req.body;
      sendSuccess(
        res,
        await saveHeatmapConfiguration(req.user.adminId, req.user.roles, {
          scope: existing.scope,
          cityId: existing.cityId,
          zoneId: existing.zoneId,
          categoryId: existing.categoryId,
          expectedVersion,
          patch: configPatchFromBody(fields),
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

heatmapAdminRouter.get(
  '/analytics',
  validateRequest({
    query: z.object({
      cityId: z.string().min(1).max(64).optional(),
      categoryId: z.string().uuid().optional(),
      zoneId: z.string().uuid().optional(),
      from: z.string().datetime({ offset: true }).or(z.string().min(1)).optional(),
      to: z.string().datetime({ offset: true }).or(z.string().min(1)).optional(),
      limit: z.coerce.number().int().min(1).max(500).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await heatmapService.analytics({
          cityId: req.query.cityId as string | undefined,
          categoryId: req.query.categoryId as string | undefined,
          zoneId: req.query.zoneId as string | undefined,
          from: req.query.from ? new Date(String(req.query.from)) : undefined,
          to: req.query.to ? new Date(String(req.query.to)) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

heatmapAdminRouter.get(
  '/pressure-cells',
  validateRequest({
    query: z.object({
      cityId: z.string().min(1).max(64).optional(),
      categoryId: z.string().uuid(),
      zoneId: z.string().uuid().optional(),
      resolution: z.coerce.number().int().optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
      sort: z.enum(['pressure', 'demand', 'supply', 'recent']).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      if (req.query.resolution) {
        const resolution = Number(req.query.resolution);
        if (!(HEATMAP_SUPPORTED_RESOLUTIONS as readonly number[]).includes(resolution)) {
          throw AppError.badRequest('Unsupported H3 resolution');
        }
      }
      sendSuccess(
        res,
        await heatmapService.getTopPressureCells({
          cityId: req.query.cityId as string | undefined,
          categoryId: String(req.query.categoryId),
          zoneId: req.query.zoneId ? String(req.query.zoneId) : undefined,
          resolution: req.query.resolution ? Number(req.query.resolution) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
          sort: req.query.sort as 'pressure' | 'demand' | 'supply' | 'recent' | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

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
  validateRequest({
    body: z.object({ cityId: z.string().min(1).max(64).optional() }).optional(),
  }),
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

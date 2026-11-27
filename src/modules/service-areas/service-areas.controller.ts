import type { NextFunction, Request, Response } from 'express';
import {
  OperatingCityStatus,
  ServiceZoneStatus,
} from '@prisma/client';
import { sendSuccess } from '../../common/utils/response';
import { serviceAreasService } from './service-areas.service';

function actorId(req: Request): string | undefined {
  return req.user?.id;
}

function param(req: Request, name: string): string {
  const value = req.params[name];
  if (!value) throw new Error(`Missing route param: ${name}`);
  return value;
}

export class ServiceAreasController {
  overview = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await serviceAreasService.getOverview());
    } catch (error) {
      next(error);
    }
  };

  listCities = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await serviceAreasService.listCities({
          status: req.query.status as OperatingCityStatus | undefined,
          search: req.query.search as string | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  getCity = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await serviceAreasService.getCity(param(req, 'id')));
    } catch (error) {
      next(error);
    }
  };

  createCity = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await serviceAreasService.createCity(req.body, actorId(req)), 201);
    } catch (error) {
      next(error);
    }
  };

  updateCity = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await serviceAreasService.updateCity(param(req, 'id'), req.body, actorId(req)));
    } catch (error) {
      next(error);
    }
  };

  activateCity = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await serviceAreasService.setCityStatus(
          param(req, 'id'),
          OperatingCityStatus.ACTIVE,
          actorId(req),
          req.body?.reason,
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  deactivateCity = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await serviceAreasService.setCityStatus(
          param(req, 'id'),
          OperatingCityStatus.INACTIVE,
          actorId(req),
          req.body?.reason,
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  suspendCity = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await serviceAreasService.setCityStatus(
          param(req, 'id'),
          OperatingCityStatus.TEMPORARILY_SUSPENDED,
          actorId(req),
          req.body?.reason,
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  listZones = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await serviceAreasService.listZones({
          cityId: req.query.cityId as string | undefined,
          status: req.query.status as ServiceZoneStatus | undefined,
          search: req.query.search as string | undefined,
          page: req.query.page ? Number(req.query.page) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  getZone = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await serviceAreasService.getZone(param(req, 'id')));
    } catch (error) {
      next(error);
    }
  };

  createZone = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await serviceAreasService.createZone(req.body, actorId(req)), 201);
    } catch (error) {
      next(error);
    }
  };

  updateZone = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await serviceAreasService.updateZone(param(req, 'id'), req.body, actorId(req)));
    } catch (error) {
      next(error);
    }
  };

  activateZone = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await serviceAreasService.setZoneStatus(
          param(req, 'id'),
          ServiceZoneStatus.ACTIVE,
          actorId(req),
          req.body?.reason,
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  deactivateZone = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await serviceAreasService.setZoneStatus(
          param(req, 'id'),
          ServiceZoneStatus.INACTIVE,
          actorId(req),
          req.body?.reason,
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  suspendZone = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await serviceAreasService.setZoneStatus(
          param(req, 'id'),
          ServiceZoneStatus.TEMPORARILY_SUSPENDED,
          actorId(req),
          req.body?.reason,
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  resumeZone = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await serviceAreasService.setZoneStatus(
          param(req, 'id'),
          ServiceZoneStatus.ACTIVE,
          actorId(req),
          req.body?.reason,
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  duplicateZone = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await serviceAreasService.duplicateZone(param(req, 'id'), actorId(req)), 201);
    } catch (error) {
      next(error);
    }
  };

  deleteZone = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await serviceAreasService.deleteZone(param(req, 'id'), actorId(req)));
    } catch (error) {
      next(error);
    }
  };

  getGeometry = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const zone = await serviceAreasService.getZone(param(req, 'id'));
      sendSuccess(res, {
        zoneId: zone.id,
        boundaryGeoJson: zone.boundaryGeoJson,
        centerLat: zone.centerLat,
        centerLng: zone.centerLng,
        areaSqKm: zone.areaSqKm,
      });
    } catch (error) {
      next(error);
    }
  };

  updateGeometry = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await serviceAreasService.updateGeometry(
          param(req, 'id'),
          req.body.boundaryGeoJson,
          actorId(req),
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  validateGeometry = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await serviceAreasService.validateGeometry({
          boundaryGeoJson: req.body.boundaryGeoJson,
          cityId: req.body.cityId ?? req.params.id,
          excludeZoneId: req.body.excludeZoneId,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  getAvailability = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const zone = await serviceAreasService.getZone(param(req, 'id'));
      sendSuccess(res, {
        zoneId: zone.id,
        acceptingBookings: zone.acceptingBookings,
        dispatchEnabled: zone.dispatchEnabled,
        scheduledRidesEnabled: zone.scheduledRidesEnabled,
        operatingHours: zone.operatingHours,
        restrictionReason: zone.restrictionReason,
        restrictionStartsAt: zone.restrictionStartsAt,
        restrictionEndsAt: zone.restrictionEndsAt,
        status: zone.status,
      });
    } catch (error) {
      next(error);
    }
  };

  updateAvailability = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await serviceAreasService.updateAvailability(param(req, 'id'), req.body, actorId(req)),
      );
    } catch (error) {
      next(error);
    }
  };

  listCategories = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await serviceAreasService.listCategories());
    } catch (error) {
      next(error);
    }
  };

  updateCategory = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await serviceAreasService.updateCategory(param(req, 'id'), req.body, actorId(req)),
      );
    } catch (error) {
      next(error);
    }
  };

  getModes = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await serviceAreasService.getModePolicies());
    } catch (error) {
      next(error);
    }
  };

  updateCityModes = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await serviceAreasService.updateCityModes(param(req, 'id'), req.body.modes, actorId(req)),
      );
    } catch (error) {
      next(error);
    }
  };

  zonePerformance = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await serviceAreasService.getZonePerformance(param(req, 'id'), {
          from: req.query.from as string | undefined,
          to: req.query.to as string | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  validateConfig = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await serviceAreasService.validateConfiguration());
    } catch (error) {
      next(error);
    }
  };

  auditLogs = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await serviceAreasService.listAuditLogs({
          page: req.query.page ? Number(req.query.page) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
          entityType: req.query.entityType as string | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  resolveCoverage = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const lat = Number(req.query.lat);
      const lng = Number(req.query.lng);
      sendSuccess(res, await serviceAreasService.resolveCoverage(lat, lng));
    } catch (error) {
      next(error);
    }
  };
}

export const serviceAreasController = new ServiceAreasController();

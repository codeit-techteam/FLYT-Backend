import type { NextFunction, Request, Response } from 'express';
import { sendSuccess } from '../../common/utils/response';
import { adminService } from './admin.service';

export class AdminController {
  cities = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminService.listCities());
    } catch (error) {
      next(error);
    }
  };

  dashboard = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.dashboard({
          from: req.query.from as string | undefined,
          to: req.query.to as string | undefined,
          cityId: req.query.cityId as string | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  liveOperations = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.liveOperations({
          cityId: req.query.cityId as string | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  fleetPilots = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.listFleetPilots({
          availability: req.query.availability as string | undefined,
          includeOffline: req.query.includeOffline === 'true',
          page: req.query.page ? Number(req.query.page) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  rides = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.listRides({
          status: req.query.status as string | undefined,
          rideType: req.query.rideType as string | undefined,
          mode: req.query.mode as string | undefined,
          q: req.query.q as string | undefined,
          from: req.query.from as string | undefined,
          to: req.query.to as string | undefined,
          cityId: req.query.cityId as string | undefined,
          page: req.query.page ? Number(req.query.page) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  getScheduleSettings = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminService.getScheduleSettings());
    } catch (error) {
      next(error);
    }
  };

  updateScheduleSettings = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.updateScheduleSettings(req.body, req.user!.id),
      );
    } catch (error) {
      next(error);
    }
  };

  rideDetail = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminService.getRideDetail(req.params.rideId!));
    } catch (error) {
      next(error);
    }
  };

  rideDispatchDiagnostics = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminService.getDispatchDiagnostics(req.params.rideId!));
    } catch (error) {
      next(error);
    }
  };

  pilots = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.listPilots({
          status: req.query.status as string | undefined,
          availability: req.query.availability as string | undefined,
          verification: req.query.verification as string | undefined,
          q: req.query.q as string | undefined,
          page: req.query.page ? Number(req.query.page) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  pilotDetail = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminService.getPilotDetail(req.params.pilotId!));
    } catch (error) {
      next(error);
    }
  };

  approvePilot = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.approvePilot(
          req.params.pilotId!,
          req.user!.id,
          req.body?.notes as string | undefined,
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  rejectPilot = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.rejectPilot(
          req.params.pilotId!,
          req.user!.id,
          String(req.body?.reason ?? ''),
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  setPilotStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.setPilotStatus(
          req.params.pilotId!,
          req.body.status,
          req.user!.id,
          req.body?.reason as string | undefined,
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  customers = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.listCustomers({
          page: req.query.page ? Number(req.query.page) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
          q: req.query.q as string | undefined,
          status: req.query.status as string | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  customerDetail = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminService.getCustomerDetail(req.params.customerId!));
    } catch (error) {
      next(error);
    }
  };

  setCustomerStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.setCustomerStatus(
          req.params.customerId!,
          req.body.status,
          req.user!.id,
          req.body?.reason as string | undefined,
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  payments = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.listPayments({
          page: req.query.page ? Number(req.query.page) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
          status: req.query.status as string | undefined,
          q: req.query.q as string | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  auditLogs = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.listAuditLogs({
          page: req.query.page ? Number(req.query.page) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
          entityType: req.query.entityType as string | undefined,
          action: req.query.action as string | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  search = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminService.globalSearch(String(req.query.q ?? '')));
    } catch (error) {
      next(error);
    }
  };

  setPilotSheEligibility = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const sheEligible = Boolean(req.body?.sheEligible);
      sendSuccess(
        res,
        await adminService.setPilotSheEligibility(req.params.pilotId!, sheEligible, req.user!.id),
      );
    } catch (error) {
      next(error);
    }
  };

  verifyCustomerDob = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.verifyCustomerDob(req.params.customerId!, req.user!.id),
      );
    } catch (error) {
      next(error);
    }
  };

  reviewPilotDocument = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.reviewPilotDocument(
          req.params.pilotId!,
          req.params.documentId!,
          req.body.decision,
          req.user!.id,
          req.body?.reason as string | undefined,
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  pilotDocumentView = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.getPilotDocumentViewUrl(req.params.pilotId!, req.params.documentId!, req.user!, req.ip),
      );
    } catch (error) {
      next(error);
    }
  };

  pilotDocuments = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { storageService } = await import('../storage/storage.service');
      sendSuccess(res, await storageService.listMyPilotDocuments(req.params.pilotId!));
    } catch (error) {
      next(error);
    }
  };

  verifyPilotDocument = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminService.reviewPilotDocument(req.params.pilotId!, req.params.documentId!, 'APPROVED', req.user!.id, req.body?.reason as string | undefined));
    } catch (error) {
      next(error);
    }
  };

  rejectPilotDocument = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminService.reviewPilotDocument(req.params.pilotId!, req.params.documentId!, 'REJECTED', req.user!.id, req.body?.reason as string | undefined));
    } catch (error) {
      next(error);
    }
  };

  customerMedia = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminService.getCustomerMedia(req.params.customerId!, req.user!.id));
    } catch (error) {
      next(error);
    }
  };

  scheduledRides = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.listScheduledRides({
          attention: req.query.attention as string | undefined,
          from: req.query.from as string | undefined,
          to: req.query.to as string | undefined,
          q: req.query.q as string | undefined,
          page: req.query.page ? Number(req.query.page) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  financeOverview = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.financeOverview({
          from: req.query.from as string | undefined,
          to: req.query.to as string | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  paymentDetail = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminService.getPaymentDetail(req.params.paymentId!));
    } catch (error) {
      next(error);
    }
  };

  commissions = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.listCommissions({
          page: req.query.page ? Number(req.query.page) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
          from: req.query.from as string | undefined,
          to: req.query.to as string | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  payouts = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.listPayouts({
          page: req.query.page ? Number(req.query.page) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
          status: req.query.status as string | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  markPayoutPaid = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.markPayoutPaid(
          req.params.payoutId!,
          req.user!.id,
          req.body?.reference as string | undefined,
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  cashCollections = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.listCashCollections({
          page: req.query.page ? Number(req.query.page) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
          settled: req.query.settled as string | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  settleCashCollection = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.settleCashCollection(req.params.collectionId!, req.user!.id),
      );
    } catch (error) {
      next(error);
    }
  };

  pricingConfigurations = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const isActive =
        req.query.isActive === 'true' ? true : req.query.isActive === 'false' ? false : undefined;
      sendSuccess(
        res,
        await adminService.listPricingConfigurations({
          q: req.query.q as string | undefined,
          isActive,
          serviceCategoryId: req.query.serviceCategoryId as string | undefined,
          vehicleCategoryId: req.query.vehicleCategoryId as string | undefined,
          cityId: req.query.cityId as string | undefined,
          zoneId:
            req.query.zoneId === 'none'
              ? null
              : (req.query.zoneId as string | undefined),
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  pricingCatalog = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminService.getPricingCatalog());
    } catch (error) {
      next(error);
    }
  };

  createPricingConfiguration = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.createPricingConfiguration(req.body, req.user!.id),
        201,
      );
    } catch (error) {
      next(error);
    }
  };

  duplicatePricingConfiguration = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.duplicatePricingConfiguration(req.params.configId!, req.user!.id),
        201,
      );
    } catch (error) {
      next(error);
    }
  };

  pricingConfigurationHistory = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.listPricingConfigurationHistory(
          req.params.configId!,
          req.query.limit ? Number(req.query.limit) : 50,
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  updatePricingConfiguration = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.updatePricingConfiguration(req.params.configId!, req.body, req.user!.id),
      );
    } catch (error) {
      next(error);
    }
  };

  vehicles = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.listVehicles({
          page: req.query.page ? Number(req.query.page) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
          status: req.query.status as string | undefined,
          q: req.query.q as string | undefined,
          category: req.query.category as string | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  vehicleDetail = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminService.getVehicleDetail(req.params.vehicleId!));
    } catch (error) {
      next(error);
    }
  };

  setVehicleStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.setVehicleStatus(
          req.params.vehicleId!,
          req.body.status,
          req.user!.id,
          req.body.reason as string | undefined,
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  supportTickets = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.listSupportTickets({
          page: req.query.page ? Number(req.query.page) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
          status: req.query.status as string | undefined,
          q: req.query.q as string | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  supportTicketDetail = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminService.getSupportTicketDetail(req.params.ticketId!));
    } catch (error) {
      next(error);
    }
  };

  updateSupportTicket = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.updateSupportTicket(req.params.ticketId!, req.body, req.user!.id),
      );
    } catch (error) {
      next(error);
    }
  };

  analyticsBundle = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.getAnalyticsBundle({
          cityId: req.query.cityId as string | undefined,
          zoneId: req.query.zoneId as string | undefined,
          from: req.query.from as string | undefined,
          to: req.query.to as string | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  zoneAnalytics = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.getZoneAnalytics({
          cityId: String(req.query.cityId ?? ''),
          from: req.query.from as string | undefined,
          to: req.query.to as string | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  citySnapshot = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.getCitySnapshot({
          cityId: req.query.cityId as string | undefined,
          from: req.query.from as string | undefined,
          to: req.query.to as string | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  promotions = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.listPromotions({
          page: req.query.page ? Number(req.query.page) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
          active: req.query.active as string | undefined,
        }),
      );
    } catch (error) {
      next(error);
    }
  };

  createPromotion = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(res, await adminService.createPromotion(req.body, req.user!.id), 201);
    } catch (error) {
      next(error);
    }
  };

  updatePromotion = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendSuccess(
        res,
        await adminService.updatePromotion(req.params.promotionId!, req.body, req.user!.id),
      );
    } catch (error) {
      next(error);
    }
  };
}

export const adminController = new AdminController();

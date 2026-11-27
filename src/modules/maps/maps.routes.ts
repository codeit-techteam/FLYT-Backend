import { Router } from 'express';
import { UserType } from '@prisma/client';
import rateLimit from 'express-rate-limit';
import { authenticate, authorize } from '../../common/middleware/authenticate';
import { validateRequest } from '../../common/middleware/validateRequest';
import { sendSuccess } from '../../common/utils/response';
import { mapsService } from './services/maps.service';
import {
  autocompleteQuery,
  computeMatrixBody,
  computeRouteBody,
  etaBody,
  geocodeQuery,
  placeParams,
  placeQuery,
  reverseGeocodeQuery,
  nearbyPilotsQuery,
  rideRouteParams,
} from './maps.schemas';
import { locationsService } from '../locations/locations.service';

/**
 * Secure Google Maps proxy for FLYT clients.
 * Never exposes GOOGLE_MAPS_API_KEY. Rate-limited separately from the global limiter.
 */
export const mapsRouter = Router();

const mapsLimiter = rateLimit({
  windowMs: 60_000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: { code: 'RATE_LIMITED', message: 'Maps request rate limit exceeded' },
  },
});

const autocompleteLimiter = rateLimit({
  windowMs: 60_000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: { code: 'RATE_LIMITED', message: 'Places autocomplete rate limit exceeded' },
  },
});

mapsRouter.use(authenticate, mapsLimiter);

mapsRouter.post(
  '/routes/compute',
  authorize(UserType.CUSTOMER, UserType.PILOT, UserType.ADMIN),
  validateRequest({ body: computeRouteBody }),
  async (req, res, next) => {
    try {
      sendSuccess(res, await mapsService.computeRoute(req.body.origin, req.body.destination));
    } catch (error) {
      next(error);
    }
  },
);

mapsRouter.post(
  '/routes/matrix',
  authorize(UserType.PILOT, UserType.ADMIN),
  validateRequest({ body: computeMatrixBody }),
  async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await mapsService.computeRouteMatrix(req.body.origins, req.body.destinations),
      );
    } catch (error) {
      next(error);
    }
  },
);

mapsRouter.get('/service-area', async (_req, res, next) => {
  try {
    sendSuccess(res, mapsService.serviceArea());
  } catch (error) {
    next(error);
  }
});

mapsRouter.get(
  '/serviceability',
  validateRequest({ query: reverseGeocodeQuery }),
  async (req, res, next) => {
    try {
      const q = req.query as unknown as { lat: number; lng: number };
      sendSuccess(res, await mapsService.serviceability(q.lat, q.lng));
    } catch (error) {
      next(error);
    }
  },
);

mapsRouter.get(
  '/nearby-pilots',
  authorize(UserType.CUSTOMER),
  validateRequest({ query: nearbyPilotsQuery }),
  async (req, res, next) => {
    try {
      const q = req.query as unknown as { lat: number; lng: number; radiusMeters?: number };
      const pilots = await locationsService.listCustomerMapPilots({
        latitude: q.lat,
        longitude: q.lng,
        radiusMeters: q.radiusMeters,
      });
      sendSuccess(res, { pilots });
    } catch (error) {
      next(error);
    }
  },
);

mapsRouter.get(
  '/places/autocomplete',
  authorize(UserType.CUSTOMER, UserType.PILOT, UserType.ADMIN),
  autocompleteLimiter,
  validateRequest({ query: autocompleteQuery }),
  async (req, res, next) => {
    try {
      const q = req.query as unknown as {
        q: string;
        sessionToken?: string;
        lat?: number;
        lng?: number;
        radiusMeters?: number;
      };
      sendSuccess(
        res,
        await mapsService.autocomplete({
          query: q.q,
          sessionToken: q.sessionToken,
          lat: q.lat,
          lng: q.lng,
          radiusMeters: q.radiusMeters,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

mapsRouter.get(
  '/places/:placeId',
  authorize(UserType.CUSTOMER, UserType.PILOT, UserType.ADMIN),
  validateRequest({ params: placeParams, query: placeQuery }),
  async (req, res, next) => {
    try {
      const sessionToken = (req.query as { sessionToken?: string }).sessionToken;
      sendSuccess(
        res,
        await mapsService.placeDetails(String(req.params.placeId), sessionToken),
      );
    } catch (error) {
      next(error);
    }
  },
);

mapsRouter.get(
  '/geocode',
  authorize(UserType.CUSTOMER, UserType.PILOT, UserType.ADMIN),
  validateRequest({ query: geocodeQuery }),
  async (req, res, next) => {
    try {
      sendSuccess(res, await mapsService.geocode(String(req.query.address)));
    } catch (error) {
      next(error);
    }
  },
);

mapsRouter.get(
  '/reverse-geocode',
  authorize(UserType.CUSTOMER, UserType.PILOT, UserType.ADMIN),
  validateRequest({ query: reverseGeocodeQuery }),
  async (req, res, next) => {
    try {
      const q = req.query as unknown as { lat: number; lng: number };
      sendSuccess(res, await mapsService.reverseGeocode(q.lat, q.lng));
    } catch (error) {
      next(error);
    }
  },
);

mapsRouter.get(
  '/ride/:rideId/route',
  authorize(UserType.CUSTOMER, UserType.PILOT, UserType.ADMIN),
  validateRequest({ params: rideRouteParams }),
  async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await mapsService.rideRoute(String(req.params.rideId), {
          customerId: req.user?.customerId,
          pilotId: req.user?.pilotId,
          adminId: req.user?.adminId,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

mapsRouter.post(
  '/eta/estimate',
  authorize(UserType.CUSTOMER, UserType.PILOT, UserType.ADMIN),
  validateRequest({ body: etaBody }),
  async (req, res, next) => {
    try {
      sendSuccess(res, await mapsService.estimateEta(req.body.origin, req.body.destination));
    } catch (error) {
      next(error);
    }
  },
);

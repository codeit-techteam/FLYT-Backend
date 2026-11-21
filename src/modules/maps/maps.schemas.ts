import { z } from 'zod';

export const latLngSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

export const computeRouteBody = z.object({
  origin: latLngSchema,
  destination: latLngSchema,
});

export const computeMatrixBody = z.object({
  origins: z.array(latLngSchema).min(1).max(25),
  destinations: z.array(latLngSchema).min(1).max(25),
});

export const autocompleteQuery = z.object({
  q: z.string().min(1).max(120),
  sessionToken: z.string().min(8).max(64).optional(),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  radiusMeters: z.coerce.number().int().positive().max(50_000).optional(),
});

export const placeParams = z.object({
  placeId: z.string().min(3).max(256),
});

export const placeQuery = z.object({
  sessionToken: z.string().min(8).max(64).optional(),
});

export const geocodeQuery = z.object({
  address: z.string().min(3).max(300),
});

export const nearbyPilotsQuery = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  radiusMeters: z.coerce.number().int().positive().max(8_000).optional(),
});

export const reverseGeocodeQuery = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
});

export const etaBody = z.object({
  origin: latLngSchema,
  destination: latLngSchema,
});

export const rideRouteParams = z.object({
  rideId: z.string().uuid(),
});

import { env } from '../../../config/env';
import { AppError } from '../../../common/errors/AppError';
import { findCityForLatLng, servedCityNames } from '../../geo/cities';

/** Rough India bounding box (includes Andaman and the northeast). */
const INDIA = { minLat: 6.5, maxLat: 37.6, minLng: 68.1, maxLng: 97.5 };

export type Serviceability = {
  serviceable: boolean;
  enforcement: boolean;
  country: string;
  /** True only when the point is inside the configured launch zone. */
  configuredZone: boolean;
  launchCity: string;
  reason: 'OK' | 'OUTSIDE_COUNTRY' | 'OUTSIDE_SERVICE_AREA';
  /** Customer-facing copy. */
  message: string | null;
  /** Pilot-facing copy. Null when the Pilot may go online. */
  pilotMessage: string | null;
};

const PRIMARY_LAUNCH_CITY = 'Hyderabad';

/**
 * Production always enforces approved zones. A client flag cannot turn this off.
 * Development defaults to country-wide so rides can be tested outside Hyderabad.
 */
export function serviceAreaEnforced(): boolean {
  if (env().NODE_ENV === 'production') return true;
  const flag = env().SERVICE_AREA_ENFORCEMENT;
  if (flag === 'true') return true;
  if (flag === 'false') return false;
  return false;
}

export function isInServiceCountry(lat: number, lng: number): boolean {
  const country = env().SERVICE_AREA_COUNTRY.toUpperCase();
  if (country !== 'IN') return Number.isFinite(lat) && Number.isFinite(lng);
  return lat >= INDIA.minLat && lat <= INDIA.maxLat && lng >= INDIA.minLng && lng <= INDIA.maxLng;
}

export function checkServiceability(lat: number, lng: number): Serviceability {
  const enforcement = serviceAreaEnforced();
  const country = env().SERVICE_AREA_COUNTRY.toUpperCase();
  const city = findCityForLatLng(lat, lng);
  const launch = city != null;
  const launchCity = city?.name ?? PRIMARY_LAUNCH_CITY;

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
    return {
      serviceable: false,
      enforcement,
      country,
      configuredZone: false,
      launchCity,
      reason: 'OUTSIDE_SERVICE_AREA',
      message: 'Pickup coordinates are invalid.',
      pilotMessage: 'GPS location is invalid. Try again.',
    };
  }

  if (!isInServiceCountry(lat, lng)) {
    return {
      serviceable: false,
      enforcement,
      country,
      configuredZone: false,
      launchCity,
      reason: 'OUTSIDE_COUNTRY',
      message: 'flyt currently operates in India.',
      pilotMessage: 'flyt currently operates in India.',
    };
  }

  if (!enforcement || launch) {
    return {
      serviceable: true,
      enforcement,
      country,
      configuredZone: launch,
      launchCity,
      reason: 'OK',
      message: null,
      pilotMessage: null,
    };
  }

  return {
    serviceable: false,
    enforcement,
    country,
    configuredZone: false,
    launchCity,
    reason: 'OUTSIDE_SERVICE_AREA',
    message: `flyt currently serves ${servedCityNames()}. Choose a pickup inside the service area.`,
    pilotMessage: 'FLYT is not available in this area yet',
  };
}

export function assertServiceable(lat: number, lng: number, label = 'Pickup'): Serviceability {
  const result = checkServiceability(lat, lng);
  if (!result.serviceable) {
    throw new AppError(result.message ?? `${label} is outside the service area`, 400, 'OUTSIDE_SERVICE_AREA', {
      reason: result.reason,
      enforcement: result.enforcement,
    });
  }
  return result;
}

export function serviceAreaPolicy() {
  return {
    enforcement: serviceAreaEnforced(),
    country: env().SERVICE_AREA_COUNTRY.toUpperCase(),
    productionLocked: env().NODE_ENV === 'production',
  };
}

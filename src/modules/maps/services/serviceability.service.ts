import { env } from '../../../config/env';
import { AppError } from '../../../common/errors/AppError';
import {
  findCityForLatLng,
  findCityForLatLngAsync,
  servedCityNames,
} from '../../geo/cities';

/** Rough India bounding box (includes Andaman and the northeast). */
const INDIA = { minLat: 6.5, maxLat: 37.6, minLng: 68.1, maxLng: 97.5 };

export type Serviceability = {
  serviceable: boolean;
  enforcement: boolean;
  country: string;
  /** True only when the point is inside the configured launch zone. */
  configuredZone: boolean;
  launchCity: string;
  cityId?: string | null;
  zoneId?: string | null;
  reason: 'OK' | 'OUTSIDE_COUNTRY' | 'OUTSIDE_SERVICE_AREA' | 'CITY_UNAVAILABLE' | 'ZONE_UNAVAILABLE';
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

function baseInvalid(enforcement: boolean, country: string): Serviceability {
  return {
    serviceable: false,
    enforcement,
    country,
    configuredZone: false,
    launchCity: PRIMARY_LAUNCH_CITY,
    reason: 'OUTSIDE_SERVICE_AREA',
    message: 'Pickup coordinates are invalid.',
    pilotMessage: 'GPS location is invalid. Try again.',
  };
}

/** Sync path used by hot code; prefers cached runtime cities. */
export function checkServiceability(lat: number, lng: number): Serviceability {
  const enforcement = serviceAreaEnforced();
  const country = env().SERVICE_AREA_COUNTRY.toUpperCase();
  const city = findCityForLatLng(lat, lng);
  const launch = city != null;
  const launchCity = city?.name ?? PRIMARY_LAUNCH_CITY;

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
    return baseInvalid(enforcement, country);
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
      cityId: city?.id ?? null,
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

/**
 * Authoritative async check: city radius + OperatingCity status + zone polygon /
 * availability when a matching ServiceZone exists.
 */
export async function checkServiceabilityAsync(lat: number, lng: number): Promise<Serviceability> {
  const enforcement = serviceAreaEnforced();
  const country = env().SERVICE_AREA_COUNTRY.toUpperCase();

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
    return baseInvalid(enforcement, country);
  }

  if (!isInServiceCountry(lat, lng)) {
    return {
      serviceable: false,
      enforcement,
      country,
      configuredZone: false,
      launchCity: PRIMARY_LAUNCH_CITY,
      reason: 'OUTSIDE_COUNTRY',
      message: 'flyt currently operates in India.',
      pilotMessage: 'flyt currently operates in India.',
    };
  }

  await findCityForLatLngAsync(lat, lng);

  try {
    const { serviceAreasService } = await import('../../service-areas/service-areas.service');
    const coverage = await serviceAreasService.resolveCoverage(lat, lng);

    if (coverage.serviceable) {
      const cityName =
        coverage.city && 'name' in coverage.city
          ? String(coverage.city.name)
          : PRIMARY_LAUNCH_CITY;
      return {
        serviceable: true,
        enforcement,
        country,
        configuredZone: Boolean(coverage.zone || coverage.city),
        launchCity: cityName,
        cityId: coverage.city && 'id' in coverage.city ? String(coverage.city.id) : null,
        zoneId: coverage.zone && 'id' in coverage.zone ? String(coverage.zone.id) : null,
        reason: 'OK',
        message: null,
        pilotMessage: null,
      };
    }

    if (!enforcement) {
      return {
        serviceable: true,
        enforcement,
        country,
        configuredZone: false,
        launchCity: PRIMARY_LAUNCH_CITY,
        reason: 'OK',
        message: null,
        pilotMessage: null,
      };
    }

    const reason =
      coverage.reason === 'CITY_UNAVAILABLE'
        ? 'CITY_UNAVAILABLE'
        : coverage.reason === 'ZONE_UNAVAILABLE'
          ? 'ZONE_UNAVAILABLE'
          : 'OUTSIDE_SERVICE_AREA';
    const message =
      'message' in coverage && coverage.message
        ? coverage.message
        : `flyt currently serves ${servedCityNames()}. Choose a pickup inside the service area.`;

    return {
      serviceable: false,
      enforcement,
      country,
      configuredZone: false,
      launchCity:
        coverage.city && 'name' in coverage.city
          ? String(coverage.city.name)
          : PRIMARY_LAUNCH_CITY,
      cityId: coverage.city && 'id' in coverage.city ? String(coverage.city.id) : null,
      zoneId: coverage.zone && 'id' in coverage.zone ? String(coverage.zone.id) : null,
      reason,
      message,
      pilotMessage:
        reason === 'ZONE_UNAVAILABLE' || reason === 'CITY_UNAVAILABLE'
          ? message
          : 'FLYT is not available in this area yet',
    };
  } catch {
    return checkServiceability(lat, lng);
  }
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

export async function assertServiceableAsync(
  lat: number,
  lng: number,
  label = 'Pickup',
): Promise<Serviceability> {
  const result = await checkServiceabilityAsync(lat, lng);
  if (!result.serviceable) {
    throw new AppError(result.message ?? `${label} is outside the service area`, 400, 'OUTSIDE_SERVICE_AREA', {
      reason: result.reason,
      enforcement: result.enforcement,
      cityId: result.cityId,
      zoneId: result.zoneId,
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

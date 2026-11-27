import {
  OperatingCityStatus,
  Prisma,
  RideStatus,
  ServiceZoneStatus,
  type OperatingCity,
  type ServiceZone,
} from '@prisma/client';
import { AppError } from '../../common/errors/AppError';
import { prisma } from '../../config/database';
import { FLYT_CITIES, type FlytCity } from '../geo/cities';
import {
  getCachedJson,
  invalidateServiceAreaCaches,
  serviceAreaCacheKeys,
  setCachedJson,
} from './service-areas.cache';
import {
  findZoneContainingPoint,
  parsePolygonInput,
  stringifyPolygon,
  syncZoneGeometry,
  validateZoneGeometry,
} from './geometry';

const ACTIVE_RIDE_STATUSES: RideStatus[] = [
  RideStatus.REQUESTED,
  RideStatus.SEARCHING,
  RideStatus.OFFERED,
  RideStatus.ACCEPTED,
  RideStatus.ARRIVED,
  RideStatus.IN_PROGRESS,
  RideStatus.SCHEDULED,
];

const DEFAULT_MODES = ['STANDARD', 'SHE', 'SILVER'] as const;

function slugifyCityId(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
}

function statusToIsActive(status: ServiceZoneStatus): boolean {
  return status === ServiceZoneStatus.ACTIVE;
}

function cityStatusAllowsService(status: OperatingCityStatus): boolean {
  return status === OperatingCityStatus.ACTIVE;
}

function asStringArray(value: unknown): string[] | null {
  if (value == null) return null;
  if (!Array.isArray(value)) return null;
  return value.filter((v): v is string => typeof v === 'string');
}

function serializeCity(city: OperatingCity, zoneCounts?: { total: number; active: number }) {
  return {
    id: city.id,
    code: city.code,
    name: city.name,
    state: city.state,
    country: city.country,
    timezone: city.timezone,
    currency: city.currency,
    status: city.status,
    latitude: city.latitude,
    longitude: city.longitude,
    radiusKm: city.radiusKm,
    boundaryGeoJson: city.boundaryGeoJson
      ? (JSON.parse(city.boundaryGeoJson) as unknown)
      : null,
    launchDate: city.launchDate?.toISOString() ?? null,
    acceptingBookings: city.acceptingBookings,
    supportedCategories: asStringArray(city.supportedCategories),
    supportedModes: asStringArray(city.supportedModes) ?? [...DEFAULT_MODES],
    zoneCount: zoneCounts?.total ?? undefined,
    activeZoneCount: zoneCounts?.active ?? undefined,
    createdAt: city.createdAt.toISOString(),
    updatedAt: city.updatedAt.toISOString(),
  };
}

function serializeZone(zone: ServiceZone) {
  return {
    id: zone.id,
    code: zone.code,
    name: zone.name,
    city: zone.city,
    cityId: zone.cityId,
    description: zone.description,
    status: zone.status,
    isActive: zone.isActive,
    priority: zone.priority,
    centerLat: zone.centerLat,
    centerLng: zone.centerLng,
    areaSqKm: zone.areaSqKm,
    boundaryGeoJson: zone.boundaryGeoJson
      ? (JSON.parse(zone.boundaryGeoJson) as unknown)
      : null,
    hasGeometry: Boolean(zone.boundaryGeoJson),
    acceptingBookings: zone.acceptingBookings,
    dispatchEnabled: zone.dispatchEnabled,
    scheduledRidesEnabled: zone.scheduledRidesEnabled,
    operatingHours: zone.operatingHours,
    supportedCategories: asStringArray(zone.supportedCategories),
    supportedModes: asStringArray(zone.supportedModes),
    restrictionReason: zone.restrictionReason,
    restrictionStartsAt: zone.restrictionStartsAt?.toISOString() ?? null,
    restrictionEndsAt: zone.restrictionEndsAt?.toISOString() ?? null,
    createdAt: zone.createdAt.toISOString(),
    updatedAt: zone.updatedAt.toISOString(),
  };
}

async function writeAudit(params: {
  actorId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Prisma.InputJsonValue;
}) {
  await prisma.auditLog.create({
    data: {
      actorId: params.actorId ?? null,
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId ?? null,
      metadata: params.metadata,
    },
  });
}

async function countActiveRidesForZone(zoneId: string): Promise<number> {
  return prisma.ride.count({
    where: { zoneId, status: { in: ACTIVE_RIDE_STATUSES } },
  });
}

async function ensureSeedCitiesFromConstants(): Promise<void> {
  for (const city of Object.values(FLYT_CITIES)) {
    await prisma.operatingCity.upsert({
      where: { id: city.id },
      create: {
        id: city.id,
        code:
          city.id === 'hyderabad'
            ? 'HYD'
            : city.id === 'kolkata'
              ? 'KOL'
              : String(city.id).slice(0, 3).toUpperCase(),
        name: city.name,
        state: city.state,
        country: 'India',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        status: OperatingCityStatus.ACTIVE,
        latitude: city.latitude,
        longitude: city.longitude,
        radiusKm: city.radiusKm,
        boundaryGeoJson: JSON.stringify({
          type: 'Polygon',
          coordinates: [city.polygonRing],
        }),
        acceptingBookings: true,
        supportedModes: [...DEFAULT_MODES],
      },
      update: {},
    });
  }
}

export class ServiceAreasService {
  /** Ensure DB cities exist (safe to call on boot / first list). */
  async ensureOperatingCities(): Promise<void> {
    const count = await prisma.operatingCity.count();
    if (count === 0) await ensureSeedCitiesFromConstants();
  }

  async getOverview() {
    await this.ensureOperatingCities();
    const [cities, zones, vehicleCategories] = await Promise.all([
      prisma.operatingCity.findMany({ orderBy: { name: 'asc' } }),
      prisma.serviceZone.findMany({
        select: {
          id: true,
          status: true,
          isActive: true,
          acceptingBookings: true,
          cityId: true,
        },
      }),
      prisma.vehicleCategory.findMany({
        where: { isActive: true },
        orderBy: { sortOrder: 'asc' },
        select: { id: true, code: true, name: true, capacity: true, isActive: true },
      }),
    ]);

    const activeCities = cities.filter((c) => c.status === OperatingCityStatus.ACTIVE);
    const inactiveCities = cities.filter((c) => c.status !== OperatingCityStatus.ACTIVE);
    const activeZones = zones.filter((z) => z.status === ServiceZoneStatus.ACTIVE && z.isActive);
    const inactiveZones = zones.filter((z) => !(z.status === ServiceZoneStatus.ACTIVE && z.isActive));
    const accepting = zones.filter(
      (z) => z.status === ServiceZoneStatus.ACTIVE && z.isActive && z.acceptingBookings,
    );
    const suspended = zones.filter((z) => z.status === ServiceZoneStatus.TEMPORARILY_SUSPENDED);

    return {
      totals: {
        cities: cities.length,
        activeCities: activeCities.length,
        inactiveCities: inactiveCities.length,
        zones: zones.length,
        activeZones: activeZones.length,
        inactiveZones: inactiveZones.length,
        acceptingRides: accepting.length,
        temporarilySuspended: suspended.length,
        vehicleCategories: vehicleCategories.length,
        supportedModes: [...DEFAULT_MODES],
      },
      cities: cities.map((c) => {
        const cityZones = zones.filter((z) => z.cityId === c.id);
        return serializeCity(c, {
          total: cityZones.length,
          active: cityZones.filter((z) => z.status === ServiceZoneStatus.ACTIVE && z.isActive).length,
        });
      }),
      vehicleCategories,
      modes: [
        {
          id: 'STANDARD',
          label: 'Standard',
          description: 'Default ride experience for all eligible customers and pilots.',
          customerSupported: true,
          pilotDispatchSupported: true,
        },
        {
          id: 'SHE',
          label: 'SHE',
          description: 'Women-only matching: female customers with verified female pilots.',
          customerSupported: true,
          pilotDispatchSupported: true,
        },
        {
          id: 'SILVER',
          label: 'Silver',
          description: 'Senior-friendly experience with backend-enforced eligibility and discounts.',
          customerSupported: true,
          pilotDispatchSupported: false,
        },
      ],
    };
  }

  async listCities(query: { status?: OperatingCityStatus; search?: string } = {}) {
    await this.ensureOperatingCities();
    const cacheKey = serviceAreaCacheKeys.cities;
    if (!query.status && !query.search) {
      const cached = await getCachedJson<ReturnType<typeof serializeCity>[]>(cacheKey);
      if (cached) return { items: cached };
    }

    const where: Prisma.OperatingCityWhereInput = {};
    if (query.status) where.status = query.status;
    if (query.search?.trim()) {
      const q = query.search.trim();
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { code: { contains: q, mode: 'insensitive' } },
        { state: { contains: q, mode: 'insensitive' } },
        { id: { contains: q, mode: 'insensitive' } },
      ];
    }

    const cities = await prisma.operatingCity.findMany({
      where,
      orderBy: { name: 'asc' },
      include: {
        _count: { select: { zones: true } },
      },
    });

    const activeCounts = await prisma.serviceZone.groupBy({
      by: ['cityId'],
      where: { status: ServiceZoneStatus.ACTIVE, isActive: true, cityId: { not: null } },
      _count: { _all: true },
    });
    const activeMap = new Map(activeCounts.map((r) => [r.cityId, r._count._all]));

    const items = cities.map((c) =>
      serializeCity(c, {
        total: c._count.zones,
        active: activeMap.get(c.id) ?? 0,
      }),
    );

    if (!query.status && !query.search) {
      await setCachedJson(cacheKey, items);
    }
    return { items };
  }

  async getCity(cityId: string) {
    const city = await prisma.operatingCity.findUnique({ where: { id: cityId } });
    if (!city) throw AppError.notFound('City not found');
    const [total, active] = await Promise.all([
      prisma.serviceZone.count({ where: { cityId } }),
      prisma.serviceZone.count({
        where: { cityId, status: ServiceZoneStatus.ACTIVE, isActive: true },
      }),
    ]);
    return serializeCity(city, { total, active });
  }

  async createCity(
    input: {
      id?: string;
      code: string;
      name: string;
      state: string;
      country?: string;
      timezone?: string;
      currency?: string;
      status?: OperatingCityStatus;
      latitude: number;
      longitude: number;
      radiusKm?: number;
      boundaryGeoJson?: unknown;
      launchDate?: string | null;
      acceptingBookings?: boolean;
      supportedCategories?: string[] | null;
      supportedModes?: string[] | null;
    },
    actorId?: string,
  ) {
    const id = (input.id?.trim() || slugifyCityId(input.name)).toLowerCase();
    if (!id) throw AppError.validation('City id/slug is required');
    const code = input.code.trim().toUpperCase();
    if (!code) throw AppError.validation('City code is required');

    const existing = await prisma.operatingCity.findFirst({
      where: { OR: [{ id }, { code }, { name: { equals: input.name.trim(), mode: 'insensitive' } }] },
    });
    if (existing) {
      throw AppError.conflict(`City already exists (${existing.id} / ${existing.code})`);
    }

    if (!Number.isFinite(input.latitude) || !Number.isFinite(input.longitude)) {
      throw AppError.validation('Valid latitude and longitude are required');
    }

    let boundary: string | null = null;
    if (input.boundaryGeoJson != null) {
      const polygon = parsePolygonInput(input.boundaryGeoJson);
      boundary = stringifyPolygon(polygon);
    }

    const city = await prisma.operatingCity.create({
      data: {
        id,
        code,
        name: input.name.trim(),
        state: input.state.trim(),
        country: input.country?.trim() || 'India',
        timezone: input.timezone?.trim() || 'Asia/Kolkata',
        currency: input.currency?.trim().toUpperCase() || 'INR',
        status: input.status ?? OperatingCityStatus.COMING_SOON,
        latitude: input.latitude,
        longitude: input.longitude,
        radiusKm: input.radiusKm ?? 60,
        boundaryGeoJson: boundary,
        launchDate: input.launchDate ? new Date(input.launchDate) : null,
        acceptingBookings: input.acceptingBookings ?? false,
        supportedCategories: input.supportedCategories ?? Prisma.JsonNull,
        supportedModes: input.supportedModes ?? [...DEFAULT_MODES],
      },
    });

    await writeAudit({
      actorId,
      action: 'CITY_CREATED',
      entityType: 'OperatingCity',
      entityId: null,
      metadata: { cityId: city.id, code: city.code, name: city.name, status: city.status },
    });
    await invalidateServiceAreaCaches(city.id);
    return serializeCity(city, { total: 0, active: 0 });
  }

  async updateCity(
    cityId: string,
    input: Partial<{
      code: string;
      name: string;
      state: string;
      country: string;
      timezone: string;
      currency: string;
      latitude: number;
      longitude: number;
      radiusKm: number;
      boundaryGeoJson: unknown | null;
      launchDate: string | null;
      acceptingBookings: boolean;
      supportedCategories: string[] | null;
      supportedModes: string[] | null;
    }>,
    actorId?: string,
  ) {
    const existing = await prisma.operatingCity.findUnique({ where: { id: cityId } });
    if (!existing) throw AppError.notFound('City not found');

    if (input.code) {
      const clash = await prisma.operatingCity.findFirst({
        where: { code: input.code.trim().toUpperCase(), NOT: { id: cityId } },
      });
      if (clash) throw AppError.conflict('City code already in use');
    }

    let boundaryGeoJson: string | null | undefined;
    if (input.boundaryGeoJson === null) boundaryGeoJson = null;
    else if (input.boundaryGeoJson !== undefined) {
      boundaryGeoJson = stringifyPolygon(parsePolygonInput(input.boundaryGeoJson));
    }

    const city = await prisma.operatingCity.update({
      where: { id: cityId },
      data: {
        ...(input.code ? { code: input.code.trim().toUpperCase() } : {}),
        ...(input.name ? { name: input.name.trim() } : {}),
        ...(input.state ? { state: input.state.trim() } : {}),
        ...(input.country ? { country: input.country.trim() } : {}),
        ...(input.timezone ? { timezone: input.timezone.trim() } : {}),
        ...(input.currency ? { currency: input.currency.trim().toUpperCase() } : {}),
        ...(input.latitude != null ? { latitude: input.latitude } : {}),
        ...(input.longitude != null ? { longitude: input.longitude } : {}),
        ...(input.radiusKm != null ? { radiusKm: input.radiusKm } : {}),
        ...(boundaryGeoJson !== undefined ? { boundaryGeoJson } : {}),
        ...(input.launchDate !== undefined
          ? { launchDate: input.launchDate ? new Date(input.launchDate) : null }
          : {}),
        ...(input.acceptingBookings != null ? { acceptingBookings: input.acceptingBookings } : {}),
        ...(input.supportedCategories !== undefined
          ? { supportedCategories: input.supportedCategories ?? Prisma.JsonNull }
          : {}),
        ...(input.supportedModes !== undefined
          ? { supportedModes: input.supportedModes ?? [...DEFAULT_MODES] }
          : {}),
      },
    });

    await writeAudit({
      actorId,
      action: 'CITY_UPDATED',
      entityType: 'OperatingCity',
      entityId: null,
      metadata: { cityId, before: existing, after: city },
    });
    await invalidateServiceAreaCaches(cityId);
    return this.getCity(cityId);
  }

  async setCityStatus(
    cityId: string,
    status: OperatingCityStatus,
    actorId?: string,
    reason?: string,
  ) {
    const existing = await prisma.operatingCity.findUnique({ where: { id: cityId } });
    if (!existing) throw AppError.notFound('City not found');

    if (status === OperatingCityStatus.ACTIVE) {
      const [zoneCount, categoryCount] = await Promise.all([
        prisma.serviceZone.count({
          where: { cityId, status: ServiceZoneStatus.ACTIVE, isActive: true },
        }),
        prisma.vehicleCategory.count({ where: { isActive: true } }),
      ]);
      if (zoneCount === 0) {
        throw AppError.validation('Cannot activate city without at least one active zone');
      }
      if (categoryCount === 0) {
        throw AppError.validation('Cannot activate city without eligible vehicle categories');
      }
    }

    if (
      status === OperatingCityStatus.INACTIVE ||
      status === OperatingCityStatus.TEMPORARILY_SUSPENDED
    ) {
      const activeRides = await prisma.ride.count({
        where: {
          status: { in: ACTIVE_RIDE_STATUSES },
          zone: { cityId },
        },
      });
      if (activeRides > 0) {
        throw AppError.conflict(
          `City has ${activeRides} active ride(s). Complete or cancel them before ${status === OperatingCityStatus.INACTIVE ? 'deactivating' : 'suspending'}.`,
        );
      }
    }

    const city = await prisma.operatingCity.update({
      where: { id: cityId },
      data: {
        status,
        acceptingBookings: status === OperatingCityStatus.ACTIVE ? true : false,
      },
    });

    await writeAudit({
      actorId,
      action:
        status === OperatingCityStatus.ACTIVE
          ? 'CITY_ACTIVATED'
          : status === OperatingCityStatus.TEMPORARILY_SUSPENDED
            ? 'CITY_SUSPENDED'
            : 'CITY_DEACTIVATED',
      entityType: 'OperatingCity',
      entityId: null,
      metadata: { cityId, from: existing.status, to: status, reason },
    });
    await invalidateServiceAreaCaches(cityId);
    return serializeCity(city);
  }

  async listZones(query: {
    cityId?: string;
    status?: ServiceZoneStatus;
    search?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 50));
    const where: Prisma.ServiceZoneWhereInput = {};
    if (query.cityId) where.cityId = query.cityId;
    if (query.status) where.status = query.status;
    if (query.search?.trim()) {
      const q = query.search.trim();
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { code: { contains: q, mode: 'insensitive' } },
        { city: { contains: q, mode: 'insensitive' } },
      ];
    }

    const [total, zones] = await Promise.all([
      prisma.serviceZone.count({ where }),
      prisma.serviceZone.findMany({
        where,
        orderBy: [{ priority: 'desc' }, { name: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    const zoneIds = zones.map((z) => z.id);
    const [rideGroups, onlineByCity] = await Promise.all([
      zoneIds.length
        ? prisma.ride.groupBy({
            by: ['zoneId', 'status'],
            where: { zoneId: { in: zoneIds }, status: { in: ACTIVE_RIDE_STATUSES } },
            _count: { _all: true },
          })
        : Promise.resolve([]),
      Promise.resolve([] as Array<{ cityId: string; count: number }>),
    ]);
    void onlineByCity;

    const activeRides = new Map<string, number>();
    const searchingRides = new Map<string, number>();
    for (const g of rideGroups) {
      if (!g.zoneId) continue;
      activeRides.set(g.zoneId, (activeRides.get(g.zoneId) ?? 0) + g._count._all);
      if (g.status === RideStatus.SEARCHING || g.status === RideStatus.REQUESTED) {
        searchingRides.set(g.zoneId, (searchingRides.get(g.zoneId) ?? 0) + g._count._all);
      }
    }

    return {
      items: zones.map((z) => ({
        ...serializeZone(z),
        activeRides: activeRides.get(z.id) ?? 0,
        searchingRides: searchingRides.get(z.id) ?? 0,
        availablePilots: null as number | null,
        demandLevel: null as string | null,
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  async getZone(zoneId: string) {
    const zone = await prisma.serviceZone.findUnique({ where: { id: zoneId } });
    if (!zone) throw AppError.notFound('Zone not found');
    const [activeRides, searchingRides, completedToday] = await Promise.all([
      countActiveRidesForZone(zoneId),
      prisma.ride.count({
        where: {
          zoneId,
          status: { in: [RideStatus.SEARCHING, RideStatus.REQUESTED] },
        },
      }),
      prisma.ride.count({
        where: {
          zoneId,
          status: RideStatus.COMPLETED,
          completedAt: { gte: new Date(new Date().setHours(0, 0, 0, 0)) },
        },
      }),
    ]);
    return {
      ...serializeZone(zone),
      activeRides,
      searchingRides,
      completedRidesToday: completedToday,
    };
  }

  async createZone(
    input: {
      code: string;
      name: string;
      cityId: string;
      description?: string;
      status?: ServiceZoneStatus;
      priority?: number;
      boundaryGeoJson?: unknown;
      acceptingBookings?: boolean;
      dispatchEnabled?: boolean;
      scheduledRidesEnabled?: boolean;
      operatingHours?: Prisma.InputJsonValue | null;
      supportedCategories?: string[] | null;
      supportedModes?: string[] | null;
    },
    actorId?: string,
  ) {
    const city = await prisma.operatingCity.findUnique({ where: { id: input.cityId } });
    if (!city) throw AppError.notFound('City not found');

    const code = input.code.trim().toUpperCase();
    const existing = await prisma.serviceZone.findUnique({ where: { code } });
    if (existing) throw AppError.conflict(`Zone code ${code} already exists`);

    let geometryMeta: { areaSqKm: number | null; centerLat: number | null; centerLng: number | null } = {
      areaSqKm: null,
      centerLat: null,
      centerLng: null,
    };
    let boundary: string | null = null;
    if (input.boundaryGeoJson != null) {
      const validation = await validateZoneGeometry({
        boundaryGeoJson: input.boundaryGeoJson,
        cityId: input.cityId,
      });
      if (!validation.valid) {
        throw AppError.validation('Invalid zone geometry', {
          errors: validation.errors,
          warnings: validation.warnings,
        });
      }
      const polygon = parsePolygonInput(input.boundaryGeoJson);
      boundary = stringifyPolygon(polygon);
      geometryMeta = {
        areaSqKm: validation.areaSqKm,
        centerLat: validation.center?.lat ?? null,
        centerLng: validation.center?.lng ?? null,
      };
    }

    const status = input.status ?? ServiceZoneStatus.COMING_SOON;
    const zone = await prisma.serviceZone.create({
      data: {
        code,
        name: input.name.trim(),
        city: city.name,
        cityId: city.id,
        description: input.description?.trim() || null,
        status,
        isActive: statusToIsActive(status),
        priority: input.priority ?? 0,
        boundaryGeoJson: boundary,
        centerLat: geometryMeta.centerLat,
        centerLng: geometryMeta.centerLng,
        areaSqKm: geometryMeta.areaSqKm,
        acceptingBookings: input.acceptingBookings ?? status === ServiceZoneStatus.ACTIVE,
        dispatchEnabled: input.dispatchEnabled ?? true,
        scheduledRidesEnabled: input.scheduledRidesEnabled ?? true,
        operatingHours: input.operatingHours ?? Prisma.JsonNull,
        supportedCategories: input.supportedCategories ?? Prisma.JsonNull,
        supportedModes: input.supportedModes ?? Prisma.JsonNull,
      },
    });

    if (boundary) {
      await syncZoneGeometry(zone.id, parsePolygonInput(boundary));
    }

    await writeAudit({
      actorId,
      action: 'ZONE_CREATED',
      entityType: 'ServiceZone',
      entityId: zone.id,
      metadata: { code: zone.code, cityId: zone.cityId, status: zone.status },
    });
    await invalidateServiceAreaCaches(city.id);
    return this.getZone(zone.id);
  }

  async updateZone(
    zoneId: string,
    input: Partial<{
      name: string;
      description: string | null;
      priority: number;
      acceptingBookings: boolean;
      dispatchEnabled: boolean;
      scheduledRidesEnabled: boolean;
      operatingHours: Prisma.InputJsonValue | null;
      supportedCategories: string[] | null;
      supportedModes: string[] | null;
    }>,
    actorId?: string,
  ) {
    const existing = await prisma.serviceZone.findUnique({ where: { id: zoneId } });
    if (!existing) throw AppError.notFound('Zone not found');

    const zone = await prisma.serviceZone.update({
      where: { id: zoneId },
      data: {
        ...(input.name ? { name: input.name.trim() } : {}),
        ...(input.description !== undefined
          ? { description: input.description?.trim() || null }
          : {}),
        ...(input.priority != null ? { priority: input.priority } : {}),
        ...(input.acceptingBookings != null ? { acceptingBookings: input.acceptingBookings } : {}),
        ...(input.dispatchEnabled != null ? { dispatchEnabled: input.dispatchEnabled } : {}),
        ...(input.scheduledRidesEnabled != null
          ? { scheduledRidesEnabled: input.scheduledRidesEnabled }
          : {}),
        ...(input.operatingHours !== undefined
          ? { operatingHours: input.operatingHours ?? Prisma.JsonNull }
          : {}),
        ...(input.supportedCategories !== undefined
          ? { supportedCategories: input.supportedCategories ?? Prisma.JsonNull }
          : {}),
        ...(input.supportedModes !== undefined
          ? { supportedModes: input.supportedModes ?? Prisma.JsonNull }
          : {}),
      },
    });

    await writeAudit({
      actorId,
      action: 'ZONE_UPDATED',
      entityType: 'ServiceZone',
      entityId: zoneId,
      metadata: { before: existing, after: zone },
    });
    await invalidateServiceAreaCaches(zone.cityId ?? undefined);
    return this.getZone(zoneId);
  }

  async setZoneStatus(
    zoneId: string,
    status: ServiceZoneStatus,
    actorId?: string,
    reason?: string,
  ) {
    const existing = await prisma.serviceZone.findUnique({ where: { id: zoneId } });
    if (!existing) throw AppError.notFound('Zone not found');

    if (status === ServiceZoneStatus.ACTIVE) {
      if (!existing.boundaryGeoJson) {
        throw AppError.validation('Cannot activate zone without a polygon boundary');
      }
    }

    if (
      status === ServiceZoneStatus.INACTIVE ||
      status === ServiceZoneStatus.TEMPORARILY_SUSPENDED ||
      status === ServiceZoneStatus.MAINTENANCE
    ) {
      const activeRides = await countActiveRidesForZone(zoneId);
      if (activeRides > 0 && status === ServiceZoneStatus.INACTIVE) {
        throw AppError.conflict(
          `Zone has ${activeRides} active ride(s). Suspend temporarily instead of deleting/deactivating until rides complete.`,
        );
      }
    }

    const zone = await prisma.serviceZone.update({
      where: { id: zoneId },
      data: {
        status,
        isActive: statusToIsActive(status),
        acceptingBookings: status === ServiceZoneStatus.ACTIVE,
        ...(status === ServiceZoneStatus.TEMPORARILY_SUSPENDED
          ? {
              restrictionReason: reason?.trim() || existing.restrictionReason || 'Temporarily suspended',
              restrictionStartsAt: new Date(),
            }
          : status === ServiceZoneStatus.ACTIVE
            ? {
                restrictionReason: null,
                restrictionStartsAt: null,
                restrictionEndsAt: null,
              }
            : {}),
      },
    });

    await writeAudit({
      actorId,
      action:
        status === ServiceZoneStatus.ACTIVE
          ? 'ZONE_ACTIVATED'
          : status === ServiceZoneStatus.TEMPORARILY_SUSPENDED
            ? 'ZONE_SUSPENDED'
            : status === ServiceZoneStatus.MAINTENANCE
              ? 'ZONE_MAINTENANCE'
              : 'ZONE_DEACTIVATED',
      entityType: 'ServiceZone',
      entityId: zoneId,
      metadata: { from: existing.status, to: status, reason },
    });
    await invalidateServiceAreaCaches(zone.cityId ?? undefined);
    return this.getZone(zoneId);
  }

  async duplicateZone(zoneId: string, actorId?: string) {
    const source = await prisma.serviceZone.findUnique({ where: { id: zoneId } });
    if (!source) throw AppError.notFound('Zone not found');
    if (!source.cityId) throw AppError.validation('Source zone has no cityId');

    let code = `${source.code}_COPY`;
    let n = 1;
    while (await prisma.serviceZone.findUnique({ where: { code } })) {
      n += 1;
      code = `${source.code}_COPY${n}`;
    }

    return this.createZone(
      {
        code,
        name: `${source.name} (Copy)`,
        cityId: source.cityId,
        description: source.description ?? undefined,
        status: ServiceZoneStatus.INACTIVE,
        priority: source.priority,
        boundaryGeoJson: source.boundaryGeoJson
          ? JSON.parse(source.boundaryGeoJson)
          : undefined,
        acceptingBookings: false,
        dispatchEnabled: source.dispatchEnabled,
        scheduledRidesEnabled: source.scheduledRidesEnabled,
        operatingHours: (source.operatingHours as Prisma.InputJsonValue) ?? null,
        supportedCategories: asStringArray(source.supportedCategories),
        supportedModes: asStringArray(source.supportedModes),
      },
      actorId,
    );
  }

  async deleteZone(zoneId: string, actorId?: string) {
    const existing = await prisma.serviceZone.findUnique({ where: { id: zoneId } });
    if (!existing) throw AppError.notFound('Zone not found');

    const [activeRides, pricingCount, surgeCount] = await Promise.all([
      countActiveRidesForZone(zoneId),
      prisma.pricingConfiguration.count({ where: { zoneId } }),
      prisma.surgeConfiguration.count({ where: { zoneId } }),
    ]);
    if (activeRides > 0) {
      throw AppError.conflict(`Cannot delete zone with ${activeRides} active ride(s)`);
    }
    if (pricingCount > 0 || surgeCount > 0) {
      throw AppError.conflict(
        'Cannot delete zone while pricing or surge configurations reference it. Deactivate instead.',
      );
    }

    await prisma.serviceZone.delete({ where: { id: zoneId } });
    await writeAudit({
      actorId,
      action: 'ZONE_DELETED',
      entityType: 'ServiceZone',
      entityId: zoneId,
      metadata: { code: existing.code, cityId: existing.cityId },
    });
    await invalidateServiceAreaCaches(existing.cityId ?? undefined);
    return { deleted: true, id: zoneId };
  }

  async validateGeometry(input: {
    boundaryGeoJson: unknown;
    cityId?: string;
    excludeZoneId?: string;
  }) {
    return validateZoneGeometry(input);
  }

  async updateGeometry(
    zoneId: string,
    boundaryGeoJson: unknown,
    actorId?: string,
  ) {
    const existing = await prisma.serviceZone.findUnique({ where: { id: zoneId } });
    if (!existing) throw AppError.notFound('Zone not found');

    const validation = await validateZoneGeometry({
      boundaryGeoJson,
      cityId: existing.cityId,
      excludeZoneId: zoneId,
    });
    if (!validation.valid) {
      throw AppError.validation('Invalid zone geometry', {
        errors: validation.errors,
        warnings: validation.warnings,
        overlaps: validation.overlaps,
      });
    }

    const polygon = parsePolygonInput(boundaryGeoJson);
    const meta = await syncZoneGeometry(zoneId, polygon);

    await writeAudit({
      actorId,
      action: 'ZONE_GEOMETRY_UPDATED',
      entityType: 'ServiceZone',
      entityId: zoneId,
      metadata: {
        areaSqKm: meta.areaSqKm,
        center: { lat: meta.centerLat, lng: meta.centerLng },
        warnings: validation.warnings,
        overlaps: validation.overlaps,
      },
    });
    await invalidateServiceAreaCaches(existing.cityId ?? undefined);
    return {
      ...(await this.getZone(zoneId)),
      validation,
    };
  }

  async updateAvailability(
    zoneId: string,
    input: {
      acceptingBookings?: boolean;
      dispatchEnabled?: boolean;
      scheduledRidesEnabled?: boolean;
      operatingHours?: Prisma.InputJsonValue | null;
      restrictionReason?: string | null;
      restrictionStartsAt?: string | null;
      restrictionEndsAt?: string | null;
    },
    actorId?: string,
  ) {
    const existing = await prisma.serviceZone.findUnique({ where: { id: zoneId } });
    if (!existing) throw AppError.notFound('Zone not found');

    const zone = await prisma.serviceZone.update({
      where: { id: zoneId },
      data: {
        ...(input.acceptingBookings != null ? { acceptingBookings: input.acceptingBookings } : {}),
        ...(input.dispatchEnabled != null ? { dispatchEnabled: input.dispatchEnabled } : {}),
        ...(input.scheduledRidesEnabled != null
          ? { scheduledRidesEnabled: input.scheduledRidesEnabled }
          : {}),
        ...(input.operatingHours !== undefined
          ? { operatingHours: input.operatingHours ?? Prisma.JsonNull }
          : {}),
        ...(input.restrictionReason !== undefined
          ? { restrictionReason: input.restrictionReason }
          : {}),
        ...(input.restrictionStartsAt !== undefined
          ? {
              restrictionStartsAt: input.restrictionStartsAt
                ? new Date(input.restrictionStartsAt)
                : null,
            }
          : {}),
        ...(input.restrictionEndsAt !== undefined
          ? {
              restrictionEndsAt: input.restrictionEndsAt
                ? new Date(input.restrictionEndsAt)
                : null,
            }
          : {}),
      },
    });

    await writeAudit({
      actorId,
      action: 'ZONE_AVAILABILITY_UPDATED',
      entityType: 'ServiceZone',
      entityId: zoneId,
      metadata: { before: existing, after: zone },
    });
    await invalidateServiceAreaCaches(zone.cityId ?? undefined);
    return this.getZone(zoneId);
  }

  async listCategories() {
    const items = await prisma.vehicleCategory.findMany({
      orderBy: { sortOrder: 'asc' },
      include: {
        _count: { select: { vehicles: true, serviceCategories: true } },
      },
    });
    return {
      items: items.map((c) => ({
        id: c.id,
        code: c.code,
        name: c.name,
        description: c.description,
        capacity: c.capacity,
        isActive: c.isActive,
        sortOrder: c.sortOrder,
        vehicleCount: c._count.vehicles,
        serviceCategoryCount: c._count.serviceCategories,
        createdAt: c.createdAt.toISOString(),
        updatedAt: c.updatedAt.toISOString(),
      })),
    };
  }

  async updateCategory(
    categoryId: string,
    input: Partial<{
      name: string;
      description: string | null;
      capacity: number;
      isActive: boolean;
      sortOrder: number;
    }>,
    actorId?: string,
  ) {
    const existing = await prisma.vehicleCategory.findUnique({ where: { id: categoryId } });
    if (!existing) throw AppError.notFound('Vehicle category not found');

    const category = await prisma.vehicleCategory.update({
      where: { id: categoryId },
      data: {
        ...(input.name ? { name: input.name.trim() } : {}),
        ...(input.description !== undefined
          ? { description: input.description?.trim() || null }
          : {}),
        ...(input.capacity != null ? { capacity: input.capacity } : {}),
        ...(input.isActive != null ? { isActive: input.isActive } : {}),
        ...(input.sortOrder != null ? { sortOrder: input.sortOrder } : {}),
      },
    });

    await writeAudit({
      actorId,
      action: 'CATEGORY_UPDATED',
      entityType: 'VehicleCategory',
      entityId: categoryId,
      metadata: { before: existing, after: category },
    });
    await invalidateServiceAreaCaches();
    return category;
  }

  async getModePolicies() {
    const cities = await prisma.operatingCity.findMany({ orderBy: { name: 'asc' } });
    return {
      modes: [
        {
          id: 'STANDARD',
          label: 'Standard',
          availability: 'always',
          cities: cities.map((c) => ({
            cityId: c.id,
            enabled: (asStringArray(c.supportedModes) ?? [...DEFAULT_MODES]).includes('STANDARD'),
          })),
        },
        {
          id: 'SHE',
          label: 'SHE',
          eligibility: 'Female customer + verified female pilot; no silent fallback',
          cities: cities.map((c) => ({
            cityId: c.id,
            enabled: (asStringArray(c.supportedModes) ?? [...DEFAULT_MODES]).includes('SHE'),
          })),
        },
        {
          id: 'SILVER',
          label: 'Silver',
          eligibility: 'Age threshold enforced by backend modes service',
          cities: cities.map((c) => ({
            cityId: c.id,
            enabled: (asStringArray(c.supportedModes) ?? [...DEFAULT_MODES]).includes('SILVER'),
          })),
        },
      ],
    };
  }

  async updateCityModes(cityId: string, modes: string[], actorId?: string) {
    const city = await prisma.operatingCity.findUnique({ where: { id: cityId } });
    if (!city) throw AppError.notFound('City not found');
    const normalized = [...new Set(modes.map((m) => m.toUpperCase()))].filter((m) =>
      (DEFAULT_MODES as readonly string[]).includes(m),
    );
    if (!normalized.includes('STANDARD')) {
      throw AppError.validation('STANDARD mode must remain enabled');
    }
    await prisma.operatingCity.update({
      where: { id: cityId },
      data: { supportedModes: normalized },
    });
    await writeAudit({
      actorId,
      action: 'MODE_CONFIGURATION_UPDATED',
      entityType: 'OperatingCity',
      entityId: null,
      metadata: { cityId, modes: normalized },
    });
    await invalidateServiceAreaCaches(cityId);
    return this.getModePolicies();
  }

  async getZonePerformance(
    zoneId: string,
    query: { from?: string; to?: string } = {},
  ) {
    const zone = await prisma.serviceZone.findUnique({ where: { id: zoneId } });
    if (!zone) throw AppError.notFound('Zone not found');

    const to = query.to ? new Date(query.to) : new Date();
    const from = query.from
      ? new Date(query.from)
      : new Date(to.getTime() - 24 * 60 * 60 * 1000);

    const [total, completed, cancelled, active, searching] = await Promise.all([
      prisma.ride.count({
        where: { zoneId, createdAt: { gte: from, lte: to } },
      }),
      prisma.ride.count({
        where: { zoneId, status: RideStatus.COMPLETED, completedAt: { gte: from, lte: to } },
      }),
      prisma.ride.count({
        where: { zoneId, status: RideStatus.CANCELLED, createdAt: { gte: from, lte: to } },
      }),
      countActiveRidesForZone(zoneId),
      prisma.ride.count({
        where: {
          zoneId,
          status: { in: [RideStatus.SEARCHING, RideStatus.REQUESTED] },
        },
      }),
    ]);

    const revenue = await prisma.ride.aggregate({
      where: { zoneId, status: RideStatus.COMPLETED, completedAt: { gte: from, lte: to } },
      _sum: { estimatedFare: true },
    });

    const completionRate = total > 0 ? completed / total : null;
    const cancellationRate = total > 0 ? cancelled / total : null;

    return {
      zoneId,
      from: from.toISOString(),
      to: to.toISOString(),
      totalRides: total,
      completedRides: completed,
      cancelledRides: cancelled,
      activeRides: active,
      searchingRides: searching,
      availablePilots: null,
      onlinePilots: null,
      averagePickupEtaMinutes: null,
      averagePickupDistanceKm: null,
      completionRate,
      cancellationRate,
      grossBookingValue: revenue._sum.estimatedFare
        ? Number(revenue._sum.estimatedFare)
        : 0,
    };
  }

  async validateConfiguration() {
    const warnings: Array<{
      severity: 'error' | 'warning' | 'info';
      code: string;
      description: string;
      cityId?: string | null;
      zoneId?: string | null;
      recommendedAction: string;
      fixPath?: string;
    }> = [];

    const [cities, zones, categories] = await Promise.all([
      prisma.operatingCity.findMany(),
      prisma.serviceZone.findMany(),
      prisma.vehicleCategory.findMany(),
    ]);

    for (const city of cities) {
      if (!city.timezone) {
        warnings.push({
          severity: 'error',
          code: 'CITY_MISSING_TIMEZONE',
          description: `City ${city.name} has no timezone`,
          cityId: city.id,
          recommendedAction: 'Set a valid IANA timezone',
          fixPath: `/service-areas?city=${city.id}`,
        });
      }
      const cityZones = zones.filter((z) => z.cityId === city.id);
      if (city.status === OperatingCityStatus.ACTIVE && cityZones.length === 0) {
        warnings.push({
          severity: 'error',
          code: 'ACTIVE_CITY_NO_ZONES',
          description: `Active city ${city.name} has no zones`,
          cityId: city.id,
          recommendedAction: 'Create and activate at least one operational zone',
          fixPath: `/service-areas?city=${city.id}`,
        });
      }
    }

    const inactiveCategoryCodes = new Set(
      categories.filter((c) => !c.isActive).map((c) => c.code),
    );

    for (const zone of zones) {
      if (zone.status === ServiceZoneStatus.ACTIVE && !zone.boundaryGeoJson) {
        warnings.push({
          severity: 'error',
          code: 'ACTIVE_ZONE_NO_POLYGON',
          description: `Active zone ${zone.code} has no polygon`,
          cityId: zone.cityId,
          zoneId: zone.id,
          recommendedAction: 'Draw and save a valid boundary polygon',
          fixPath: `/service-areas/zones/${zone.id}`,
        });
      }
      if (zone.status === ServiceZoneStatus.ACTIVE && !zone.dispatchEnabled) {
        warnings.push({
          severity: 'warning',
          code: 'ZONE_NOT_DISPATCHABLE',
          description: `Zone ${zone.code} is active but dispatch is disabled`,
          cityId: zone.cityId,
          zoneId: zone.id,
          recommendedAction: 'Enable dispatch or suspend the zone',
          fixPath: `/service-areas/zones/${zone.id}`,
        });
      }
      const cats = asStringArray(zone.supportedCategories);
      if (zone.status === ServiceZoneStatus.ACTIVE && cats && cats.length === 0) {
        warnings.push({
          severity: 'error',
          code: 'ACTIVE_ZONE_NO_CATEGORIES',
          description: `Active zone ${zone.code} has an empty vehicle category list`,
          cityId: zone.cityId,
          zoneId: zone.id,
          recommendedAction: 'Assign at least one vehicle category or clear the override',
          fixPath: `/service-areas/zones/${zone.id}`,
        });
      }
      if (cats) {
        for (const code of cats) {
          if (inactiveCategoryCodes.has(code)) {
            warnings.push({
              severity: 'warning',
              code: 'INACTIVE_CATEGORY_ASSIGNED',
              description: `Zone ${zone.code} references inactive category ${code}`,
              cityId: zone.cityId,
              zoneId: zone.id,
              recommendedAction: 'Remove inactive category or reactivate it',
              fixPath: `/service-areas/zones/${zone.id}`,
            });
          }
        }
      }
      const modes = asStringArray(zone.supportedModes);
      if (zone.status === ServiceZoneStatus.ACTIVE && modes && modes.length === 0) {
        warnings.push({
          severity: 'error',
          code: 'ACTIVE_ZONE_NO_MODES',
          description: `Active zone ${zone.code} has no supported ride modes`,
          cityId: zone.cityId,
          zoneId: zone.id,
          recommendedAction: 'Enable at least STANDARD mode',
          fixPath: `/service-areas/zones/${zone.id}`,
        });
      }
    }

    return {
      warningCount: warnings.length,
      errorCount: warnings.filter((w) => w.severity === 'error').length,
      warnings,
    };
  }

  async listAuditLogs(query: { page?: number; limit?: number; entityType?: string } = {}) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 50));
    const where: Prisma.AuditLogWhereInput = {
      entityType: query.entityType
        ? query.entityType
        : { in: ['OperatingCity', 'ServiceZone', 'VehicleCategory'] },
      action: {
        in: [
          'CITY_CREATED',
          'CITY_UPDATED',
          'CITY_ACTIVATED',
          'CITY_DEACTIVATED',
          'CITY_SUSPENDED',
          'ZONE_CREATED',
          'ZONE_UPDATED',
          'ZONE_ACTIVATED',
          'ZONE_DEACTIVATED',
          'ZONE_SUSPENDED',
          'ZONE_MAINTENANCE',
          'ZONE_DELETED',
          'ZONE_GEOMETRY_UPDATED',
          'ZONE_AVAILABILITY_UPDATED',
          'CATEGORY_UPDATED',
          'MODE_CONFIGURATION_UPDATED',
        ],
      },
    };

    const [total, items] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          actor: { select: { id: true, email: true, phone: true } },
        },
      }),
    ]);

    return {
      items: items.map((log) => ({
        id: log.id,
        action: log.action,
        entityType: log.entityType,
        entityId: log.entityId,
        metadata: log.metadata,
        createdAt: log.createdAt.toISOString(),
        actor: log.actor
          ? { id: log.actor.id, email: log.actor.email, phone: log.actor.phone }
          : null,
      })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  /** Resolve pickup → city + zone for booking / serviceability. */
  async resolveCoverage(lat: number, lng: number) {
    const { findCityForLatLngAsync } = await import('../geo/cities');
    const city = await findCityForLatLngAsync(lat, lng);
    if (!city) {
      return { serviceable: false as const, city: null, zone: null, reason: 'OUTSIDE_SERVICE_AREA' as const };
    }

    const dbCity = await prisma.operatingCity.findUnique({ where: { id: city.id } });
    if (dbCity) {
      if (!cityStatusAllowsService(dbCity.status) || !dbCity.acceptingBookings) {
        return {
          serviceable: false as const,
          city: serializeCity(dbCity),
          zone: null,
          reason: 'CITY_UNAVAILABLE' as const,
          message: `${dbCity.name} is temporarily unavailable for bookings.`,
        };
      }
    }

    const zone = await findZoneContainingPoint({ lat, lng, cityId: city.id });
    if (zone) {
      const full = await prisma.serviceZone.findUnique({ where: { id: zone.id } });
      if (full) {
        const restricted = this.isZoneRestrictedNow(full);
        if (restricted || !full.acceptingBookings || !full.dispatchEnabled) {
          return {
            serviceable: false as const,
            city: dbCity ? serializeCity(dbCity) : { id: city.id, name: city.name },
            zone: serializeZone(full),
            reason: 'ZONE_UNAVAILABLE' as const,
            message:
              full.restrictionReason ||
              `Service is temporarily unavailable in ${full.name}.`,
          };
        }
        return {
          serviceable: true as const,
          city: dbCity ? serializeCity(dbCity) : { id: city.id, name: city.name },
          zone: serializeZone(full),
          reason: 'OK' as const,
        };
      }
    }

    // City radius match without zone polygon still serviceable (legacy).
    return {
      serviceable: true as const,
      city: dbCity ? serializeCity(dbCity) : { id: city.id, name: city.name },
      zone: null,
      reason: 'OK' as const,
    };
  }

  isZoneRestrictedNow(zone: ServiceZone): boolean {
    if (zone.status === ServiceZoneStatus.TEMPORARILY_SUSPENDED) return true;
    if (zone.status === ServiceZoneStatus.MAINTENANCE) return true;
    if (zone.status !== ServiceZoneStatus.ACTIVE) return true;
    const now = Date.now();
    if (zone.restrictionStartsAt && zone.restrictionEndsAt) {
      const start = zone.restrictionStartsAt.getTime();
      const end = zone.restrictionEndsAt.getTime();
      if (now >= start && now <= end) return true;
    }
    return false;
  }

  /** Map OperatingCity rows into the FlytCity shape used by legacy callers. */
  async loadFlytCities(): Promise<Record<string, FlytCity>> {
    await this.ensureOperatingCities();
    const rows = await prisma.operatingCity.findMany({
      where: {
        status: {
          in: [OperatingCityStatus.ACTIVE, OperatingCityStatus.COMING_SOON],
        },
      },
    });
    const out: Record<string, FlytCity> = { ...FLYT_CITIES };
    for (const row of rows) {
      let polygonRing: Array<[number, number]> = FLYT_CITIES[row.id as keyof typeof FLYT_CITIES]?.polygonRing ?? [
        [row.longitude - 0.2, row.latitude - 0.2],
        [row.longitude + 0.2, row.latitude - 0.2],
        [row.longitude + 0.2, row.latitude + 0.2],
        [row.longitude - 0.2, row.latitude + 0.2],
        [row.longitude - 0.2, row.latitude - 0.2],
      ];
      if (row.boundaryGeoJson) {
        try {
          const parsed = JSON.parse(row.boundaryGeoJson) as { coordinates?: number[][][] };
          if (parsed.coordinates?.[0]) {
            polygonRing = parsed.coordinates[0].map((p) => [p[0], p[1]] as [number, number]);
          }
        } catch {
          // keep fallback ring
        }
      }
      out[row.id] = {
        id: row.id as FlytCity['id'],
        name: row.name,
        state: row.state,
        latitude: row.latitude,
        longitude: row.longitude,
        radiusKm: row.radiusKm,
        bounds: {
          northEast: {
            latitude: row.latitude + row.radiusKm / 111,
            longitude: row.longitude + row.radiusKm / (111 * Math.cos((row.latitude * Math.PI) / 180)),
          },
          southWest: {
            latitude: row.latitude - row.radiusKm / 111,
            longitude: row.longitude - row.radiusKm / (111 * Math.cos((row.latitude * Math.PI) / 180)),
          },
        },
        polygonRing,
      };
    }
    return out;
  }
}

export const serviceAreasService = new ServiceAreasService();

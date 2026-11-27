/**
 * Maps pilot vehicle categories → service category IDs used as HeatMap Redis keys.
 * Demand is keyed by Ride.serviceCategoryId; supply must use the same namespace.
 */

import { prisma } from '../../config/database';
import { compatiblePilotCodesForRequest } from '../matching/vehicleCategoryCompatibility';

/** Request codes a pilot vehicle of `pilotCode` can fulfill. */
export function requestCodesServedByPilot(pilotCode: string): string[] {
  const upper = pilotCode.trim().toUpperCase();
  const allRequestCodes = ['BIKE', 'AUTO', 'MINI', 'SEDAN', 'SUV', 'CAB'] as const;
  return allRequestCodes.filter((req) => compatiblePilotCodesForRequest(req).includes(upper));
}

/**
 * Resolve every active ServiceCategory a pilot with the given vehicle category
 * may fulfill (exact + CAB umbrella). Falls back to the ServiceCategory that
 * owns the vehicle category when no code match is found.
 */
export async function resolveServiceCategoryIdsForVehicle(
  vehicleCategoryId: string,
): Promise<string[]> {
  const vehicle = await prisma.vehicleCategory.findUnique({
    where: { id: vehicleCategoryId },
    select: { id: true, code: true },
  });
  if (!vehicle) return [];

  const requestCodes = requestCodesServedByPilot(vehicle.code);
  const vehicleCats = await prisma.vehicleCategory.findMany({
    where: { code: { in: requestCodes.length ? requestCodes : [vehicle.code] } },
    select: { id: true },
  });
  const vehicleIds = vehicleCats.map((v) => v.id);
  if (!vehicleIds.includes(vehicle.id)) vehicleIds.push(vehicle.id);

  const services = await prisma.serviceCategory.findMany({
    where: { isActive: true, vehicleCategoryId: { in: vehicleIds } },
    select: { id: true },
  });

  if (services.length) return [...new Set(services.map((s) => s.id))];

  // Fallback: direct ownership link (service.vehicleCategoryId === vehicle.id).
  const direct = await prisma.serviceCategory.findMany({
    where: { isActive: true, vehicleCategoryId: vehicle.id },
    select: { id: true },
  });
  return direct.map((s) => s.id);
}

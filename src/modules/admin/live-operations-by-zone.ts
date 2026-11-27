const SEARCHING_STATUSES = new Set(['REQUESTED', 'SEARCHING', 'OFFERED']);
const IN_PROGRESS_STATUSES = new Set(['ACCEPTED', 'ARRIVED', 'IN_PROGRESS']);

export type LiveOpsZoneMeta = {
  id: string;
  code: string;
  name: string;
  city: string;
};

export type LiveOpsRideForZone = {
  id: string;
  status: string;
  zoneId: string | null;
  zone?: LiveOpsZoneMeta | null;
};

export type LiveOpsSosForZone = {
  rideId: string | null;
};

export type LiveOperationsByZoneRow = {
  zoneId: string;
  code: string;
  name: string;
  city: string;
  activeRides: number;
  searching: number;
  inProgress: number;
  openSos: number;
};

/** Aggregate live-ops ride/SOS counts per service zone (pure, unit-testable). */
export function buildLiveOperationsByZone(
  rides: LiveOpsRideForZone[],
  sos: LiveOpsSosForZone[],
  configuredZones: LiveOpsZoneMeta[],
): LiveOperationsByZoneRow[] {
  const metaById = new Map<string, LiveOpsZoneMeta>();
  for (const z of configuredZones) {
    metaById.set(z.id, z);
  }
  for (const ride of rides) {
    if (ride.zone?.id && !metaById.has(ride.zone.id)) {
      metaById.set(ride.zone.id, ride.zone);
    }
  }

  const ridesByZone = new Map<string, LiveOpsRideForZone[]>();
  for (const ride of rides) {
    const zoneId = ride.zoneId ?? ride.zone?.id ?? null;
    if (!zoneId) continue;
    const bucket = ridesByZone.get(zoneId) ?? [];
    bucket.push(ride);
    ridesByZone.set(zoneId, bucket);
  }

  const zoneIds = new Set<string>([
    ...configuredZones.map((z) => z.id),
    ...ridesByZone.keys(),
  ]);

  const rows: LiveOperationsByZoneRow[] = [];
  for (const zoneId of zoneIds) {
    const meta = metaById.get(zoneId);
    if (!meta) continue;

    const zoneRides = ridesByZone.get(zoneId) ?? [];
    const rideIds = new Set(zoneRides.map((r) => r.id));
    const openSos = sos.filter((s) => s.rideId != null && rideIds.has(s.rideId)).length;

    rows.push({
      zoneId: meta.id,
      code: meta.code,
      name: meta.name,
      city: meta.city,
      activeRides: zoneRides.length,
      searching: zoneRides.filter((r) => SEARCHING_STATUSES.has(r.status)).length,
      inProgress: zoneRides.filter((r) => IN_PROGRESS_STATUSES.has(r.status)).length,
      openSos,
    });
  }

  rows.sort((a, b) => {
    const aActive = a.activeRides > 0 || a.openSos > 0 ? 0 : 1;
    const bActive = b.activeRides > 0 || b.openSos > 0 ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;
    return a.name.localeCompare(b.name);
  });

  return rows;
}
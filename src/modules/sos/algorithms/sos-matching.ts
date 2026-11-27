import {
  AvailabilityStatus,
  PilotStatus,
  RideStatus,
  SosAssignmentStatus,
  SosCooldownStatus,
} from '@prisma/client';
import { prisma } from '../../../config/database';
import { getSosConfig } from '../sos.config';
import type { SosRankedCandidate } from '../sos.types';

interface NearbyResponderRow {
  pilot_id: string;
  distance_m: number;
  latitude: number;
  longitude: number;
  recorded_at: Date;
  reliability_score: number;
  availability_status: AvailabilityStatus;
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function scoreEta(etaSeconds: number): number {
  // Prefer sub-10-minute arrivals; degrade toward 0 past 30 minutes.
  return clamp01(1 - etaSeconds / 1800) * 100;
}

function scoreDistance(distanceMeters: number, radiusMeters: number): number {
  return clamp01(1 - distanceMeters / Math.max(radiusMeters, 1)) * 100;
}

function scoreAvailability(status: AvailabilityStatus): number {
  if (status === AvailabilityStatus.ONLINE) return 100;
  if (status === AvailabilityStatus.BUSY) return 40;
  return 0;
}

function scoreQuality(reliability: number): number {
  return clamp01(reliability / 100) * 100;
}

/**
 * Hard-filter eligible SOS responders via PostGIS, then rank with configurable weights.
 * Score = 0.45E + 0.25D + 0.15A + 0.15Q (defaults; overridable via SosConfig).
 */
export async function findRankedSosResponders(input: {
  latitude: number;
  longitude: number;
  radiusMeters: number;
  excludePilotIds?: string[];
  limit?: number;
}): Promise<SosRankedCandidate[]> {
  const cfg = await getSosConfig();
  const staleBefore = new Date(Date.now() - cfg.staleLocationSeconds * 1000);
  const exclude = input.excludePilotIds ?? [];
  const limit = input.limit ?? 50;

  const rows = await prisma.$queryRaw<NearbyResponderRow[]>`
    SELECT
      pl.pilot_id,
      ST_Distance(
        pl.geom,
        ST_SetSRID(ST_MakePoint(${input.longitude}, ${input.latitude}), 4326)::geography
      ) AS distance_m,
      pl.latitude::float8 AS latitude,
      pl.longitude::float8 AS longitude,
      pl.recorded_at,
      COALESCE(srp.reliability_score, 50)::float8 AS reliability_score,
      pa.status AS availability_status
    FROM pilot_locations pl
    INNER JOIN pilots p ON p.id = pl.pilot_id
    INNER JOIN pilot_availability pa ON pa.pilot_id = pl.pilot_id
    INNER JOIN sos_responder_profiles srp
      ON srp.pilot_id = pl.pilot_id
      AND srp.opted_in = true
      AND srp.admin_disabled = false
      AND srp.paused_by_pilot = false
    WHERE p.status = 'ACTIVE'::"PilotStatus"
      AND pa.status IN ('ONLINE'::"AvailabilityStatus", 'BUSY'::"AvailabilityStatus")
      AND pl.recorded_at >= ${staleBefore}
      AND (pl.accuracy_m IS NULL OR pl.accuracy_m <= 100)
      AND ST_DWithin(
        pl.geom,
        ST_SetSRID(ST_MakePoint(${input.longitude}, ${input.latitude}), 4326)::geography,
        ${input.radiusMeters}
      )
    ORDER BY distance_m ASC
    LIMIT ${limit}
  `;

  const excludeSet = new Set(exclude);
  const filteredRows = rows.filter((r) => !excludeSet.has(r.pilot_id));
  if (!filteredRows.length) return [];

  const pilotIds = filteredRows.map((r) => r.pilot_id);

  const [activeAssignments, activeCooldowns, conflictingRides] = await Promise.all([
    prisma.sosResponderAssignment.findMany({
      where: {
        pilotId: { in: pilotIds },
        status: {
          in: [
            SosAssignmentStatus.ASSIGNED,
            SosAssignmentStatus.EN_ROUTE,
            SosAssignmentStatus.ARRIVED,
            SosAssignmentStatus.ASSISTANCE_ACTIVE,
          ],
        },
      },
      select: { pilotId: true },
    }),
    prisma.sosResponderCooldown.findMany({
      where: {
        pilotId: { in: pilotIds },
        status: SosCooldownStatus.ACTIVE,
        endsAt: { gt: new Date() },
      },
      select: { pilotId: true },
    }),
    prisma.ride.findMany({
      where: {
        pilotId: { in: pilotIds },
        status: {
          in: [
            RideStatus.ACCEPTED,
            RideStatus.ARRIVED,
            RideStatus.IN_PROGRESS,
          ],
        },
      },
      select: { pilotId: true },
    }),
  ]);

  const blocked = new Set<string>([
    ...activeAssignments.map((a) => a.pilotId),
    ...activeCooldowns.map((c) => c.pilotId),
    ...conflictingRides.map((r) => r.pilotId!).filter(Boolean),
  ]);

  const candidates: SosRankedCandidate[] = [];

  for (const row of filteredRows) {
    if (blocked.has(row.pilot_id)) continue;

    // Rough ETA: assume 25 km/h urban average when Routes API unavailable.
    const etaSeconds = Math.max(60, Math.round((row.distance_m / 1000 / 25) * 3600));
    const e = scoreEta(etaSeconds);
    const d = scoreDistance(row.distance_m, input.radiusMeters);
    const a = scoreAvailability(row.availability_status);
    const q = scoreQuality(Number(row.reliability_score));

    const score =
      cfg.weightEta * e +
      cfg.weightDistance * d +
      cfg.weightAvailability * a +
      cfg.weightQuality * q;

    candidates.push({
      pilotId: row.pilot_id,
      distanceMeters: row.distance_m,
      estimatedEtaSeconds: etaSeconds,
      score,
      scoreBreakdown: { eta: e, distance: d, availability: a, quality: q },
      latitude: row.latitude,
      longitude: row.longitude,
    });
  }

  return candidates.sort((x, y) => y.score - x.score);
}

import { ExperienceMode } from '@prisma/client';
import { env } from '../../config/env';
import { getMapsProvider } from '../../infrastructure/maps';
import { locationsService, type NearbyPilotRow } from '../locations/locations.service';
import type { SheFallbackPolicy } from '@prisma/client';
import { logger } from '../../config/logger';
import { prisma } from '../../config/database';
import { compatiblePilotCodesForRequest } from './vehicleCategoryCompatibility';
import {
  matchingRadiusMetersForMode,
  matchingWeightsForMode,
  rideIsSilverMode,
} from './silverDispatch';
import { ETA_SHORTLIST, rankByPickupEta } from './rankCandidates';

export interface MatchCandidate {
  pilotId: string;
  distanceM: number;
  etaSeconds: number;
  score: number;
  scoreBreakdown: {
    eta: number;
    distance: number;
    eligibility: number;
    availability: number;
    quality: number;
    freshness: number;
  };
  sheEligible: boolean;
  ratingAvg: number;
  latitude: number;
  longitude: number;
}

export class MatchingService {
  /**
   * Mandatory eligibility is a hard filter before ranking.
   * Standard/She: env MATCHING_WEIGHT_* (default 0.40E + 0.20D + …).
   * Silver: ETA-first weights (default 0.50E + 0.20D + 0.15A + 0.10Q + 0.05F).
   */
  async findCandidates(input: {
    pickup: { lat: number; lng: number };
    mode: ExperienceMode;
    sheRulesApply: boolean;
    sheFallbackPolicy: SheFallbackPolicy;
    vehicleCategoryId?: string;
    /** Override search radius (e.g. stepwise expansion). Capped by MATCH_MAX_RADIUS_METERS. */
    radiusMeters?: number;
  }): Promise<MatchCandidate[]> {
    const requireShe = input.sheRulesApply;
    const baseRadius = input.radiusMeters ?? matchingRadiusMetersForMode(input.mode);
    const radiusMeters = Math.min(baseRadius, env().MATCH_MAX_RADIUS_METERS);

    const vehicleCategoryIds = await this.resolveCompatibleCategoryIds(input.vehicleCategoryId);

    logger.info(
      {
        event: 'PILOT_SEARCH_STARTED',
        rideMode: input.mode,
        pickup: input.pickup,
        requireShe,
        silverMode: rideIsSilverMode(input.mode),
        radiusMeters,
        requestedVehicleCategoryId: input.vehicleCategoryId ?? null,
        compatibleVehicleCategoryIds: vehicleCategoryIds,
      },
      'Matching search started',
    );

    let nearby = await locationsService.findNearbyPilots({
      latitude: input.pickup.lat,
      longitude: input.pickup.lng,
      radiusMeters,
      requireSheEligible: requireShe,
      vehicleCategoryIds,
    });

    if (requireShe && nearby.length === 0) {
      nearby = await this.applySheFallback(input, nearby, vehicleCategoryIds);
    }

    if (nearby.length === 0) {
      logger.info(
        {
          event: 'ELIGIBLE_PILOTS_FOUND',
          rideMode: input.mode,
          requireShe,
          candidateCount: 0,
          eligibleCandidateCount: 0,
          requestedVehicleCategoryId: input.vehicleCategoryId ?? null,
          compatibleVehicleCategoryIds: vehicleCategoryIds,
        },
        'No eligible pilots nearby',
      );
      return [];
    }

    // Eligibility already applied as a hard SQL filter. Shortlist the closest
    // pilots, then rank those by traffic-aware pickup ETA.
    const shortlist = [...nearby]
      .sort((a, b) => Number(a.distance_m) - Number(b.distance_m))
      .slice(0, ETA_SHORTLIST);
    const scored = await this.scoreCandidates(shortlist, input.pickup, input.mode);
    const ranked = rankByPickupEta(scored);
    logger.info(
      {
        event: 'ELIGIBLE_PILOTS_FOUND',
        rideMode: input.mode,
        requireShe,
        silverMode: rideIsSilverMode(input.mode),
        candidateCount: nearby.length,
        eligibleCandidateCount: ranked.length,
        topPilotId: ranked[0]?.pilotId,
        topDistanceM: ranked[0]?.distanceM,
        topEtaSeconds: ranked[0]?.etaSeconds,
      },
      'Eligible pilots ranked',
    );
    return ranked;
  }

  /**
   * Expand a requested vehicle category UUID into the set of pilot vehicle
   * category UUIDs that may fulfill it (exact + CAB umbrella compatibility).
   */
  async resolveCompatibleCategoryIds(requestedCategoryId?: string): Promise<string[] | undefined> {
    if (!requestedCategoryId) return undefined;

    const requested = await prisma.vehicleCategory.findUnique({
      where: { id: requestedCategoryId },
      select: { id: true, code: true },
    });
    if (!requested) return [requestedCategoryId];

    const codes = compatiblePilotCodesForRequest(requested.code);
    const rows = await prisma.vehicleCategory.findMany({
      where: { code: { in: codes } },
      select: { id: true, code: true },
    });

    const ids = rows.map((r) => r.id);
    if (!ids.includes(requestedCategoryId)) ids.push(requestedCategoryId);
    return ids;
  }

  private async applySheFallback(
    input: {
      pickup: { lat: number; lng: number };
      sheFallbackPolicy: SheFallbackPolicy;
      vehicleCategoryId?: string;
    },
    current: NearbyPilotRow[],
    vehicleCategoryIds?: string[],
  ): Promise<NearbyPilotRow[]> {
    switch (input.sheFallbackPolicy) {
      case 'EXPAND_TO_STANDARD':
        // Production She Mode must never silently offer to male/ineligible pilots.
        logger.warn(
          {
            event: 'SHE_FALLBACK_BLOCKED',
            policy: 'EXPAND_TO_STANDARD',
            reason: 'She Mode hard filter forbids non-female fallback',
          },
          'She Mode fallback to standard pilots blocked',
        );
        return current;
      case 'WAIT_LONGER':
        logger.info(
          { event: 'SHE_FALLBACK_WAIT', policy: 'WAIT_LONGER' },
          'She Mode waiting for eligible female pilots',
        );
        return current;
      case 'FAIL_WITH_MESSAGE':
      default:
        logger.info(
          {
            event: 'NO_PILOT_FOUND',
            reason: 'NO_SHE_ELIGIBLE_PILOTS',
            policy: input.sheFallbackPolicy,
          },
          'No eligible She Mode pilots available nearby',
        );
        return [];
    }
  }

  private async scoreCandidates(
    nearby: NearbyPilotRow[],
    pickup: { lat: number; lng: number },
    mode: ExperienceMode,
  ): Promise<MatchCandidate[]> {
    const w = matchingWeightsForMode(mode);
    const staleSeconds = env().LOCATION_STALE_SECONDS;
    const now = Date.now();

    const maxDistance = Math.max(...nearby.map((n) => Number(n.distance_m)), 1);
    const maps = getMapsProvider();

    const candidates: MatchCandidate[] = [];

    for (const row of nearby) {
      const pilotPoint = {
        lat: Number(row.latitude),
        lng: Number(row.longitude),
      };
      let etaSeconds: number;
      try {
        // Prefer road/traffic-aware Routes API via the configured maps provider.
        const route = await maps.getRoute(pickup, pilotPoint);
        etaSeconds = route.durationSeconds;
      } catch (error) {
        if (!env().MATCHING_ALLOW_HAVERSINE_ETA_FALLBACK) {
          logger.warn(
            {
              event: 'MATCHING_ETA_SKIPPED',
              pilotId: row.pilot_id,
              err: error instanceof Error ? error.message : String(error),
            },
            'Maps route failed; haversine ETA fallback disabled',
          );
          continue;
        }
        // Configurable fallback so a Maps blip does not empty the candidate set.
        const distanceM = Number(row.distance_m);
        etaSeconds = Math.max(60, Math.round((distanceM / 1000 / 25) * 3600));
        logger.warn(
          {
            event: 'MATCHING_ETA_FALLBACK',
            pilotId: row.pilot_id,
            distanceM,
            etaSeconds,
            err: error instanceof Error ? error.message : String(error),
          },
          'Maps route failed; using haversine ETA fallback',
        );
      }
      const maxEta = 1800; // 30 min cap for normalization

      const E = 1 - Math.min(etaSeconds, maxEta) / maxEta;
      const D = 1 - Number(row.distance_m) / maxDistance;
      // Eligibility is a hard filter upstream — never a soft ranking term.
      const R = 1;
      const A = 1; // already filtered to online + free
      const Q = Math.min(Number(row.rating_avg) / 5, 1);
      const ageSec = Math.max(
        0,
        Math.round((now - new Date(row.recorded_at).getTime()) / 1000),
      );
      const F = 1 - Math.min(ageSec, staleSeconds) / Math.max(staleSeconds, 1);

      const score =
        w.eta * E +
        w.distance * D +
        w.eligibility * R +
        w.availability * A +
        w.quality * Q +
        w.freshness * F;

      candidates.push({
        pilotId: row.pilot_id,
        distanceM: Number(row.distance_m),
        etaSeconds,
        score: Number(score.toFixed(4)),
        scoreBreakdown: {
          eta: Number(E.toFixed(4)),
          distance: Number(D.toFixed(4)),
          eligibility: R,
          availability: A,
          quality: Number(Q.toFixed(4)),
          freshness: Number(F.toFixed(4)),
        },
        sheEligible: row.she_eligible,
        ratingAvg: Number(row.rating_avg),
        latitude: Number(row.latitude),
        longitude: Number(row.longitude),
      });
    }

    return candidates;
  }
}

export const matchingService = new MatchingService();

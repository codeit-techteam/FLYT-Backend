import { ExperienceMode, Prisma, type PricingConfiguration } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import { prisma } from '../../config/database';
import { env } from '../../config/env';
import { AppError } from '../../common/errors/AppError';
import { percentOf, roundMoney, toDecimal } from '../../common/utils/money';
import { getMapsProvider } from '../../infrastructure/maps';
import { mapsService } from '../maps/services/maps.service';
import { modesService } from '../modes/modes.service';
import type { StoredRidePassenger } from '../modes/rideSubject';
import { surgePricingService } from './services/surge-pricing.service';
import type { SurgeEligibilityResult } from './surge.types';

export interface FareCalculationInput {
  customerId: string;
  serviceCategoryId: string;
  pickup: { lat: number; lng: number; address?: string };
  drop: { lat: number; lng: number; address?: string };
  mode?: ExperienceMode;
  /** Passenger this fare is for. Self ignores client DOB and uses the customer profile. */
  passenger?: StoredRidePassenger | null;
  waitingMinutes?: number;
  extras?: number;
  idempotencyKey?: string;
}

export interface RateCardInput {
  customerId: string;
  pickup: { lat: number; lng: number; address?: string };
  drop: { lat: number; lng: number; address?: string };
  mode?: ExperienceMode;
  /** Passenger this fare is for. Self ignores client DOB and uses the customer profile. */
  passenger?: StoredRidePassenger | null;
  /** Optional subset of service category codes; defaults to every priced active category. */
  serviceCategoryCodes?: string[];
}

export interface FareBreakdownResult {
  baseFare: number;
  distanceCharge: number;
  timeCharge: number;
  waitingCharge: number;
  extras: number;
  /** Pre-surge charge sum (surgeable components). */
  normalFare: number;
  surgeMultiplier: number;
  surgeAdjustment: number;
  discountAmount: number;
  discountReason: string | null;
  subtotal: number;
  total: number;
  minimumFareApplied: boolean;
  distanceKm: number;
  durationMinutes: number;
  currency: string;
  commissionPercent: number;
  zeroSurgeApplied?: boolean;
  /** Server-authoritative surge metadata (never accept client multipliers). */
  surge?: {
    eligible: boolean;
    status: string;
    reason: string;
    demandPressure: number;
    policyId: string | null;
    policyVersion: number | null;
    source: string;
    degraded: boolean;
    h3CellId: string | null;
    calculatedAt: string;
  };
}

export interface RateCardOption {
  quoteId: string;
  expiresAt: Date;
  serviceCategoryId: string;
  serviceCategoryCode: string;
  serviceCategoryName: string;
  vehicleCategoryCode: string;
  capacity: number;
  etaMinutes: number;
  tripMinutes: number;
  distanceKm: number;
  mode: ExperienceMode;
  breakdown: FareBreakdownResult;
}

export interface RateCardResult {
  mode: ExperienceMode;
  sheRulesApply: boolean;
  silverDiscountEligible: boolean;
  distanceKm: number;
  durationMinutes: number;
  options: RateCardOption[];
}

export class PricingService {
  async quote(input: FareCalculationInput): Promise<{
    quoteId: string;
    expiresAt: Date;
    breakdown: FareBreakdownResult;
    mode: ExperienceMode;
  }> {
    if (input.idempotencyKey) {
      const existing = await prisma.fareQuote.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
        include: { breakdown: true },
      });
      if (existing?.breakdown) {
        return {
          quoteId: existing.id,
          expiresAt: existing.expiresAt,
          mode: existing.mode,
          breakdown: this.mapBreakdown(existing.breakdown, existing),
        };
      }
    }

    mapsService.assertPickup(input.pickup.lat, input.pickup.lng);
    const eligibility = await modesService.resolveRideMode(input.customerId, input.mode, input.passenger);
    const pricing = await this.getActivePricing(input.serviceCategoryId);
    const route = await getMapsProvider().getRoute(input.pickup, input.drop);

    const distanceKm = route.distanceMeters / 1000;
    const durationMinutes = route.durationSeconds / 60;
    const surge = await this.resolveSurge({
      pickup: input.pickup,
      categoryId: input.serviceCategoryId,
      zoneId: pricing.zoneId,
      forceZeroSurge: eligibility.sheRulesApply,
    });

    const breakdown = this.calculate({
      pricing,
      distanceKm,
      durationMinutes,
      waitingMinutes: input.waitingMinutes ?? 0,
      extras: input.extras ?? 0,
      silverEligible: eligibility.silverDiscountEligible,
      surgeMultiplier: surge.appliedMultiplier,
      zeroSurgeApplied: Boolean(surge.zeroSurgeForced && surge.proposedMultiplier > 1),
      surgeMeta: surge,
    });

    const quote = await this.persistQuote({
      customerId: input.customerId,
      serviceCategoryId: input.serviceCategoryId,
      mode: eligibility.effectiveMode,
      pickup: input.pickup,
      drop: input.drop,
      distanceKm,
      durationMinutes,
      breakdown,
      currency: pricing.currency,
      idempotencyKey: input.idempotencyKey,
      surge,
      passenger: eligibility.passenger,
    });

    return {
      quoteId: quote.id,
      expiresAt: quote.expiresAt,
      mode: eligibility.effectiveMode,
      breakdown: { ...breakdown, commissionPercent: Number(pricing.commissionPercent) },
    };
  }

  /**
   * Production rate card: one route + mode resolution, then a bookable quote per
   * active service category that has pricing (Uber/Rapido-style Choose a ride).
   */
  async quoteRateCard(input: RateCardInput): Promise<RateCardResult> {
    mapsService.assertPickup(input.pickup.lat, input.pickup.lng);
    const eligibility = await modesService.resolveRideModeForBrowse(
      input.customerId,
      input.mode,
      input.passenger,
    );
    const route = await getMapsProvider().getRoute(input.pickup, input.drop);
    const distanceKm = route.distanceMeters / 1000;
    const durationMinutes = route.durationSeconds / 60;

    const categories = await prisma.serviceCategory.findMany({
      where: {
        isActive: true,
        ...(input.serviceCategoryCodes?.length
          ? { code: { in: input.serviceCategoryCodes } }
          : {}),
      },
      include: {
        vehicleCategory: true,
        pricingConfigs: {
          where: {
            isActive: true,
            effectiveFrom: { lte: new Date() },
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: new Date() } }],
          },
          orderBy: { effectiveFrom: 'desc' },
          take: 1,
        },
      },
      orderBy: { name: 'asc' },
    });

    const priced = categories.filter((c) => c.pricingConfigs[0]);
    if (!priced.length) {
      throw AppError.notFound('No active fare options for this route');
    }

    const quoteTtlMs = (env().FARE_QUOTE_TTL_SECONDS ?? 300) * 1000;
    const expiresAt = new Date(Date.now() + quoteTtlMs);
    const options: RateCardOption[] = [];

    for (const category of priced) {
      const pricing = category.pricingConfigs[0]!;
      const surge = await this.resolveSurge({
        pickup: input.pickup,
        categoryId: category.id,
        zoneId: pricing.zoneId,
        forceZeroSurge: eligibility.sheRulesApply,
      });
      const breakdown = this.calculate({
        pricing,
        distanceKm,
        durationMinutes,
        waitingMinutes: 0,
        extras: 0,
        silverEligible: eligibility.silverDiscountEligible,
        surgeMultiplier: surge.appliedMultiplier,
        zeroSurgeApplied: Boolean(surge.zeroSurgeForced && surge.proposedMultiplier > 1),
        surgeMeta: surge,
      });

      const quote = await this.persistQuote({
        customerId: input.customerId,
        serviceCategoryId: category.id,
        mode: eligibility.effectiveMode,
        pickup: input.pickup,
        drop: input.drop,
        distanceKm,
        durationMinutes,
        breakdown,
        currency: pricing.currency,
        expiresAt,
        surge,
        passenger: eligibility.passenger,
      });

      const tripMinutes = Math.max(4, Math.round(durationMinutes));
      const etaMinutes = Math.max(2, Math.round(durationMinutes * 0.22));

      options.push({
        quoteId: quote.id,
        expiresAt: quote.expiresAt,
        serviceCategoryId: category.id,
        serviceCategoryCode: category.code,
        serviceCategoryName: category.name,
        vehicleCategoryCode: category.vehicleCategory.code,
        capacity: category.vehicleCategory.capacity,
        etaMinutes,
        tripMinutes,
        distanceKm: Number(distanceKm.toFixed(1)),
        mode: eligibility.effectiveMode,
        breakdown: { ...breakdown, commissionPercent: Number(pricing.commissionPercent) },
      });
    }

    // Stable product order: Auto → Bike → Mini → Sedan → SUV → everything else
    const order = [
      'AUTO_STANDARD',
      'BIKE_STANDARD',
      'CAB_MINI',
      'CAB_STANDARD',
      'CAB_SEDAN',
      'CAB_SUV',
    ];
    options.sort((a, b) => {
      const ai = order.indexOf(a.serviceCategoryCode);
      const bi = order.indexOf(b.serviceCategoryCode);
      return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
    });

    return {
      mode: eligibility.effectiveMode,
      sheRulesApply: eligibility.sheRulesApply,
      silverDiscountEligible: eligibility.silverDiscountEligible,
      distanceKm: Number(distanceKm.toFixed(3)),
      durationMinutes: Number(durationMinutes.toFixed(2)),
      options,
    };
  }

  private async persistQuote(input: {
    customerId: string;
    serviceCategoryId: string;
    mode: ExperienceMode;
    pickup: { lat: number; lng: number };
    drop: { lat: number; lng: number };
    distanceKm: number;
    durationMinutes: number;
    breakdown: FareBreakdownResult;
    currency: string;
    idempotencyKey?: string;
    expiresAt?: Date;
    surge?: SurgeEligibilityResult;
    passenger?: StoredRidePassenger | null;
  }) {
    const ttlMs = (env().FARE_QUOTE_TTL_SECONDS ?? 300) * 1000;
    const expiresAt = input.expiresAt ?? new Date(Date.now() + ttlMs);
    return prisma.fareQuote.create({
      data: {
        customerId: input.customerId,
        serviceCategoryId: input.serviceCategoryId,
        mode: input.mode,
        status: 'ACTIVE',
        pickupLat: input.pickup.lat,
        pickupLng: input.pickup.lng,
        dropLat: input.drop.lat,
        dropLng: input.drop.lng,
        h3CellId: input.surge?.h3CellId,
        distanceKm: input.distanceKm,
        durationMinutes: input.durationMinutes,
        currency: input.currency,
        estimatedFare: input.breakdown.total,
        surgePolicyId: input.surge?.pricingPolicyId,
        surgePolicyVersion: input.surge?.pricingPolicyVersion,
        demandSnapshotAt: input.surge?.calculatedAt,
        expiresAt,
        idempotencyKey: input.idempotencyKey,
        ...(input.passenger
          ? { passenger: JSON.parse(JSON.stringify(input.passenger)) as Prisma.InputJsonValue }
          : {}),
        breakdown: {
          create: {
            baseFare: input.breakdown.baseFare,
            distanceCharge: input.breakdown.distanceCharge,
            timeCharge: input.breakdown.timeCharge,
            waitingCharge: input.breakdown.waitingCharge,
            extras: input.breakdown.extras,
            surgeMultiplier: input.breakdown.surgeMultiplier,
            surgeAdjustment: input.breakdown.surgeAdjustment,
            discountAmount: input.breakdown.discountAmount,
            discountReason: input.breakdown.discountReason,
            subtotal: input.breakdown.subtotal,
            total: input.breakdown.total,
            minimumFareApplied: input.breakdown.minimumFareApplied,
          },
        },
      },
    });
  }

  /**
   * Fare formula (approved order):
   * 1) normalFare = surgeable components sum
   * 2) surge-adjusted subtotal = normalFare × multiplier (when > 1)
   * 3) Silver discount on subtotal (when eligible)
   * 4) minimum fare clamp
   *
   * Never apply surge twice — booking confirmation consumes the locked quote.
   */
  calculate(input: {
    pricing: PricingConfiguration;
    distanceKm: number;
    durationMinutes: number;
    waitingMinutes: number;
    extras: number;
    silverEligible: boolean;
    surgeMultiplier: number;
    zeroSurgeApplied?: boolean;
    surgeMeta?: SurgeEligibilityResult;
  }): FareBreakdownResult {
    const baseFare = toDecimal(input.pricing.baseFare);
    const distanceCharge = roundMoney(toDecimal(input.pricing.perKmRate).mul(input.distanceKm));
    const timeCharge = roundMoney(toDecimal(input.pricing.perMinuteRate).mul(input.durationMinutes));
    const waitingCharge = roundMoney(
      toDecimal(input.pricing.waitingPerMinute).mul(input.waitingMinutes),
    );
    const extras = roundMoney(input.extras);

    const normalFare = roundMoney(
      baseFare.add(distanceCharge).add(timeCharge).add(waitingCharge).add(extras),
    );

    const surgeMultiplier = input.surgeMultiplier;
    let subtotal = normalFare;
    if (surgeMultiplier > 1) {
      subtotal = roundMoney(normalFare.mul(surgeMultiplier));
    }
    const surgeAdjustment = roundMoney(subtotal.sub(normalFare));

    let discountAmount = new Decimal(0);
    let discountReason: string | null = null;

    if (input.silverEligible) {
      discountAmount = percentOf(subtotal, env().SILVER_DISCOUNT_PERCENT);
      discountReason = `SILVER_${env().SILVER_DISCOUNT_PERCENT}_PERCENT`;
    }

    let total = roundMoney(subtotal.sub(discountAmount));
    let minimumFareApplied = false;
    const minimumFare = toDecimal(input.pricing.minimumFare);

    if (total.lessThan(minimumFare)) {
      total = minimumFare;
      minimumFareApplied = true;
    }

    return {
      baseFare: Number(baseFare),
      distanceCharge: Number(distanceCharge),
      timeCharge: Number(timeCharge),
      waitingCharge: Number(waitingCharge),
      extras: Number(extras),
      normalFare: Number(normalFare),
      surgeMultiplier,
      surgeAdjustment: Number(surgeAdjustment),
      discountAmount: Number(discountAmount),
      discountReason,
      subtotal: Number(subtotal),
      total: Number(total),
      minimumFareApplied,
      distanceKm: Number(input.distanceKm.toFixed(3)),
      durationMinutes: Number(input.durationMinutes.toFixed(2)),
      currency: input.pricing.currency,
      commissionPercent: Number(input.pricing.commissionPercent),
      zeroSurgeApplied: Boolean(input.zeroSurgeApplied),
      surge: input.surgeMeta
        ? {
            eligible: input.surgeMeta.surgeEligible,
            status: input.surgeMeta.eligibilityStatus,
            reason: input.surgeMeta.eligibilityReason,
            demandPressure: input.surgeMeta.demandPressure,
            policyId: input.surgeMeta.pricingPolicyId,
            policyVersion: input.surgeMeta.pricingPolicyVersion,
            source: input.surgeMeta.multiplierSource,
            degraded: input.surgeMeta.degraded,
            h3CellId: input.surgeMeta.h3CellId,
            calculatedAt: input.surgeMeta.calculatedAt.toISOString(),
          }
        : undefined,
    };
  }

  async getActivePricing(serviceCategoryId: string): Promise<PricingConfiguration> {
    const now = new Date();
    const pricing = await prisma.pricingConfiguration.findFirst({
      where: {
        serviceCategoryId,
        isActive: true,
        effectiveFrom: { lte: now },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
      },
      orderBy: { effectiveFrom: 'desc' },
    });

    if (!pricing) {
      throw AppError.notFound('No active pricing configuration for this service category');
    }

    return pricing;
  }

  /**
   * Server-authoritative surge resolution. Never trusts a client-supplied multiplier.
   * Combines demand-based SurgePricingPolicy with optional manual zone overrides.
   */
  private async resolveSurge(input: {
    pickup: { lat: number; lng: number };
    categoryId: string;
    zoneId: string | null;
    forceZeroSurge: boolean;
  }): Promise<SurgeEligibilityResult> {
    return surgePricingService.resolve({
      pickup: input.pickup,
      categoryId: input.categoryId,
      zoneId: input.zoneId,
      forceZeroSurge: input.forceZeroSurge,
    });
  }

  private mapBreakdown(
    breakdown: {
      baseFare: Decimal;
      distanceCharge: Decimal;
      timeCharge: Decimal;
      waitingCharge: Decimal;
      extras: Decimal;
      surgeMultiplier: Decimal;
      surgeAdjustment: Decimal;
      discountAmount: Decimal;
      discountReason: string | null;
      subtotal: Decimal;
      total: Decimal;
      minimumFareApplied: boolean;
    },
    quote: { distanceKm: Decimal; durationMinutes: Decimal; currency: string },
  ): FareBreakdownResult {
    const normalFare = roundMoney(
      toDecimal(breakdown.baseFare)
        .add(breakdown.distanceCharge)
        .add(breakdown.timeCharge)
        .add(breakdown.waitingCharge)
        .add(breakdown.extras),
    );
    return {
      baseFare: Number(breakdown.baseFare),
      distanceCharge: Number(breakdown.distanceCharge),
      timeCharge: Number(breakdown.timeCharge),
      waitingCharge: Number(breakdown.waitingCharge),
      extras: Number(breakdown.extras),
      normalFare: Number(normalFare),
      surgeMultiplier: Number(breakdown.surgeMultiplier),
      surgeAdjustment: Number(breakdown.surgeAdjustment),
      discountAmount: Number(breakdown.discountAmount),
      discountReason: breakdown.discountReason,
      subtotal: Number(breakdown.subtotal),
      total: Number(breakdown.total),
      minimumFareApplied: breakdown.minimumFareApplied,
      distanceKm: Number(breakdown.distanceCharge ? quote.distanceKm : 0),
      durationMinutes: Number(quote.durationMinutes),
      currency: quote.currency,
      commissionPercent: env().DEFAULT_COMMISSION_PERCENT,
    };
  }
}

export const pricingService = new PricingService();

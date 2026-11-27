import { ExperienceMode, Prisma, TimingPreference, type PricingConfiguration } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import { prisma } from '../../config/database';
import { env } from '../../config/env';
import { AppError } from '../../common/errors/AppError';
import { percentOf, roundMoney, toDecimal } from '../../common/utils/money';
import { getMapsProvider } from '../../infrastructure/maps';
import { mapsService } from '../maps/services/maps.service';
import { modesService } from '../modes/modes.service';
import type { StoredRidePassenger } from '../modes/rideSubject';
import {
  assertResolvedScheduleTiming,
  assertSchedulingEnabled,
  schedulePolicy,
} from '../scheduling/scheduling.policy';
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
  /** When set, quote is for a scheduled (future) pickup. */
  scheduledPickupAt?: Date | string;
  timingPreference?: TimingPreference | 'DEPART' | 'ARRIVE';
  /** ARRIVE mode: customer-selected desired arrival instant. */
  desiredArrivalAt?: Date | string;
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
  scheduledPickupAt?: Date | string;
  timingPreference?: TimingPreference | 'DEPART' | 'ARRIVE';
  desiredArrivalAt?: Date | string;
}

export interface FareBreakdownResult {
  baseFare: number;
  distanceCharge: number;
  timeCharge: number;
  waitingCharge: number;
  bookingFee: number;
  nightSurcharge: number;
  airportSurcharge: number;
  extras: number;
  /** Pre-surge charge sum (surgeable components). */
  normalFare: number;
  surgeMultiplier: number;
  surgeAdjustment: number;
  discountAmount: number;
  discountReason: string | null;
  taxAmount: number;
  subtotal: number;
  total: number;
  minimumFareApplied: boolean;
  distanceKm: number;
  durationMinutes: number;
  currency: string;
  commissionPercent: number;
  pricingConfigurationId?: string;
  pricingConfigurationVersion?: number;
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
  /** Present when quoting a scheduled ride. */
  scheduled?: {
    pickupAt: string;
    dropoffAt: string;
    timingPreference: 'DEPART' | 'ARRIVE';
    arrivalBufferMinutes: number;
    trafficMayChange: boolean;
  };
}

export class PricingService {
  async quote(input: FareCalculationInput): Promise<{
    quoteId: string;
    expiresAt: Date;
    breakdown: FareBreakdownResult;
    mode: ExperienceMode;
    scheduled?: RateCardResult['scheduled'];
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
          scheduled: existing.scheduledPickupAt
            ? {
                pickupAt: existing.scheduledPickupAt.toISOString(),
                dropoffAt: new Date(
                  existing.scheduledPickupAt.getTime() + Number(existing.durationMinutes) * 60_000,
                ).toISOString(),
                timingPreference: (existing.timingPreference ?? 'DEPART') as 'DEPART' | 'ARRIVE',
                arrivalBufferMinutes: existing.arrivalBufferMinutes ?? schedulePolicy().arrivalBufferMinutes,
                trafficMayChange: true,
              }
            : undefined,
        };
      }
    }

    await mapsService.assertPickup(input.pickup.lat, input.pickup.lng);
    const schedule = this.resolveScheduleFields(input);
    const eligibility = await modesService.resolveRideMode(input.customerId, input.mode, input.passenger);
    const cityId = await this.resolveCityId(input.pickup);
    const pricing = await this.getActivePricing(input.serviceCategoryId, {
      cityId,
      zoneId: undefined,
    });

    // First pass: DEPART uses traffic at pickup; ARRIVE needs a baseline duration first.
    let route = await getMapsProvider().getRoute(input.pickup, input.drop, {
      departureTime: schedule?.preference === 'DEPART' ? schedule.pickupAt : undefined,
    });

    let distanceKm = route.distanceMeters / 1000;
    let durationMinutes = route.durationSeconds / 60;

    // Re-resolve Arrive timing now that we have a real duration.
    let finalized = schedule
      ? this.finalizeScheduleTiming(input, durationMinutes)
      : null;

    // ARRIVE: re-query Routes API with the computed departure so traffic is for the right window.
    if (finalized?.preference === 'ARRIVE') {
      route = await getMapsProvider().getRoute(input.pickup, input.drop, {
        departureTime: finalized.pickupAt,
      });
      distanceKm = route.distanceMeters / 1000;
      durationMinutes = route.durationSeconds / 60;
      finalized = this.finalizeScheduleTiming(input, durationMinutes);
    }

    const at = finalized?.pickupAt ?? new Date();
    const [surge, applyAirportSurcharge, timezone] = await Promise.all([
      this.resolveSurge({
        pickup: input.pickup,
        categoryId: input.serviceCategoryId,
        zoneId: pricing.zoneId,
        forceZeroSurge: eligibility.sheRulesApply,
      }),
      this.shouldApplyAirportSurcharge(pricing, input.pickup, input.drop, cityId),
      this.resolveTimezone(pricing.cityId ?? cityId),
    ]);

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
      at,
      timezone,
      applyAirportSurcharge,
    });

    const quoteTtlSeconds = finalized
      ? schedulePolicy().quoteTtlSeconds
      : env().FARE_QUOTE_TTL_SECONDS;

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
      pricingConfigurationId: pricing.id,
      pricingConfigurationVersion: pricing.version,
      idempotencyKey: input.idempotencyKey,
      expiresAt: new Date(Date.now() + quoteTtlSeconds * 1000),
      surge,
      passenger: eligibility.passenger,
      scheduledPickupAt: finalized?.pickupAt,
      timingPreference: finalized?.preference,
      arrivalBufferMinutes: finalized?.arrivalBufferMinutes,
    });

    return {
      quoteId: quote.id,
      expiresAt: quote.expiresAt,
      mode: eligibility.effectiveMode,
      breakdown: {
        ...breakdown,
        commissionPercent: Number(pricing.commissionPercent),
        pricingConfigurationId: pricing.id,
        pricingConfigurationVersion: pricing.version,
      },
      scheduled: finalized
        ? {
            pickupAt: finalized.pickupAt.toISOString(),
            dropoffAt: finalized.dropoffAt.toISOString(),
            timingPreference: finalized.preference,
            arrivalBufferMinutes: finalized.arrivalBufferMinutes,
            trafficMayChange: true,
          }
        : undefined,
    };
  }

  /**
   * Production rate card: one route + mode resolution, then a bookable quote per
   * active service category that has pricing (Uber/Rapido-style Choose a ride).
   */
  async quoteRateCard(input: RateCardInput): Promise<RateCardResult> {
    await mapsService.assertPickup(input.pickup.lat, input.pickup.lng);
    const scheduleHint = this.resolveScheduleFields(input);
    const eligibility = await modesService.resolveRideModeForBrowse(
      input.customerId,
      input.mode,
      input.passenger,
    );
    let route = await getMapsProvider().getRoute(input.pickup, input.drop, {
      departureTime: scheduleHint?.preference === 'DEPART' ? scheduleHint.pickupAt : undefined,
    });
    let distanceKm = route.distanceMeters / 1000;
    let durationMinutes = route.durationSeconds / 60;
    let finalized = scheduleHint
      ? this.finalizeScheduleTiming(input, durationMinutes)
      : null;

    if (finalized?.preference === 'ARRIVE') {
      route = await getMapsProvider().getRoute(input.pickup, input.drop, {
        departureTime: finalized.pickupAt,
      });
      distanceKm = route.distanceMeters / 1000;
      durationMinutes = route.durationSeconds / 60;
      finalized = this.finalizeScheduleTiming(input, durationMinutes);
    }

    const cityId = await this.resolveCityId(input.pickup);
    const at = finalized?.pickupAt ?? new Date();
    const timezone = await this.resolveTimezone(cityId);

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
            AND: [
              {
                OR: [
                  ...(cityId ? [{ cityId }, { cityId: null }] : [{ cityId: null }]),
                ],
              },
            ],
          },
          orderBy: [{ cityId: 'desc' }, { zoneId: 'desc' }, { effectiveFrom: 'desc' }],
          take: 1,
        },
      },
      orderBy: { name: 'asc' },
    });

    const priced = categories.filter((c) => c.pricingConfigs[0]);
    if (!priced.length) {
      throw AppError.notFound('No active fare options for this route');
    }

    const quoteTtlMs =
      (finalized ? schedulePolicy().quoteTtlSeconds : env().FARE_QUOTE_TTL_SECONDS ?? 300) * 1000;
    const expiresAt = new Date(Date.now() + quoteTtlMs);
    const options: RateCardOption[] = [];

    for (const category of priced) {
      const pricing = category.pricingConfigs[0]!;
      const [surge, applyAirportSurcharge] = await Promise.all([
        this.resolveSurge({
          pickup: input.pickup,
          categoryId: category.id,
          zoneId: pricing.zoneId,
          forceZeroSurge: eligibility.sheRulesApply,
        }),
        this.shouldApplyAirportSurcharge(pricing, input.pickup, input.drop, cityId),
      ]);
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
        at,
        timezone,
        applyAirportSurcharge,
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
        pricingConfigurationId: pricing.id,
        pricingConfigurationVersion: pricing.version,
        expiresAt,
        surge,
        passenger: eligibility.passenger,
        scheduledPickupAt: finalized?.pickupAt,
        timingPreference: finalized?.preference,
        arrivalBufferMinutes: finalized?.arrivalBufferMinutes,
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
      scheduled: finalized
        ? {
            pickupAt: finalized.pickupAt.toISOString(),
            dropoffAt: finalized.dropoffAt.toISOString(),
            timingPreference: finalized.preference,
            arrivalBufferMinutes: finalized.arrivalBufferMinutes,
            trafficMayChange: true,
          }
        : undefined,
    };
  }

  /** Detect whether the request is for a scheduled quote and parse tentative pickup. */
  private resolveScheduleFields(input: {
    scheduledPickupAt?: Date | string;
    timingPreference?: TimingPreference | 'DEPART' | 'ARRIVE';
    desiredArrivalAt?: Date | string;
  }): { pickupAt: Date; preference: 'DEPART' | 'ARRIVE' } | null {
    const preference = (input.timingPreference ??
      (input.desiredArrivalAt ? 'ARRIVE' : input.scheduledPickupAt ? 'DEPART' : null)) as
      | 'DEPART'
      | 'ARRIVE'
      | null;
    if (!preference && !input.scheduledPickupAt && !input.desiredArrivalAt) return null;
    assertSchedulingEnabled();
    if (preference === 'ARRIVE') {
      const arrival = this.parseInstant(input.desiredArrivalAt ?? input.scheduledPickupAt);
      if (!arrival) {
        throw AppError.badRequest('desiredArrivalAt is required for Arrive timing', {
          code: 'SCHEDULE_INVALID',
        });
      }
      return { pickupAt: arrival, preference: 'ARRIVE' };
    }
    const pickup = this.parseInstant(input.scheduledPickupAt);
    if (!pickup) {
      throw AppError.badRequest('scheduledPickupAt is required for Depart timing', {
        code: 'SCHEDULE_INVALID',
      });
    }
    return { pickupAt: pickup, preference: 'DEPART' };
  }

  private finalizeScheduleTiming(
    input: {
      scheduledPickupAt?: Date | string;
      timingPreference?: TimingPreference | 'DEPART' | 'ARRIVE';
      desiredArrivalAt?: Date | string;
    },
    durationMinutes: number,
  ): {
    pickupAt: Date;
    dropoffAt: Date;
    preference: 'DEPART' | 'ARRIVE';
    arrivalBufferMinutes: number;
  } {
    const hint = this.resolveScheduleFields(input);
    if (!hint) {
      throw AppError.badRequest('Missing schedule timing', { code: 'SCHEDULE_INVALID' });
    }
    const selectedAt =
      hint.preference === 'ARRIVE'
        ? this.parseInstant(input.desiredArrivalAt ?? input.scheduledPickupAt)!
        : this.parseInstant(input.scheduledPickupAt)!;
    const resolved = assertResolvedScheduleTiming({
      preference: hint.preference,
      selectedAt,
      durationMinutes,
    });
    return {
      pickupAt: resolved.pickupAt,
      dropoffAt: resolved.dropoffAt,
      preference: hint.preference,
      arrivalBufferMinutes: resolved.arrivalBufferMinutes,
    };
  }

  private parseInstant(value?: Date | string | null): Date | null {
    if (!value) return null;
    const d = value instanceof Date ? value : new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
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
    pricingConfigurationId?: string;
    pricingConfigurationVersion?: number;
    idempotencyKey?: string;
    expiresAt?: Date;
    surge?: SurgeEligibilityResult;
    passenger?: StoredRidePassenger | null;
    scheduledPickupAt?: Date;
    timingPreference?: 'DEPART' | 'ARRIVE';
    arrivalBufferMinutes?: number;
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
        pricingConfigurationId: input.pricingConfigurationId,
        pricingConfigurationVersion: input.pricingConfigurationVersion,
        surgePolicyId: input.surge?.pricingPolicyId,
        surgePolicyVersion: input.surge?.pricingPolicyVersion,
        demandSnapshotAt: input.surge?.calculatedAt,
        scheduledPickupAt: input.scheduledPickupAt,
        timingPreference: input.timingPreference,
        arrivalBufferMinutes: input.arrivalBufferMinutes,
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
            bookingFee: input.breakdown.bookingFee,
            nightSurcharge: input.breakdown.nightSurcharge,
            airportSurcharge: input.breakdown.airportSurcharge,
            extras: input.breakdown.extras,
            surgeMultiplier: input.breakdown.surgeMultiplier,
            surgeAdjustment: input.breakdown.surgeAdjustment,
            discountAmount: input.breakdown.discountAmount,
            discountReason: input.breakdown.discountReason,
            taxAmount: input.breakdown.taxAmount,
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
   * 1) billableWaiting = max(0, waiting − freeWaiting) × waitingPerMinute
   * 2) night/airport surcharges when applicable
   * 3) normalFare = base + distance + time + waiting + bookingFee + night + airport + extras
   * 4) subtotal = normalFare × surge (when > 1)
   * 5) Silver discount on subtotal
   * 6) tax on post-discount amount
   * 7) minimum fare clamp on (post-discount + tax)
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
    at?: Date;
    timezone?: string;
    applyAirportSurcharge?: boolean;
  }): FareBreakdownResult {
    const baseFare = toDecimal(input.pricing.baseFare);
    const distanceCharge = roundMoney(toDecimal(input.pricing.perKmRate).mul(input.distanceKm));
    const timeCharge = roundMoney(toDecimal(input.pricing.perMinuteRate).mul(input.durationMinutes));
    const freeWaiting = Math.max(0, Number(input.pricing.freeWaitingMinutes ?? 0));
    const billableWaitingMinutes = Math.max(0, input.waitingMinutes - freeWaiting);
    const waitingCharge = roundMoney(
      toDecimal(input.pricing.waitingPerMinute).mul(billableWaitingMinutes),
    );
    const bookingFee = roundMoney(toDecimal(input.pricing.bookingFee ?? 0));
    const extras = roundMoney(input.extras);

    let nightSurcharge = new Decimal(0);
    const nightPercent = Number(input.pricing.nightSurchargePercent ?? 0);
    if (
      nightPercent > 0 &&
      this.isWithinNightWindow(
        input.at ?? new Date(),
        input.timezone ?? 'Asia/Kolkata',
        input.pricing.nightStartMinute,
        input.pricing.nightEndMinute,
      )
    ) {
      nightSurcharge = roundMoney(
        percentOf(baseFare.add(distanceCharge).add(timeCharge), nightPercent),
      );
    }

    const airportSurcharge =
      input.applyAirportSurcharge && Number(input.pricing.airportSurcharge ?? 0) > 0
        ? roundMoney(toDecimal(input.pricing.airportSurcharge))
        : new Decimal(0);

    const normalFare = roundMoney(
      baseFare
        .add(distanceCharge)
        .add(timeCharge)
        .add(waitingCharge)
        .add(bookingFee)
        .add(nightSurcharge)
        .add(airportSurcharge)
        .add(extras),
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

    const afterDiscount = roundMoney(subtotal.sub(discountAmount));
    const taxPercent = Number(input.pricing.taxPercent ?? 0);
    const taxAmount =
      taxPercent > 0 ? roundMoney(percentOf(afterDiscount, taxPercent)) : new Decimal(0);

    let total = roundMoney(afterDiscount.add(taxAmount));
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
      bookingFee: Number(bookingFee),
      nightSurcharge: Number(nightSurcharge),
      airportSurcharge: Number(airportSurcharge),
      extras: Number(extras),
      normalFare: Number(normalFare),
      surgeMultiplier,
      surgeAdjustment: Number(surgeAdjustment),
      discountAmount: Number(discountAmount),
      discountReason,
      taxAmount: Number(taxAmount),
      subtotal: Number(subtotal),
      total: Number(total),
      minimumFareApplied,
      distanceKm: Number(input.distanceKm.toFixed(3)),
      durationMinutes: Number(input.durationMinutes.toFixed(2)),
      currency: input.pricing.currency,
      commissionPercent: Number(input.pricing.commissionPercent),
      pricingConfigurationId: input.pricing.id,
      pricingConfigurationVersion: input.pricing.version,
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

  /** Minutes from midnight in the given IANA timezone. */
  isWithinNightWindow(
    at: Date,
    timezone: string,
    startMinute: number | null | undefined,
    endMinute: number | null | undefined,
  ): boolean {
    if (startMinute == null || endMinute == null) return false;
    if (startMinute === endMinute) return false;
    const minute = this.localMinuteOfDay(at, timezone);
    if (startMinute < endMinute) {
      return minute >= startMinute && minute < endMinute;
    }
    // Window wraps midnight (e.g. 22:00–06:00).
    return minute >= startMinute || minute < endMinute;
  }

  localMinuteOfDay(at: Date, timezone: string): number {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(at);
      const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
      const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
      return hour * 60 + minute;
    } catch {
      return at.getUTCHours() * 60 + at.getUTCMinutes();
    }
  }

  async getActivePricing(
    serviceCategoryId: string,
    opts?: { cityId?: string | null; zoneId?: string | null },
  ): Promise<PricingConfiguration> {
    const now = new Date();
    const cityId = opts?.cityId ?? null;
    const pricing = await prisma.pricingConfiguration.findFirst({
      where: {
        serviceCategoryId,
        isActive: true,
        effectiveFrom: { lte: now },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
        AND: [
          {
            OR: cityId
              ? [{ cityId }, { cityId: null }]
              : [{ cityId: null }],
          },
          ...(opts?.zoneId
            ? [{ OR: [{ zoneId: opts.zoneId }, { zoneId: null }] }]
            : []),
        ],
      },
      orderBy: [{ cityId: 'desc' }, { zoneId: 'desc' }, { effectiveFrom: 'desc' }],
    });

    if (!pricing) {
      throw AppError.notFound('No active pricing configuration for this service category');
    }

    return pricing;
  }

  private async resolveCityId(pickup: { lat: number; lng: number }): Promise<string | null> {
    try {
      const { findZoneContainingPoint } = await import('../service-areas/geometry');
      const zone = await findZoneContainingPoint({ lat: pickup.lat, lng: pickup.lng });
      return zone?.cityId ?? null;
    } catch {
      return null;
    }
  }

  private async resolveTimezone(cityId: string | null | undefined): Promise<string> {
    if (!cityId) return 'Asia/Kolkata';
    const city = await prisma.operatingCity.findUnique({
      where: { id: cityId },
      select: { timezone: true },
    });
    return city?.timezone ?? 'Asia/Kolkata';
  }

  private async shouldApplyAirportSurcharge(
    pricing: PricingConfiguration,
    pickup: { lat: number; lng: number },
    drop: { lat: number; lng: number },
    cityId: string | null,
  ): Promise<boolean> {
    if (Number(pricing.airportSurcharge ?? 0) <= 0) return false;
    try {
      const { findZoneContainingPoint } = await import('../service-areas/geometry');
      const [pickupZone, dropZone] = await Promise.all([
        findZoneContainingPoint({ lat: pickup.lat, lng: pickup.lng, cityId }),
        findZoneContainingPoint({ lat: drop.lat, lng: drop.lng, cityId }),
      ]);
      const zoneIds = [pickupZone?.id, dropZone?.id, pricing.zoneId].filter(Boolean) as string[];
      if (!zoneIds.length) return false;
      const airport = await prisma.serviceZone.findFirst({
        where: { id: { in: zoneIds }, isAirport: true, isActive: true },
        select: { id: true },
      });
      return Boolean(airport);
    } catch {
      return false;
    }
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
      bookingFee?: Decimal | null;
      nightSurcharge?: Decimal | null;
      airportSurcharge?: Decimal | null;
      extras: Decimal;
      surgeMultiplier: Decimal;
      surgeAdjustment: Decimal;
      discountAmount: Decimal;
      discountReason: string | null;
      taxAmount?: Decimal | null;
      subtotal: Decimal;
      total: Decimal;
      minimumFareApplied: boolean;
    },
    quote: {
      distanceKm: Decimal;
      durationMinutes: Decimal;
      currency: string;
      pricingConfigurationId?: string | null;
      pricingConfigurationVersion?: number | null;
    },
  ): FareBreakdownResult {
    const bookingFee = Number(breakdown.bookingFee ?? 0);
    const nightSurcharge = Number(breakdown.nightSurcharge ?? 0);
    const airportSurcharge = Number(breakdown.airportSurcharge ?? 0);
    const taxAmount = Number(breakdown.taxAmount ?? 0);
    const normalFare = roundMoney(
      toDecimal(breakdown.baseFare)
        .add(breakdown.distanceCharge)
        .add(breakdown.timeCharge)
        .add(breakdown.waitingCharge)
        .add(bookingFee)
        .add(nightSurcharge)
        .add(airportSurcharge)
        .add(breakdown.extras),
    );
    return {
      baseFare: Number(breakdown.baseFare),
      distanceCharge: Number(breakdown.distanceCharge),
      timeCharge: Number(breakdown.timeCharge),
      waitingCharge: Number(breakdown.waitingCharge),
      bookingFee,
      nightSurcharge,
      airportSurcharge,
      extras: Number(breakdown.extras),
      normalFare: Number(normalFare),
      surgeMultiplier: Number(breakdown.surgeMultiplier),
      surgeAdjustment: Number(breakdown.surgeAdjustment),
      discountAmount: Number(breakdown.discountAmount),
      discountReason: breakdown.discountReason,
      taxAmount,
      subtotal: Number(breakdown.subtotal),
      total: Number(breakdown.total),
      minimumFareApplied: breakdown.minimumFareApplied,
      distanceKm: Number(breakdown.distanceCharge ? quote.distanceKm : 0),
      durationMinutes: Number(quote.durationMinutes),
      currency: quote.currency,
      commissionPercent: env().DEFAULT_COMMISSION_PERCENT,
      pricingConfigurationId: quote.pricingConfigurationId ?? undefined,
      pricingConfigurationVersion: quote.pricingConfigurationVersion ?? undefined,
    };
  }
}

export const pricingService = new PricingService();

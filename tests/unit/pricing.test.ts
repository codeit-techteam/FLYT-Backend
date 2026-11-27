import { describe, expect, it } from 'vitest';
import { PricingService } from '../../src/modules/pricing/pricing.service';
import type { PricingConfiguration } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';

const basePricing = {
  id: '00000000-0000-0000-0000-000000000001',
  serviceCategoryId: '00000000-0000-0000-0000-000000000002',
  vehicleCategoryId: '00000000-0000-0000-0000-000000000003',
  cityId: 'hyderabad',
  zoneId: null,
  currency: 'INR',
  baseFare: new Decimal(25),
  perKmRate: new Decimal(8),
  perMinuteRate: new Decimal(1.5),
  waitingPerMinute: new Decimal(1),
  freeWaitingMinutes: 0,
  bookingFee: new Decimal(0),
  nightSurchargePercent: new Decimal(0),
  nightStartMinute: null,
  nightEndMinute: null,
  airportSurcharge: new Decimal(0),
  taxPercent: new Decimal(0),
  minimumFare: new Decimal(40),
  cancellationFee: new Decimal(20),
  commissionPercent: new Decimal(20),
  isActive: true,
  version: 1,
  createdByAdminId: null,
  updatedByAdminId: null,
  effectiveFrom: new Date(),
  effectiveTo: null,
  createdAt: new Date(),
  updatedAt: new Date(),
} as PricingConfiguration;

describe('PricingService.calculate', () => {
  const service = new PricingService();

  it('calculates fare with distance and time charges', () => {
    const result = service.calculate({
      pricing: basePricing,
      distanceKm: 10,
      durationMinutes: 20,
      waitingMinutes: 0,
      extras: 0,
      silverEligible: false,
      surgeMultiplier: 1,
    });

    // 25 + 80 + 30 = 135
    expect(result.baseFare).toBe(25);
    expect(result.distanceCharge).toBe(80);
    expect(result.timeCharge).toBe(30);
    expect(result.normalFare).toBe(135);
    expect(result.total).toBe(135);
    expect(result.discountAmount).toBe(0);
    expect(result.bookingFee).toBe(0);
    expect(result.taxAmount).toBe(0);
  });

  it('applies silver 10% discount server-side', () => {
    const result = service.calculate({
      pricing: basePricing,
      distanceKm: 10,
      durationMinutes: 20,
      waitingMinutes: 0,
      extras: 0,
      silverEligible: true,
      surgeMultiplier: 1,
    });

    expect(result.subtotal).toBe(135);
    expect(result.discountAmount).toBe(13.5);
    expect(result.total).toBe(121.5);
    expect(result.discountReason).toContain('SILVER');
  });

  it('enforces minimum fare', () => {
    const result = service.calculate({
      pricing: basePricing,
      distanceKm: 0.5,
      durationMinutes: 2,
      waitingMinutes: 0,
      extras: 0,
      silverEligible: false,
      surgeMultiplier: 1,
    });

    expect(result.minimumFareApplied).toBe(true);
    expect(result.total).toBe(40);
  });

  it('applies surge multiplier before discount', () => {
    const result = service.calculate({
      pricing: basePricing,
      distanceKm: 10,
      durationMinutes: 20,
      waitingMinutes: 0,
      extras: 0,
      silverEligible: true,
      surgeMultiplier: 1.5,
    });

    expect(result.surgeMultiplier).toBe(1.5);
    expect(result.subtotal).toBe(202.5);
    expect(result.discountAmount).toBe(20.25);
    expect(result.total).toBe(182.25);
  });

  it('records She Mode zero-surge when surge is suppressed', () => {
    const result = service.calculate({
      pricing: basePricing,
      distanceKm: 10,
      durationMinutes: 20,
      waitingMinutes: 0,
      extras: 0,
      silverEligible: false,
      surgeMultiplier: 1,
      zeroSurgeApplied: true,
    });

    expect(result.surgeMultiplier).toBe(1);
    expect(result.surgeAdjustment).toBe(0);
    expect(result.zeroSurgeApplied).toBe(true);
    expect(result.total).toBe(135);
  });

  it('applies free waiting before waiting charges', () => {
    const pricing = {
      ...basePricing,
      freeWaitingMinutes: 5,
      waitingPerMinute: new Decimal(2),
    } as PricingConfiguration;
    const result = service.calculate({
      pricing,
      distanceKm: 10,
      durationMinutes: 20,
      waitingMinutes: 8,
      extras: 0,
      silverEligible: false,
      surgeMultiplier: 1,
    });
    // billable waiting = 3 × 2 = 6
    expect(result.waitingCharge).toBe(6);
    expect(result.normalFare).toBe(141);
  });

  it('adds booking fee into normal fare', () => {
    const pricing = { ...basePricing, bookingFee: new Decimal(10) } as PricingConfiguration;
    const result = service.calculate({
      pricing,
      distanceKm: 10,
      durationMinutes: 20,
      waitingMinutes: 0,
      extras: 0,
      silverEligible: false,
      surgeMultiplier: 1,
    });
    expect(result.bookingFee).toBe(10);
    expect(result.normalFare).toBe(145);
    expect(result.total).toBe(145);
  });

  it('applies night surcharge inside configured window', () => {
    const pricing = {
      ...basePricing,
      nightSurchargePercent: new Decimal(20),
      nightStartMinute: 22 * 60,
      nightEndMinute: 6 * 60,
    } as PricingConfiguration;
    // 23:00 IST = 17:30 UTC on a fixed date
    const at = new Date('2026-01-15T17:30:00.000Z');
    const result = service.calculate({
      pricing,
      distanceKm: 10,
      durationMinutes: 20,
      waitingMinutes: 0,
      extras: 0,
      silverEligible: false,
      surgeMultiplier: 1,
      at,
      timezone: 'Asia/Kolkata',
    });
    // night on (25+80+30)=135 → 20% = 27
    expect(result.nightSurcharge).toBe(27);
    expect(result.normalFare).toBe(162);
  });

  it('skips night surcharge outside window', () => {
    const pricing = {
      ...basePricing,
      nightSurchargePercent: new Decimal(20),
      nightStartMinute: 22 * 60,
      nightEndMinute: 6 * 60,
    } as PricingConfiguration;
    // 12:00 IST = 06:30 UTC
    const at = new Date('2026-01-15T06:30:00.000Z');
    const result = service.calculate({
      pricing,
      distanceKm: 10,
      durationMinutes: 20,
      waitingMinutes: 0,
      extras: 0,
      silverEligible: false,
      surgeMultiplier: 1,
      at,
      timezone: 'Asia/Kolkata',
    });
    expect(result.nightSurcharge).toBe(0);
    expect(result.total).toBe(135);
  });

  it('applies airport surcharge when flagged', () => {
    const pricing = { ...basePricing, airportSurcharge: new Decimal(50) } as PricingConfiguration;
    const result = service.calculate({
      pricing,
      distanceKm: 10,
      durationMinutes: 20,
      waitingMinutes: 0,
      extras: 0,
      silverEligible: false,
      surgeMultiplier: 1,
      applyAirportSurcharge: true,
    });
    expect(result.airportSurcharge).toBe(50);
    expect(result.normalFare).toBe(185);
  });

  it('applies tax after silver discount', () => {
    const pricing = { ...basePricing, taxPercent: new Decimal(5) } as PricingConfiguration;
    const result = service.calculate({
      pricing,
      distanceKm: 10,
      durationMinutes: 20,
      waitingMinutes: 0,
      extras: 0,
      silverEligible: true,
      surgeMultiplier: 1,
    });
    // subtotal 135 − 13.5 = 121.5; tax 5% = 6.075 → total 127.575
    expect(result.discountAmount).toBe(13.5);
    expect(result.taxAmount).toBe(6.08);
    expect(result.total).toBe(127.58);
  });

  it('detects night window wrapping midnight', () => {
    expect(service.isWithinNightWindow(new Date('2026-01-15T17:30:00.000Z'), 'Asia/Kolkata', 1320, 360)).toBe(
      true,
    );
    expect(service.isWithinNightWindow(new Date('2026-01-15T06:30:00.000Z'), 'Asia/Kolkata', 1320, 360)).toBe(
      false,
    );
  });
});

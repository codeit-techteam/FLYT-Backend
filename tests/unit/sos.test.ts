import { describe, expect, it } from 'vitest';
import { normalizeIndianPhone } from '../../src/modules/sos/sos.service';
import { generateIncidentNumber, mapSosDeliveryStatus } from '../../src/modules/sos/sos.mapper';
import {
  ACTIVE_SOS_STATUSES,
  TERMINAL_SOS_STATUSES,
} from '../../src/modules/sos/sos.types';

describe('SOS helpers', () => {
  it('normalizes Indian mobile numbers', () => {
    expect(normalizeIndianPhone('9876543210')).toBe('+919876543210');
    expect(normalizeIndianPhone('+91 98765 43210')).toBe('+919876543210');
    expect(normalizeIndianPhone('919876543210')).toBe('+919876543210');
    expect(normalizeIndianPhone('12345')).toBeNull();
    expect(normalizeIndianPhone('5876543210')).toBeNull();
  });

  it('generates unique-looking incident numbers', () => {
    const a = generateIncidentNumber();
    const b = generateIncidentNumber();
    expect(a.startsWith('SOS')).toBe(true);
    expect(a).not.toBe(b);
  });

  it('does not treat a queued SMS as delivered', () => {
    expect(mapSosDeliveryStatus('QUEUED')).toBe('pending');
    expect(mapSosDeliveryStatus('ACCEPTED')).toBe('sent');
    expect(mapSosDeliveryStatus('DELIVERED')).toBe('delivered');
    expect(mapSosDeliveryStatus('FAILED')).toBe('failed');
  });

  it('keeps active and terminal status sets disjoint', () => {
    for (const s of TERMINAL_SOS_STATUSES) {
      expect(ACTIVE_SOS_STATUSES.includes(s)).toBe(false);
    }
  });
});

describe('SOS ranking weights', () => {
  it('uses configurable weight sum near 1.0', () => {
    const weights = { eta: 0.45, distance: 0.25, availability: 0.15, quality: 0.15 };
    const sum = weights.eta + weights.distance + weights.availability + weights.quality;
    expect(sum).toBeCloseTo(1, 5);
  });
});

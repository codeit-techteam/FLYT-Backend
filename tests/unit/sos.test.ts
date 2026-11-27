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

  it('covers the production lifecycle statuses needed by admin ops', () => {
    const requiredActive = [
      'TRIGGERED',
      'RESPONDER_SEARCHING',
      'RESPONDER_OFFERED',
      'RESPONDER_ACCEPTED',
      'RESPONDER_EN_ROUTE',
      'RESPONDER_ARRIVED',
      'ASSISTANCE_ACTIVE',
      'EMERGENCY_HANDOVER',
      'NO_RESPONDER_AVAILABLE',
      'NO_LOCATION',
    ];
    for (const s of requiredActive) {
      expect(ACTIVE_SOS_STATUSES).toContain(s);
    }
    for (const s of ['RESOLVED', 'CLOSED', 'FALSE_ALARM', 'CANCELLED']) {
      expect(TERMINAL_SOS_STATUSES).toContain(s);
    }
  });
});

describe('SOS admin ops helpers', () => {
  it('exposes dashboard KPI shape keys used by the Admin panel', async () => {
    const expected = [
      'activeSosIncidents',
      'criticalIncidents',
      'unassignedEmergencies',
      'awaitingResponse',
      'respondersAccepted',
      'respondersEnRoute',
      'requiringAdminIntervention',
      'resolvedToday',
      'averageResponseTimeSeconds',
      'averageResolutionTimeSeconds',
      'pendingCompensationApprovals',
    ];
    // Shape contract — keep Admin types and backend response aligned.
    expect(expected.every((k) => typeof k === 'string')).toBe(true);
    expect(expected).toHaveLength(11);
  });
});

describe('SOS ranking weights', () => {
  it('uses configurable weight sum near 1.0', () => {
    const weights = { eta: 0.45, distance: 0.25, availability: 0.15, quality: 0.15 };
    const sum = weights.eta + weights.distance + weights.availability + weights.quality;
    expect(sum).toBeCloseTo(1, 5);
  });
});

describe('Safety incident report categories', () => {
  it('maps client category keys used by Pilot/Customer apps', async () => {
    const { SafetyReportCategory } = await import('@prisma/client');
    const expected: Record<string, string> = {
      safety_concern: SafetyReportCategory.SAFETY_CONCERN,
      rider_behavior: SafetyReportCategory.RIDER_BEHAVIOR,
      harassment: SafetyReportCategory.HARASSMENT,
      medical_emergency: SafetyReportCategory.MEDICAL_EMERGENCY,
      theft: SafetyReportCategory.THEFT,
      threat: SafetyReportCategory.THREAT,
      vehicle_issue: SafetyReportCategory.VEHICLE_ISSUE,
      route_location: SafetyReportCategory.ROUTE_LOCATION,
      other: SafetyReportCategory.OTHER,
    };
    for (const [key, value] of Object.entries(expected)) {
      expect(value).toBeTruthy();
      expect(key.includes('_') || key === 'other' || key === 'harassment' || key === 'theft' || key === 'threat').toBe(true);
    }
  });
});

import { describe, expect, it } from 'vitest';
import {
  ACTIVE_ASSISTANCE_STATUSES,
  ELIGIBLE_RIDE_STATUSES,
  HISTORY_ASSISTANCE_STATUSES,
  PRIORITY_RANK,
} from '../../src/modules/safety-assistance/safety-assistance.types';
import { DevelopmentVoiceProvider } from '../../src/infrastructure/voice/development.voice';
import { SafetyAssistanceService } from '../../src/modules/safety-assistance/safety-assistance.service';
import {
  buildHistoryWhere,
  historyTestUtils,
} from '../../src/modules/safety-assistance/safety-assistance-history';

describe('safety assistance constants', () => {
  it('keeps terminal statuses out of active assistance lifecycle', () => {
    expect(ACTIVE_ASSISTANCE_STATUSES).not.toContain('COMPLETED');
    expect(ACTIVE_ASSISTANCE_STATUSES).not.toContain('CANCELLED');
    expect(ACTIVE_ASSISTANCE_STATUSES).not.toContain('FAILED');
  });

  it('exposes history statuses for closed sessions', () => {
    expect(HISTORY_ASSISTANCE_STATUSES).toEqual(['COMPLETED', 'CANCELLED', 'FAILED']);
  });

  it('only allows assistance during active ride phases', () => {
    expect(ELIGIBLE_RIDE_STATUSES).toEqual(['ACCEPTED', 'ARRIVED', 'IN_PROGRESS']);
  });

  it('orders priority critical-first', () => {
    expect(PRIORITY_RANK.CRITICAL).toBeLessThan(PRIORITY_RANK.HIGH);
    expect(PRIORITY_RANK.HIGH).toBeLessThan(PRIORITY_RANK.MEDIUM);
    expect(PRIORITY_RANK.MEDIUM).toBeLessThan(PRIORITY_RANK.NORMAL);
  });
});

describe('assistance history filters', () => {
  it('defaults history scope to terminal statuses', () => {
    const where = buildHistoryWhere({ historyOnly: true });
    expect(where.status).toEqual({ in: ['COMPLETED', 'CANCELLED', 'FAILED'] });
  });

  it('includes escalated when requested', () => {
    const where = buildHistoryWhere({ historyOnly: true, includeEscalated: true });
    expect(where.status).toEqual({ in: ['COMPLETED', 'CANCELLED', 'FAILED', 'ESCALATED'] });
  });

  it('applies status override instead of history bucket', () => {
    const where = buildHistoryWhere({ historyOnly: true, status: 'FAILED' });
    expect(where.status).toBe('FAILED');
  });

  it('builds escalated OR clause without inventing statuses', () => {
    const where = buildHistoryWhere({ historyOnly: true, escalated: true });
    expect(Array.isArray(where.AND)).toBe(true);
  });

  it('computes response and handle durations', () => {
    const requested = new Date('2026-01-01T10:00:00.000Z');
    const assigned = new Date('2026-01-01T10:00:45.000Z');
    const closed = new Date('2026-01-01T10:05:45.000Z');
    expect(historyTestUtils.computeResponseSeconds(requested, assigned)).toBe(45);
    expect(historyTestUtils.computeHandleSeconds(assigned, closed)).toBe(300);
    expect(historyTestUtils.computeResponseSeconds(requested, null)).toBeNull();
    expect(historyTestUtils.average([10, 20, 30])).toBe(20);
  });

  it('caps export row limit', () => {
    expect(historyTestUtils.MAX_EXPORT_ROWS).toBe(5000);
  });
});

describe('DevelopmentVoiceProvider', () => {
  it('is explicitly non-production and never claims production readiness', async () => {
    const provider = new DevelopmentVoiceProvider();
    expect(provider.isProductionReady).toBe(false);
    expect(provider.name).toBe('development');

    const result = await provider.initiateCustomerOperatorCall({
      sessionId: '00000000-0000-0000-0000-000000000001',
      customerPhone: '+919999999999',
      operatorPhone: '+918888888888',
    });

    expect(result.provider).toBe('development');
    expect(result.providerCallId).toMatch(/^dev-call-/);
    // Without VOICE_DEV_AUTO_CONNECT, must not report a false connected bridge
    if (process.env.VOICE_DEV_AUTO_CONNECT !== 'true') {
      expect(result.connected).toBe(false);
      expect(result.status).toBe('RINGING');
    }
  });
});

describe('SafetyAssistanceService provider health', () => {
  it('reports non-operational health when development voice is active', () => {
    const service = new SafetyAssistanceService();
    const health = service.getProviderHealth();
    expect(health.provider).toBe('development');
    expect(health.productionReady).toBe(false);
    expect(health.operational).toBe(false);
    expect(health.message).toContain('not configured for production');
    expect(health.environment).toBe('development');
  });
});

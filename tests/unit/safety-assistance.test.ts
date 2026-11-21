import { describe, expect, it } from 'vitest';
import { ACTIVE_ASSISTANCE_STATUSES, ELIGIBLE_RIDE_STATUSES } from '../../src/modules/safety-assistance/safety-assistance.types';
import { DevelopmentVoiceProvider } from '../../src/infrastructure/voice/development.voice';

describe('safety assistance constants', () => {
  it('keeps SOS-like emergency statuses out of active assistance lifecycle', () => {
    expect(ACTIVE_ASSISTANCE_STATUSES).not.toContain('COMPLETED');
    expect(ACTIVE_ASSISTANCE_STATUSES).not.toContain('CANCELLED');
    expect(ACTIVE_ASSISTANCE_STATUSES).not.toContain('FAILED');
  });

  it('only allows assistance during active ride phases', () => {
    expect(ELIGIBLE_RIDE_STATUSES).toEqual(['ACCEPTED', 'ARRIVED', 'IN_PROGRESS']);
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

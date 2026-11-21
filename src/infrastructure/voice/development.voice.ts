import { randomUUID } from 'crypto';
import { logger } from '../../config/logger';
import type {
  EndCallInput,
  InitiateCustomerOperatorCallInput,
  InitiateCustomerOperatorCallResult,
  SafetyCallProvider,
  VoiceCallStatusResult,
  VoiceWebhookResult,
} from './types';

/**
 * Development mock voice adapter.
 * Labels all calls as non-production. Never reports a real connected voice bridge.
 * CONNECTED is only emitted when VOICE_DEV_AUTO_CONNECT=true for local UI state testing.
 */
export class DevelopmentVoiceProvider implements SafetyCallProvider {
  readonly name = 'development';
  readonly isProductionReady = false;

  private readonly calls = new Map<
    string,
    { status: VoiceCallStatusResult['status']; startedAt: number; sessionId: string }
  >();

  async initiateCustomerOperatorCall(
    input: InitiateCustomerOperatorCallInput,
  ): Promise<InitiateCustomerOperatorCallResult> {
    const providerCallId = `dev-call-${randomUUID()}`;
    const autoConnect = process.env.VOICE_DEV_AUTO_CONNECT === 'true';
    const status = autoConnect ? 'CONNECTED' : 'RINGING';

    this.calls.set(providerCallId, {
      status,
      startedAt: Date.now(),
      sessionId: input.sessionId,
    });

    logger.warn(
      {
        provider: this.name,
        providerCallId,
        sessionId: input.sessionId,
        autoConnect,
        note: 'DEVELOPMENT_MOCK_VOICE — not a real operator call bridge',
      },
      'Mock safety voice call initiated',
    );

    return {
      provider: this.name,
      providerCallId,
      status,
      connected: status === 'CONNECTED',
    };
  }

  async getCallStatus(providerCallId: string): Promise<VoiceCallStatusResult> {
    const call = this.calls.get(providerCallId);
    if (!call) {
      return { providerCallId, status: 'FAILED', failureReason: 'Unknown mock call' };
    }
    const durationSeconds =
      call.status === 'CONNECTED' || call.status === 'ENDED'
        ? Math.floor((Date.now() - call.startedAt) / 1000)
        : undefined;
    return { providerCallId, status: call.status, durationSeconds };
  }

  async endCall(input: EndCallInput): Promise<VoiceCallStatusResult> {
    const call = this.calls.get(input.providerCallId);
    if (!call) {
      return {
        providerCallId: input.providerCallId,
        status: 'ENDED',
        durationSeconds: 0,
      };
    }
    const durationSeconds = Math.floor((Date.now() - call.startedAt) / 1000);
    call.status = 'ENDED';
    return { providerCallId: input.providerCallId, status: 'ENDED', durationSeconds };
  }

  async handleWebhook(
    _headers: Record<string, string | string[] | undefined>,
    body: unknown,
  ): Promise<VoiceWebhookResult> {
    const payload = (body ?? {}) as {
      providerCallId?: string;
      status?: VoiceCallStatusResult['status'];
      durationSeconds?: number;
      failureReason?: string;
      eventId?: string;
    };

    const providerCallId = payload.providerCallId ?? `dev-webhook-${randomUUID()}`;
    const status = payload.status ?? 'RINGING';
    const existing = this.calls.get(providerCallId);
    if (existing) existing.status = status;

    return {
      providerCallId,
      status,
      durationSeconds: payload.durationSeconds,
      failureReason: payload.failureReason,
      rawEventId: payload.eventId ?? `dev-${Date.now()}`,
    };
  }
}

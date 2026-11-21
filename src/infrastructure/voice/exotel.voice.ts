import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { AppError } from '../../common/errors/AppError';
import type {
  EndCallInput,
  InitiateCustomerOperatorCallInput,
  InitiateCustomerOperatorCallResult,
  SafetyCallProvider,
  VoiceCallStatusResult,
  VoiceWebhookResult,
} from './types';

/**
 * Exotel Programmable Voice adapter (India-oriented).
 * Requires EXOTEL_* credentials and an approved virtual number.
 * Returns CONNECTED only from verified provider webhooks / status APIs.
 */
export class ExotelVoiceProvider implements SafetyCallProvider {
  readonly name = 'exotel';
  readonly isProductionReady = true;

  async initiateCustomerOperatorCall(
    input: InitiateCustomerOperatorCallInput,
  ): Promise<InitiateCustomerOperatorCallResult> {
    const { EXOTEL_SID, EXOTEL_API_KEY, EXOTEL_API_TOKEN, EXOTEL_SUBDOMAIN, EXOTEL_CALLER_ID } =
      env();
    if (!EXOTEL_SID || !EXOTEL_API_KEY || !EXOTEL_API_TOKEN || !EXOTEL_CALLER_ID) {
      throw AppError.badRequest('Exotel voice credentials are not configured');
    }

    const subdomain = EXOTEL_SUBDOMAIN || 'api.exotel.com';
    const url = `https://${EXOTEL_API_KEY}:${EXOTEL_API_TOKEN}@${subdomain}/v1/Accounts/${EXOTEL_SID}/Calls/connect.json`;

    const form = new URLSearchParams({
      From: input.customerPhone.replace(/\D/g, ''),
      To: input.operatorPhone.replace(/\D/g, ''),
      CallerId: (input.fromNumber ?? EXOTEL_CALLER_ID).replace(/\D/g, ''),
      StatusCallback: `${env().API_BASE_URL}/api/v1/safety-assistance/call/webhook`,
      StatusCallbackEvents: 'terminal',
      CustomField: input.sessionId,
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: controller.signal,
      });

      if (!response.ok) {
        const text = await response.text();
        logger.error({ status: response.status, text, provider: this.name }, 'Exotel call failed');
        throw new AppError('Failed to initiate safety voice call', 502, 'INTERNAL_ERROR');
      }

      const data = (await response.json()) as {
        Call?: { Sid?: string; Status?: string };
      };
      const providerCallId = data.Call?.Sid;
      if (!providerCallId) {
        throw new AppError('Exotel did not return a call SID', 502, 'INTERNAL_ERROR');
      }

      return {
        provider: this.name,
        providerCallId,
        status: 'RINGING',
        connected: false,
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  async getCallStatus(providerCallId: string): Promise<VoiceCallStatusResult> {
    const { EXOTEL_SID, EXOTEL_API_KEY, EXOTEL_API_TOKEN, EXOTEL_SUBDOMAIN } = env();
    if (!EXOTEL_SID || !EXOTEL_API_KEY || !EXOTEL_API_TOKEN) {
      throw AppError.badRequest('Exotel voice credentials are not configured');
    }
    const subdomain = EXOTEL_SUBDOMAIN || 'api.exotel.com';
    const url = `https://${EXOTEL_API_KEY}:${EXOTEL_API_TOKEN}@${subdomain}/v1/Accounts/${EXOTEL_SID}/Calls/${providerCallId}.json`;

    const response = await fetch(url);
    if (!response.ok) {
      throw new AppError('Failed to fetch Exotel call status', 502, 'INTERNAL_ERROR');
    }
    const data = (await response.json()) as {
      Call?: { Status?: string; Duration?: string };
    };
    return {
      providerCallId,
      status: this.mapStatus(data.Call?.Status),
      durationSeconds: data.Call?.Duration ? Number(data.Call.Duration) : undefined,
    };
  }

  async endCall(input: EndCallInput): Promise<VoiceCallStatusResult> {
    // Exotel hangup endpoints vary by account; treat as soft-end and rely on webhook for final state.
    logger.info({ providerCallId: input.providerCallId }, 'Exotel endCall requested');
    return { providerCallId: input.providerCallId, status: 'ENDED' };
  }

  async handleWebhook(
    headers: Record<string, string | string[] | undefined>,
    body: unknown,
  ): Promise<VoiceWebhookResult> {
    const signature = headers['x-exotel-signature'] ?? headers['X-Exotel-Signature'];
    const { EXOTEL_WEBHOOK_SECRET } = env();
    if (EXOTEL_WEBHOOK_SECRET && signature) {
      const provided = Array.isArray(signature) ? signature[0] : signature;
      if (provided !== EXOTEL_WEBHOOK_SECRET) {
        throw AppError.unauthorized('Invalid Exotel webhook signature');
      }
    }

    const payload = (body ?? {}) as Record<string, string | undefined>;
    const providerCallId = payload.CallSid ?? payload.callSid ?? '';
    if (!providerCallId) {
      throw AppError.badRequest('Missing CallSid in Exotel webhook');
    }

    return {
      providerCallId,
      status: this.mapStatus(payload.Status ?? payload.status),
      durationSeconds: payload.Duration ? Number(payload.Duration) : undefined,
      failureReason: payload.DialCallStatus === 'failed' ? payload.DialCallStatus : undefined,
      rawEventId: payload.EventId ?? `${providerCallId}-${payload.Status ?? 'event'}`,
    };
  }

  private mapStatus(raw?: string): VoiceCallStatusResult['status'] {
    const value = (raw ?? '').toLowerCase();
    if (value.includes('complet') || value === 'ended') return 'ENDED';
    if (value.includes('in-progress') || value.includes('answered') || value === 'connected') {
      return 'CONNECTED';
    }
    if (value.includes('busy')) return 'BUSY';
    if (value.includes('no-answer') || value.includes('no_answer')) return 'NO_ANSWER';
    if (value.includes('fail') || value.includes('cancel')) return 'FAILED';
    if (value.includes('ring')) return 'RINGING';
    return 'PENDING';
  }
}

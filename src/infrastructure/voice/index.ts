import { env } from '../../config/env';
import { DevelopmentVoiceProvider } from './development.voice';
import { ExotelVoiceProvider } from './exotel.voice';
import type { SafetyCallProvider } from './types';

let provider: SafetyCallProvider | null = null;

export function getSafetyCallProvider(): SafetyCallProvider {
  if (!provider) {
    provider =
      env().VOICE_PROVIDER === 'exotel' ? new ExotelVoiceProvider() : new DevelopmentVoiceProvider();
  }
  return provider;
}

/** Test helper — reset cached provider after env changes. */
export function resetSafetyCallProvider(): void {
  provider = null;
}

export type {
  SafetyCallProvider,
  InitiateCustomerOperatorCallInput,
  InitiateCustomerOperatorCallResult,
  VoiceCallStatus,
  VoiceWebhookResult,
} from './types';

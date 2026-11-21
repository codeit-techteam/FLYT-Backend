export type VoiceCallStatus =
  | 'PENDING'
  | 'RINGING'
  | 'CONNECTED'
  | 'ENDED'
  | 'FAILED'
  | 'BUSY'
  | 'NO_ANSWER';

export interface InitiateCustomerOperatorCallInput {
  sessionId: string;
  customerPhone: string;
  operatorPhone: string;
  /** Optional caller ID / virtual number from the provider account. */
  fromNumber?: string;
  metadata?: Record<string, string>;
}

export interface InitiateCustomerOperatorCallResult {
  provider: string;
  providerCallId: string;
  status: VoiceCallStatus;
  /** True only when the provider has confirmed an in-progress bridge. */
  connected: boolean;
}

export interface VoiceCallStatusResult {
  providerCallId: string;
  status: VoiceCallStatus;
  durationSeconds?: number;
  failureReason?: string;
}

export interface EndCallInput {
  providerCallId: string;
}

export interface VoiceWebhookResult {
  providerCallId: string;
  status: VoiceCallStatus;
  durationSeconds?: number;
  failureReason?: string;
  rawEventId?: string;
}

/**
 * Backend-only voice bridge abstraction.
 * MSG91 OTP/SMS is not a voice provider — do not use it here.
 */
export interface SafetyCallProvider {
  readonly name: string;
  /** When false, this adapter must never report CONNECTED as a real production call. */
  readonly isProductionReady: boolean;
  initiateCustomerOperatorCall(
    input: InitiateCustomerOperatorCallInput,
  ): Promise<InitiateCustomerOperatorCallResult>;
  getCallStatus(providerCallId: string): Promise<VoiceCallStatusResult>;
  endCall(input: EndCallInput): Promise<VoiceCallStatusResult>;
  handleWebhook(headers: Record<string, string | string[] | undefined>, body: unknown): Promise<VoiceWebhookResult>;
}

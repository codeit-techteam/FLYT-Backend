import type {
  SafetyAssistanceClosedReason,
  SafetyAssistanceStatus,
  SafetyCallStatus,
  SafetyOperatorStatus,
} from '@prisma/client';

export const ACTIVE_ASSISTANCE_STATUSES: SafetyAssistanceStatus[] = [
  'REQUESTED',
  'QUEUED',
  'ASSIGNED',
  'CALL_INITIATED',
  'CONNECTED',
  'MONITORING',
  'ESCALATED',
];

export const ELIGIBLE_RIDE_STATUSES = ['ACCEPTED', 'ARRIVED', 'IN_PROGRESS'] as const;

export interface SafetyAssistanceSessionDto {
  id: string;
  rideId: string;
  customerId: string;
  pilotId: string | null;
  assignedOperatorId: string | null;
  status: SafetyAssistanceStatus;
  requestedAt: string;
  assignedAt: string | null;
  callInitiatedAt: string | null;
  callConnectedAt: string | null;
  callEndedAt: string | null;
  closedAt: string | null;
  closedReason: SafetyAssistanceClosedReason | null;
  operator?: {
    id: string;
    displayName: string;
    avatarUrl: string | null;
    operatorStatus: SafetyOperatorStatus;
  } | null;
  call?: {
    id: string;
    provider: string;
    status: SafetyCallStatus;
    providerCallId: string | null;
    startedAt: string | null;
    connectedAt: string | null;
    endedAt: string | null;
    durationSeconds: number | null;
    failureReason: string | null;
    isProductionVoice: boolean;
  } | null;
  ride?: {
    rideNumber: string;
    status: string;
    mode: string;
    pickupAddress: string | null;
    dropAddress: string | null;
    pickupLat: number;
    pickupLng: number;
    dropLat: number;
    dropLng: number;
  };
  customer?: {
    id: string;
    firstName: string | null;
    lastName: string | null;
    phone?: string;
    avatarUrl: string | null;
  };
  pilot?: {
    id: string;
    firstName: string | null;
    lastName: string | null;
    phone?: string;
    vehicle?: {
      make: string | null;
      model: string | null;
      color: string | null;
      plateNumber: string | null;
    } | null;
  } | null;
}

export interface SafetyOperatorDto {
  id: string;
  userId: string;
  displayName: string;
  phone: string;
  avatarUrl: string | null;
  operatorStatus: SafetyOperatorStatus;
  isAvailable: boolean;
  activeSessionId: string | null;
}

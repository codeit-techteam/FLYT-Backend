import type {
  SosIncidentType,
  SosSeverity,
  SosStatus,
  SosTriggeredByRole,
} from '@prisma/client';

export const ACTIVE_SOS_STATUSES: SosStatus[] = [
  'OPEN',
  'TRIGGERED',
  'INCIDENT_CREATED',
  'CONTACTS_NOTIFIED',
  'ADMIN_ALERTED',
  'RESPONDER_SEARCHING',
  'RESPONDER_OFFERED',
  'RESPONDER_ACCEPTED',
  'RESPONDER_EN_ROUTE',
  'RESPONDER_ARRIVED',
  'ASSISTANCE_ACTIVE',
  'EMERGENCY_HANDOVER',
  'ACKNOWLEDGED',
  'NO_LOCATION',
  'NO_RESPONDER_AVAILABLE',
  'FALSE_ALARM_REVIEW',
];

export const TERMINAL_SOS_STATUSES: SosStatus[] = [
  'RESOLVED',
  'CLOSED',
  'CANCELLED',
  'FALSE_ALARM',
  'FAILED',
];

export interface SosTriggerInput {
  userId: string;
  userType: 'CUSTOMER' | 'PILOT' | 'ADMIN';
  customerId?: string;
  pilotId?: string;
  latitude?: number;
  longitude?: number;
  accuracy?: number;
  recordedAt?: Date | string;
  activeRideId?: string;
  incidentType?: SosIncidentType;
  source?: string;
  notes?: string;
  idempotencyKey?: string;
  assistanceSessionId?: string;
  severity?: SosSeverity;
}

export interface SosLocationUpdateInput {
  incidentId: string;
  userId: string;
  latitude: number;
  longitude: number;
  accuracy?: number;
  heading?: number;
  speed?: number;
  recordedAt?: Date | string;
  source?: string;
}

export interface SosRankedCandidate {
  pilotId: string;
  distanceMeters: number;
  estimatedEtaSeconds: number;
  score: number;
  scoreBreakdown: {
    eta: number;
    distance: number;
    availability: number;
    quality: number;
  };
  latitude: number;
  longitude: number;
}

export interface SosIncidentPublicDto {
  id: string;
  incidentNumber: string;
  status: SosStatus;
  incidentType: SosIncidentType;
  severity: SosSeverity;
  triggeredByRole: SosTriggeredByRole;
  rideId: string | null;
  customerId: string | null;
  pilotId: string | null;
  triggerLatitude: number | null;
  triggerLongitude: number | null;
  triggerAccuracy: number | null;
  triggerLocationAt: string | null;
  lastLatitude: number | null;
  lastLongitude: number | null;
  lastLocationAccuracy: number | null;
  lastLocationAt: string | null;
  locationStale: boolean;
  contactsNotifiedAt: string | null;
  adminAlertedAt: string | null;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  closedAt: string | null;
  resolutionReason: string | null;
  createdAt: string;
  updatedAt: string;
  locationShareUrl: string | null;
  /** Per-contact delivery receipts. Phone numbers are never included. */
  contactNotifications?: Array<{
    id: string;
    contactId: string | null;
    contactName: string | null;
    channel: string;
    deliveryStatus: string;
    failureReason: string | null;
    attemptedAt: string | null;
    deliveredAt: string | null;
  }>;
  assignment?: {
    id: string;
    pilotId: string;
    status: string;
    acceptedAt: string | null;
    enRouteAt: string | null;
    arrivedAt: string | null;
  } | null;
  events?: Array<{
    id: string;
    eventType: string;
    actorRole: string | null;
    createdAt: string;
    metadata: unknown;
  }>;
}

export type SosJobName =
  | 'notify-contacts'
  | 'notify-admin'
  | 'search-responders'
  | 'expire-offers'
  | 'expand-radius'
  | 'stale-location-check'
  | 'notify-retry'
  | 'cooldown-expiry';

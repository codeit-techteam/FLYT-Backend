import type {
  SosIncidentEvent,
  SosResponderAssignment,
  SOSIncident,
} from '@prisma/client';
import { getSosConfig } from './sos.config';
import type { SosIncidentPublicDto } from './sos.types';

export interface SosContactNotificationRow {
  id: string;
  emergencyContactId: string | null;
  channel: string;
  deliveryStatus: string;
  failureReason: string | null;
  attemptedAt: Date | null;
  deliveredAt: Date | null;
  emergencyContact?: { id: string; name: string } | null;
}

/**
 * Provider acceptance is "sent", not "delivered".
 * QUEUED stays pending until the provider accepts the message.
 */
export function mapSosDeliveryStatus(
  status: string,
): 'pending' | 'sent' | 'delivered' | 'failed' | 'unavailable' {
  switch (status) {
    case 'DELIVERED':
      return 'delivered';
    case 'SENT':
    case 'ACCEPTED':
      return 'sent';
    case 'FAILED':
      return 'failed';
    case 'SKIPPED':
      return 'unavailable';
    default:
      return 'pending';
  }
}

function num(value: { toNumber?: () => number } | number | null | undefined): number | null {
  if (value == null) return null;
  if (typeof value === 'number') return value;
  return value.toNumber?.() ?? Number(value);
}

export async function toSosIncidentDto(
  incident: SOSIncident & {
    responderAssignment?: SosResponderAssignment | null;
    events?: SosIncidentEvent[];
    notifications?: SosContactNotificationRow[];
  },
  options?: { includeEvents?: boolean; includeShareUrl?: boolean },
): Promise<SosIncidentPublicDto> {
  const cfg = await getSosConfig();
  const shareUrl =
    options?.includeShareUrl !== false && incident.locationShareToken
      ? `${cfg.publicShareBaseUrl}/public/sos/${incident.locationShareToken}`
      : null;

  return {
    id: incident.id,
    incidentNumber: incident.incidentNumber,
    status: incident.status,
    incidentType: incident.incidentType,
    severity: incident.severity,
    triggeredByRole: incident.triggeredByRole,
    rideId: incident.rideId,
    customerId: incident.customerId,
    pilotId: incident.pilotId,
    triggerLatitude: num(incident.triggerLatitude),
    triggerLongitude: num(incident.triggerLongitude),
    triggerAccuracy: num(incident.triggerAccuracy),
    triggerLocationAt: incident.triggerLocationAt?.toISOString() ?? null,
    lastLatitude: num(incident.lastLatitude),
    lastLongitude: num(incident.lastLongitude),
    lastLocationAccuracy: num(incident.lastLocationAccuracy),
    lastLocationAt: incident.lastLocationAt?.toISOString() ?? null,
    locationStale: incident.locationStale,
    contactsNotifiedAt: incident.contactsNotifiedAt?.toISOString() ?? null,
    adminAlertedAt: incident.adminAlertedAt?.toISOString() ?? null,
    acknowledgedAt: incident.acknowledgedAt?.toISOString() ?? null,
    resolvedAt: incident.resolvedAt?.toISOString() ?? null,
    closedAt: incident.closedAt?.toISOString() ?? null,
    resolutionReason: incident.resolutionReason,
    createdAt: incident.createdAt.toISOString(),
    updatedAt: incident.updatedAt.toISOString(),
    locationShareUrl: shareUrl,
    contactNotifications: incident.notifications?.map((row) => ({
      id: row.id,
      contactId: row.emergencyContactId,
      contactName: row.emergencyContact?.name ?? null,
      channel: row.channel,
      deliveryStatus: mapSosDeliveryStatus(row.deliveryStatus),
      failureReason: row.failureReason,
      attemptedAt: row.attemptedAt?.toISOString() ?? null,
      deliveredAt: row.deliveredAt?.toISOString() ?? null,
    })),
    assignment: incident.responderAssignment
      ? {
          id: incident.responderAssignment.id,
          pilotId: incident.responderAssignment.pilotId,
          status: incident.responderAssignment.status,
          acceptedAt: incident.responderAssignment.acceptedAt?.toISOString() ?? null,
          enRouteAt: incident.responderAssignment.enRouteAt?.toISOString() ?? null,
          arrivedAt: incident.responderAssignment.arrivedAt?.toISOString() ?? null,
        }
      : null,
    events: options?.includeEvents
      ? (incident.events ?? []).map((e) => ({
          id: e.id,
          eventType: e.eventType,
          actorRole: e.actorRole,
          createdAt: e.createdAt.toISOString(),
          metadata: e.metadata,
        }))
      : undefined,
  };
}

export function generateIncidentNumber(): string {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `SOS${ts}${rand}`;
}

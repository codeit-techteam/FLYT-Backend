import {
  NotificationChannel,
  SosDeliveryStatus,
  SosNotificationType,
  SosStatus,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { emitAdminRealtime, emitRealtime, emitRoomRealtime } from '../../config/realtime';
import { logger } from '../../config/logger';
import { getSmsProvider } from '../../infrastructure/sms';
import { enqueuePush } from '../../infrastructure/queues/notification.queue';
import { recordSosEvent } from './sos.audit';
import { getSosConfig } from './sos.config';

export class SosNotificationService {
  async notifyEmergencyContacts(incidentId: string): Promise<void> {
    const incident = await prisma.sOSIncident.findUnique({ where: { id: incidentId } });
    if (!incident) return;

    const contacts = await prisma.emergencyContact.findMany({
      where: {
        userId: incident.triggeredByUserId,
        notifyOnSos: true,
      },
    });

    const cfg = await getSosConfig();
    const who =
      incident.triggeredByRole === 'PILOT'
        ? 'a FLYT Pilot'
        : incident.triggeredByRole === 'CUSTOMER'
          ? 'a FLYT Customer'
          : 'a FLYT user';

    const lat = incident.lastLatitude ?? incident.triggerLatitude;
    const lng = incident.lastLongitude ?? incident.triggerLongitude;
    const maps =
      lat != null && lng != null
        ? `https://maps.google.com/?q=${Number(lat)},${Number(lng)}`
        : 'Location unavailable';

    const shareUrl =
      incident.locationShareToken &&
      `${cfg.publicShareBaseUrl}/public/sos/${incident.locationShareToken}`;

    for (const contact of contacts) {
      const canShareLive =
        contact.isVerified || contact.allowLiveLink || cfg.allowUnverifiedLiveLink;
      const liveLine =
        canShareLive && shareUrl
          ? `Live location (time-limited): ${shareUrl}`
          : 'Live location link withheld until contact is verified.';

      const message =
        `FLYT SOS ALERT: ${who} triggered an emergency (${incident.incidentNumber}) at ${incident.createdAt.toISOString()}. ` +
        `Last known location: ${maps}. ${liveLine} ` +
        `Please try to reach them and call 112 if needed. Do not reply to this SMS.`;

      const notification = await prisma.sosNotification.create({
        data: {
          incidentId,
          emergencyContactId: contact.id,
          channel: NotificationChannel.SMS,
          notificationType: SosNotificationType.CONTACT_ALERT,
          deliveryStatus: SosDeliveryStatus.QUEUED,
          payload: {
            phone: contact.phone,
            verified: contact.isVerified,
            liveLinkIncluded: Boolean(canShareLive && shareUrl),
          },
        },
      });

      try {
        const result = await getSmsProvider().sendSms(contact.phone, message);
        await prisma.sosNotification.update({
          where: { id: notification.id },
          data: {
            deliveryStatus: SosDeliveryStatus.ACCEPTED,
            providerReference: result.messageId,
            attemptedAt: new Date(),
          },
        });
      } catch (err) {
        logger.error({ err, contactId: contact.id, incidentId }, 'SOS contact SMS failed');
        await prisma.sosNotification.update({
          where: { id: notification.id },
          data: {
            deliveryStatus: SosDeliveryStatus.FAILED,
            attemptedAt: new Date(),
            failureReason: err instanceof Error ? err.message : 'SMS send failed',
          },
        });
      }
    }

    const receipts = await prisma.sosNotification.findMany({
      where: { incidentId, notificationType: SosNotificationType.CONTACT_ALERT },
      select: { deliveryStatus: true },
    });
    const accepted = receipts.filter((row) =>
      row.deliveryStatus === SosDeliveryStatus.ACCEPTED ||
      row.deliveryStatus === SosDeliveryStatus.SENT ||
      row.deliveryStatus === SosDeliveryStatus.DELIVERED,
    ).length;

    await prisma.sOSIncident.update({
      where: { id: incidentId },
      data: {
        // A timestamp means the provider accepted at least one message, not that every contact was delivered.
        contactsNotifiedAt: accepted > 0 ? new Date() : incident.contactsNotifiedAt,
        status:
          accepted > 0 &&
          (incident.status === SosStatus.TRIGGERED ||
            incident.status === SosStatus.INCIDENT_CREATED ||
            incident.status === SosStatus.OPEN)
            ? SosStatus.CONTACTS_NOTIFIED
            : incident.status,
      },
    });

    await recordSosEvent({
      incidentId,
      eventType: accepted > 0 ? 'CONTACTS_NOTIFIED' : 'CONTACTS_NOTIFY_RESULT',
      actorRole: 'SYSTEM',
      metadata: { contactCount: contacts.length, accepted },
    });

    emitRoomRealtime(`sos:incident:${incidentId}`, 'sos:contact', {
      incidentId,
      notified: contacts.length,
    });
  }

  async notifyAdmin(incidentId: string, meta?: { responderConflict?: boolean }): Promise<void> {
    const incident = await prisma.sOSIncident.findUnique({
      where: { id: incidentId },
      include: {
        customer: { include: { user: true } },
        pilot: { include: { user: true } },
      },
    });
    if (!incident) return;

    await prisma.sosNotification.create({
      data: {
        incidentId,
        channel: NotificationChannel.IN_APP,
        notificationType: SosNotificationType.ADMIN_ALERT,
        deliveryStatus: SosDeliveryStatus.DELIVERED,
        attemptedAt: new Date(),
        deliveredAt: new Date(),
        payload: {
          incidentNumber: incident.incidentNumber,
          responderConflict: meta?.responderConflict ?? false,
        },
      },
    });

    // Push to all active admin device tokens
    const admins = await prisma.admin.findMany({
      include: { user: { include: { deviceTokens: { where: { isActive: true } } } } },
    });
    for (const admin of admins) {
      if (!admin.user.deviceTokens.length) continue;
      await enqueuePush({
        userId: admin.userId,
        title: 'FLYT SOS Alert',
        body: `${incident.incidentNumber} — ${incident.triggeredByRole} emergency`,
        data: {
          type: 'sos',
          incidentId: incident.id,
          incidentNumber: incident.incidentNumber,
        },
      }).catch((err) => logger.warn({ err }, 'Admin SOS push enqueue failed'));
    }

    await prisma.sOSIncident.update({
      where: { id: incidentId },
      data: {
        adminAlertedAt: new Date(),
        status:
          incident.status === SosStatus.TRIGGERED ||
          incident.status === SosStatus.INCIDENT_CREATED ||
          incident.status === SosStatus.CONTACTS_NOTIFIED ||
          incident.status === SosStatus.OPEN
            ? SosStatus.ADMIN_ALERTED
            : incident.status,
      },
    });

    await recordSosEvent({
      incidentId,
      eventType: 'ADMIN_ALERTED',
      actorRole: 'SYSTEM',
      metadata: meta ?? {},
    });

    emitAdminRealtime('admin:sos:alert', {
      incidentId: incident.id,
      incidentNumber: incident.incidentNumber,
      triggeredByRole: incident.triggeredByRole,
      incidentType: incident.incidentType,
      rideId: incident.rideId,
      customerId: incident.customerId,
      pilotId: incident.pilotId,
      latitude: incident.lastLatitude ? Number(incident.lastLatitude) : null,
      longitude: incident.lastLongitude ? Number(incident.lastLongitude) : null,
      responderConflict: meta?.responderConflict ?? false,
      createdAt: incident.createdAt.toISOString(),
    });
  }
}

export const sosNotificationService = new SosNotificationService();

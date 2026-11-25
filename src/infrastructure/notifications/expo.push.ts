import { randomUUID } from 'crypto';
import { logger } from '../../config/logger';
import { AppError } from '../../common/errors/AppError';
import type { PushPayload, PushProvider } from './types';

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

/**
 * Expo Push API adapter for ExponentPushToken[...] tokens registered by Expo apps.
 * Prefer this for Customer/Pilot until native FCM device tokens are registered.
 */
export class ExpoPushProvider implements PushProvider {
  readonly name = 'expo';

  async sendToToken(token: string, payload: PushPayload): Promise<{ messageId: string }> {
    if (!isExpoPushToken(token)) {
      throw new AppError('Not an Expo push token', 400, 'BAD_REQUEST');
    }

    const response = await fetch(EXPO_PUSH_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Accept-Encoding': 'gzip, deflate',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        to: token,
        title: payload.title,
        body: payload.body,
        data: payload.data ?? {},
        sound: 'default',
        priority: 'high',
        channelId: payload.data?.type?.startsWith('scheduled')
          ? 'scheduled-rides'
          : 'ride-updates',
      }),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      logger.error({ status: response.status, body: text.slice(0, 300) }, 'Expo push HTTP failed');
      throw new AppError('Push notification failed', 502, 'INTERNAL_ERROR');
    }

    const json = (await response.json()) as {
      data?: { status?: string; id?: string; details?: { error?: string } } | Array<{
        status?: string;
        id?: string;
        details?: { error?: string };
      }>;
    };

    const ticket = Array.isArray(json.data) ? json.data[0] : json.data;
    if (!ticket || ticket.status === 'error') {
      const errCode = ticket?.details?.error ?? 'unknown';
      logger.error({ errCode, tokenPrefix: token.slice(0, 18) }, 'Expo push ticket error');
      if (errCode === 'DeviceNotRegistered') {
        throw new Error('UNREGISTERED');
      }
      throw new AppError('Push notification failed', 502, 'INTERNAL_ERROR');
    }

    return { messageId: ticket.id ?? randomUUID() };
  }

  async sendToTokens(
    tokens: string[],
    payload: PushPayload,
  ): Promise<{ successCount: number; invalidTokens?: string[] }> {
    let successCount = 0;
    const invalidTokens: string[] = [];
    for (const token of tokens) {
      try {
        await this.sendToToken(token, payload);
        successCount += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('UNREGISTERED') || msg.includes('DeviceNotRegistered')) {
          invalidTokens.push(token);
        }
      }
    }
    return { successCount, invalidTokens };
  }
}

export function isExpoPushToken(token: string): boolean {
  return (
    token.startsWith('ExponentPushToken[') ||
    token.startsWith('ExpoPushToken[')
  );
}

import { logger } from '../../config/logger';
import { DevelopmentPushProvider } from './development.push';
import { ExpoPushProvider, isExpoPushToken } from './expo.push';
import { FirebasePushProvider } from './firebase.push';
import type { PushPayload, PushProvider } from './types';

/**
 * Routes each device token to the correct transport:
 * - Expo tokens → Expo Push API
 * - Other tokens → Firebase (when configured) or development logger
 */
export class CompositePushProvider implements PushProvider {
  readonly name = 'composite';
  private expo = new ExpoPushProvider();
  private fcm: PushProvider;
  private fallback = new DevelopmentPushProvider();

  constructor(preferFirebase: boolean) {
    this.fcm = preferFirebase ? new FirebasePushProvider() : this.fallback;
  }

  async sendToToken(token: string, payload: PushPayload): Promise<{ messageId: string }> {
    if (isExpoPushToken(token)) {
      return this.expo.sendToToken(token, payload);
    }
    try {
      return await this.fcm.sendToToken(token, payload);
    } catch (err) {
      if (this.fcm.name === 'firebase') throw err;
      return this.fallback.sendToToken(token, payload);
    }
  }

  async sendToTokens(
    tokens: string[],
    payload: PushPayload,
  ): Promise<{ successCount: number; invalidTokens?: string[] }> {
    const expoTokens = tokens.filter(isExpoPushToken);
    const nativeTokens = tokens.filter((t) => !isExpoPushToken(t));

    const [expoResult, nativeResult] = await Promise.all([
      expoTokens.length
        ? this.expo.sendToTokens(expoTokens, payload)
        : Promise.resolve({ successCount: 0, invalidTokens: [] as string[] }),
      nativeTokens.length
        ? this.fcm.sendToTokens(nativeTokens, payload).catch((err) => {
            logger.warn({ err, count: nativeTokens.length }, 'Native push batch failed');
            return { successCount: 0, invalidTokens: [] as string[] };
          })
        : Promise.resolve({ successCount: 0, invalidTokens: [] as string[] }),
    ]);

    return {
      successCount: expoResult.successCount + nativeResult.successCount,
      invalidTokens: [
        ...(expoResult.invalidTokens ?? []),
        ...(nativeResult.invalidTokens ?? []),
      ],
    };
  }
}

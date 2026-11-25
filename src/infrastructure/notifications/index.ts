import { env } from '../../config/env';
import { CompositePushProvider } from './composite.push';
import { DevelopmentPushProvider } from './development.push';
import { FirebasePushProvider } from './firebase.push';
import type { PushProvider } from './types';

let provider: PushProvider | null = null;

export function getPushProvider(): PushProvider {
  if (!provider) {
    const mode = env().PUSH_PROVIDER;
    if (mode === 'firebase') {
      // Composite: Expo app tokens via Expo Push API; native FCM via Firebase.
      provider = new CompositePushProvider(true);
    } else if (mode === 'expo') {
      provider = new CompositePushProvider(false);
    } else {
      provider = new DevelopmentPushProvider();
    }
  }
  return provider;
}

/** Test helper — reset singleton between suites. */
export function resetPushProviderForTests(): void {
  provider = null;
}

export type { PushProvider, PushPayload } from './types';
export { FirebasePushProvider } from './firebase.push';
export { ExpoPushProvider, isExpoPushToken } from './expo.push';

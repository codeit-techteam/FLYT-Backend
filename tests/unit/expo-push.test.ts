import { describe, expect, it } from 'vitest';
import { isExpoPushToken } from '../../src/infrastructure/notifications/expo.push';

describe('Expo push token detection', () => {
  it('recognizes ExponentPushToken', () => {
    expect(isExpoPushToken('ExponentPushToken[abcdef]')).toBe(true);
  });

  it('recognizes ExpoPushToken', () => {
    expect(isExpoPushToken('ExpoPushToken[xyz]')).toBe(true);
  });

  it('rejects native FCM-looking tokens', () => {
    expect(isExpoPushToken('dGVzdC1mY20tdG9rZW4tbm90LWV4cG8')).toBe(false);
  });
});

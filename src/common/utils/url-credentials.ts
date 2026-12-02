/**
 * Decode a userinfo credential taken from `new URL(...)`.
 *
 * WHATWG URL parsing percent-encodes characters in the password that are
 * outside the userinfo set — e.g. a trailing `=` in an Azure Redis key
 * becomes `%3D`. Passing the raw `url.password` to ioredis/BullMQ therefore
 * sends the encoded form and the server replies WRONGPASS. Credentials from
 * discrete env vars (e.g. REDIS_PASSWORD) are NOT URL-encoded and must not
 * be passed through this helper.
 */
export function decodeUrlCredential(value: string | undefined | null): string | undefined {
  if (!value) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

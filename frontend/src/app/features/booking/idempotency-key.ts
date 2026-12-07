/**
 * A random UUID (v4) for a booking's `Idempotency-Key`.
 *
 * `crypto.randomUUID()` exists only in secure contexts: on a plain-HTTP origin other than
 * localhost (the compose stack opened from a phone on the LAN) it is undefined, and calling it
 * threw before the booking was sent, leaving the submit button disabled. `getRandomValues()` is
 * available everywhere, so the key is built from it there.
 */
export function newIdempotencyKey(cryptoApi: Crypto = crypto): string {
  if (typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // RFC 4122 variant
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

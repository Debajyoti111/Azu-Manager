import { err, ok, type Result } from '../result.js';
import { validation, type ValidationError } from '../errors.js';

declare const idBrand: unique symbol;
/** UUIDv7, lower-case, hyphenated. */
export type EntityId = string & { readonly [idBrand]: true };

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function parseEntityId(text: string): Result<EntityId, ValidationError> {
  return UUID_V7.test(text) ? ok(text as EntityId) : err(validation('id', 'not a UUIDv7'));
}

/**
 * Builds a UUIDv7 from a millisecond timestamp and 10 random bytes (RFC 9562 §5.7).
 * Randomness is supplied by the caller so core never calls a random source itself.
 */
export function uuidV7(unixMs: number, random: Uint8Array): EntityId {
  if (random.length < 10) throw new RangeError('uuidV7 needs 10 random bytes');
  const b = new Uint8Array(16);
  let ms = Math.floor(unixMs);
  for (let i = 5; i >= 0; i--) {
    b[i] = ms % 256;
    ms = Math.floor(ms / 256);
  }
  b.set(random.subarray(0, 10), 6);
  b[6] = 0x70 | ((b[6] ?? 0) & 0x0f);
  b[8] = 0x80 | ((b[8] ?? 0) & 0x3f);
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` as EntityId;
}

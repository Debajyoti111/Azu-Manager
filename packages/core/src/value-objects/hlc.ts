import { err, ok, type Result } from '../result.js';
import { validation, type ValidationError } from '../errors.js';

declare const hlcBrand: unique symbol;
/**
 * Hybrid Logical Clock: "<physicalMs:13 digits>-<counter:4 hex>-<deviceId>".
 * Plain string order is the causal/total order (DESIGN.md §4.1), so SQL can compare it too.
 */
export type Hlc = string & { readonly [hlcBrand]: true };

export interface HlcParts {
  readonly physicalMs: number;
  readonly counter: number;
  readonly deviceId: string;
}

const MAX_COUNTER = 0xffff;
const PATTERN = /^(\d{13})-([0-9a-f]{4})-([0-9a-z-]{1,64})$/;

export function formatHlc(p: HlcParts): Hlc {
  return `${String(p.physicalMs).padStart(13, '0')}-${p.counter.toString(16).padStart(4, '0')}-${p.deviceId}` as Hlc;
}

export function parseHlc(text: string): Result<HlcParts, ValidationError> {
  const m = PATTERN.exec(text);
  if (!m) return err(validation('hlc', `malformed HLC: ${text}`));
  return ok({ physicalMs: Number(m[1]), counter: parseInt(m[2] ?? '0', 16), deviceId: m[3] ?? '' });
}

function advance(physicalMs: number, counter: number, deviceId: string): Hlc {
  // A counter overflow borrows the next millisecond instead of failing, keeping order strict.
  if (counter > MAX_COUNTER) return formatHlc({ physicalMs: physicalMs + 1, counter: 0, deviceId });
  return formatHlc({ physicalMs, counter, deviceId });
}

/** Next local event. `last` is the device's previous HLC (persisted in device_state). */
export function tickHlc(last: HlcParts, nowMs: number): Hlc {
  const physical = Math.max(last.physicalMs, Math.floor(nowMs));
  const counter = physical === last.physicalMs ? last.counter + 1 : 0;
  return advance(physical, counter, last.deviceId);
}

/** Merge a remote HLC (sync, Phase 7) so the next local event orders after it. */
export function receiveHlc(local: HlcParts, remote: HlcParts, nowMs: number): Hlc {
  const physical = Math.max(local.physicalMs, remote.physicalMs, Math.floor(nowMs));
  let counter: number;
  if (physical === local.physicalMs && physical === remote.physicalMs)
    counter = Math.max(local.counter, remote.counter) + 1;
  else if (physical === local.physicalMs) counter = local.counter + 1;
  else if (physical === remote.physicalMs) counter = remote.counter + 1;
  else counter = 0;
  return advance(physical, counter, local.deviceId);
}

export const compareHlc = (a: Hlc, b: Hlc): number => (a < b ? -1 : a > b ? 1 : 0);

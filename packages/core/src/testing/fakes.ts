import type { ClockPort } from '../ports/clock.js';
import type { IdPort } from '../ports/id.js';
import { uuidV7, type EntityId } from '../value-objects/entity-id.js';
import type { IanaTimezone } from '../value-objects/timezone.js';

/** A clock tests can set and advance. */
export class FakeClock implements ClockPort {
  constructor(
    private nowMs: number,
    private zone: IanaTimezone = 'UTC' as IanaTimezone,
  ) {}
  nowUtcMs(): number {
    return this.nowMs;
  }
  currentTimezone(): IanaTimezone {
    return this.zone;
  }
  set(ms: number): void {
    this.nowMs = ms;
  }
  advance(ms: number): void {
    this.nowMs += ms;
  }
  setZone(zone: IanaTimezone): void {
    this.zone = zone;
  }
}

/** Deterministic ids: same seed, same sequence (mulberry32). */
export class SeededIds implements IdPort {
  private state: number;
  constructor(
    seed: number,
    private readonly clock: ClockPort,
  ) {
    this.state = seed >>> 0;
  }
  private nextByte(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) & 0xff;
  }
  private bytes(n: number): Uint8Array {
    return Uint8Array.from({ length: n }, () => this.nextByte());
  }
  newId(): EntityId {
    return uuidV7(this.clock.nowUtcMs(), this.bytes(10));
  }
  newDeviceId(): string {
    return Array.from(this.bytes(8), (b) => b.toString(16).padStart(2, '0')).join('');
  }
}

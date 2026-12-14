import type { IanaTimezone } from '../value-objects/timezone.js';

/** The only source of "now" in core (DESIGN.md §2). */
export interface ClockPort {
  nowUtcMs(): number;
  /** Device's current IANA zone; tasks float with it unless pinned (§6.2). */
  currentTimezone(): IanaTimezone;
}

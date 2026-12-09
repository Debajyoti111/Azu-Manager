import type { EntityId } from '../value-objects/entity-id.js';

/** The only source of randomness in core (DESIGN.md §2): ids and the HLC device id. */
export interface IdPort {
  newId(): EntityId;
  newDeviceId(): string;
}

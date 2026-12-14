import { err, ok, type Result } from '../result.js';
import { validation, type ValidationError } from '../errors.js';
import type { CivilDate } from '../value-objects/civil-date.js';
import type { EntityId } from '../value-objects/entity-id.js';
import type { WallTime } from '../value-objects/wall-time.js';
import type { TaskSchedule } from './task.js';
import type { SyncMeta } from './sync-meta.js';

export type ReminderDelivery = 'notification' | 'alarm';
export type ReminderTrigger =
  | { readonly mode: 'at_start' }
  | { readonly mode: 'minutes_before'; readonly offsetMinutes: number }
  | { readonly mode: 'at_due' }
  /** customDate null: on every due day of a habit, or on the task's own date. */
  | {
      readonly mode: 'custom_time';
      readonly customDate: CivilDate | null;
      readonly customTime: WallTime;
    };

export interface Reminder extends SyncMeta {
  readonly id: EntityId;
  /** Phase 1 has task reminders only (§8.1.1). */
  readonly targetType: 'task';
  readonly targetId: EntityId;
  readonly delivery: ReminderDelivery;
  readonly trigger: ReminderTrigger;
  readonly snoozeMinutes: number;
  readonly enabled: boolean;
}

export const MAX_OFFSET_MINUTES = 10_080;

/** The §4.2 validation rules: a reminder must have a time it can actually fire at. */
export function validateReminderFor(
  schedule: TaskSchedule,
  trigger: ReminderTrigger,
  snoozeMinutes: number,
): Result<ReminderTrigger, ValidationError> {
  if (!Number.isInteger(snoozeMinutes) || snoozeMinutes < 1 || snoozeMinutes > 1440)
    return err(validation('snoozeMinutes', 'snooze must be 1 to 1440 minutes'));
  if (schedule.horizon === 'unscheduled')
    return err(validation('trigger', 'give the task a date before adding a reminder'));

  const hasStart =
    schedule.horizon === 'intraday' ||
    ((schedule.horizon === 'dated' || schedule.horizon === 'long_term') &&
      schedule.startTime !== null);

  switch (trigger.mode) {
    case 'at_start':
      return hasStart
        ? ok(trigger)
        : err(validation('trigger', 'this task has no start time; pick a time instead'));
    case 'minutes_before':
      if (
        !Number.isInteger(trigger.offsetMinutes) ||
        trigger.offsetMinutes < 0 ||
        trigger.offsetMinutes > MAX_OFFSET_MINUTES
      )
        return err(validation('offsetMinutes', 'offset must be 0 to 10080 minutes'));
      return hasStart
        ? ok(trigger)
        : err(validation('trigger', 'this task has no start time; pick a time instead'));
    case 'at_due':
      return schedule.horizon === 'long_term' && schedule.dueTime !== null
        ? ok(trigger)
        : err(validation('trigger', 'only a multi-day task with a due time has a due time'));
    case 'custom_time':
      if (schedule.kind === 'recurring' && trigger.customDate !== null)
        return err(
          validation('customDate', 'a habit reminder repeats on its days; leave the date empty'),
        );
      return ok(trigger);
  }
}

import { type CivilDate, describeDate, maskDays, type Task, type TaskSchedule } from '@azu/core';
import { describeTrigger, type ReminderPick } from './reminders.js';

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

const listed = (parts: readonly string[]): string =>
  parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1) ?? ''}`;

const firstDay = (s: TaskSchedule): CivilDate | null =>
  s.horizon === 'dated' ? s.date : s.horizon === 'long_term' ? s.dateRange.start : null;

function repeats(s: Extract<TaskSchedule, { kind: 'recurring' }>): string {
  const days = maskDays(s.weekdays).map((d) => DAY[d]);
  const which =
    days.length === 7
      ? 'every day'
      : `every ${days.length > 1 ? `${days.slice(0, -1).join(', ')} and ` : ''}${days.at(-1) ?? ''}`;
  if (!s.activeDateRange) return which;
  return `${which} from ${describeDate(s.activeDateRange.start)} to ${describeDate(s.activeDateRange.end)}`;
}

/** Said above the Add button: where the new item will be, and what will remind of it. */
export function whatHappens({
  name,
  schedule,
  today,
  project,
  reminders,
  silent,
}: {
  /** The name without the date and time that were typed with it, when there were any. */
  readonly name?: string | undefined;
  readonly schedule: TaskSchedule;
  readonly today: CivilDate;
  readonly project: string | undefined;
  readonly reminders: readonly ReminderPick[];
  /** Why one of them can not be set yet. */
  readonly silent: string | null;
}): string {
  const said: string[] = name === undefined ? [] : [`Named “${name}”.`];
  if (schedule.kind === 'recurring') said.push(`Shows on Today ${repeats(schedule)}.`);
  else {
    const day = firstDay(schedule);
    if (day === null) said.push('No date, so it goes to your Inbox.');
    else if (day > today)
      said.push(`Goes to your Inbox, under Planned, until ${describeDate(day)}.`);
    else if (day === today) said.push('Shows on Today.');
    else said.push('That day has passed, so it shows as overdue.');
  }
  if (project) said.push(`Also in ${project}.`);
  const of = (delivery: ReminderPick['delivery']) =>
    reminders.filter((r) => r.delivery === delivery).map((r) => describeTrigger(r.trigger));
  const [notes, alarms] = [of('notification'), of('alarm')];
  if (notes.length) said.push(`A notification ${listed(notes)}.`);
  if (alarms.length) said.push(`An alarm rings ${listed(alarms)}, until you stop it.`);
  if (silent) said.push(`A reminder is not set yet: ${silent}.`);
  return said.join(' ');
}

/** Where a task that was just saved is now. */
export function placeOf(
  task: Task,
  today: CivilDate,
): { readonly place: 'habits' | 'inbox' | 'today' | 'past'; readonly text: string } {
  const name = `“${task.title}”`;
  if (task.schedule.kind === 'recurring')
    return { place: 'habits', text: `${name} is added. All your habits are under Habits.` };
  const day = firstDay(task.schedule);
  if (day === null) return { place: 'inbox', text: `${name} has no date, so it is in your Inbox.` };
  if (day > today)
    return {
      place: 'inbox',
      text: `${name} is planned for ${describeDate(day)}. Until then it is in your Inbox.`,
    };
  return day === today
    ? { place: 'today', text: `${name} is on Today.` }
    : { place: 'past', text: `${name} is on Today, under Overdue.` };
}

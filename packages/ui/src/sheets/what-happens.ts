import {
  type CivilDate,
  describeDate,
  maskDays,
  type ReminderDelivery,
  type Task,
  type TaskSchedule,
} from '@azu/core';

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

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
  delivery,
  lead,
}: {
  /** The name without the date and time that were typed with it, when there were any. */
  readonly name?: string | undefined;
  readonly schedule: TaskSchedule;
  readonly today: CivilDate;
  readonly project: string | undefined;
  readonly delivery: ReminderDelivery | 'none';
  readonly lead: number;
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
  if (delivery !== 'none') {
    const at = lead === 0 ? 'at the start' : `${String(lead)} min before`;
    said.push(
      delivery === 'alarm' ? `An alarm rings ${at}, until you stop it.` : `One notification ${at}.`,
    );
  }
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

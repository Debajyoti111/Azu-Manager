import { civilDateParts, type CivilDate, diffDays, type ProjectDates, weekdayOf } from '@azu/core';

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;
const DAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export const dayName = (d: CivilDate): string => DAYS[weekdayOf(d)];
export const monthYear = (d: CivilDate): string => {
  const { year, month } = civilDateParts(d);
  return `${MONTHS[month - 1] ?? ''} ${String(year)}`;
};

/** "23 Dec", with the year when the day is too far away to be sure which one is meant. */
export function shortDate(d: CivilDate, today: CivilDate): string {
  const { year, month, day } = civilDateParts(d);
  const near = Math.abs(diffDays(today, d)) < 180;
  const text = `${String(day)} ${(MONTHS[month - 1] ?? '').slice(0, 3)}`;
  return near ? text : `${text} ${String(year)}`;
}

/** "Today", "Yesterday", a weekday within the last week, then the date. */
export function relativeDay(d: CivilDate, today: CivilDate): string {
  const days = diffDays(today, d);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days > 1 && days < 7) return dayName(d);
  return shortDate(d, today);
}

const MINUTE = 60_000;
const pad = (n: number) => String(n).padStart(2, '0');

/** When something was last changed, for a card. */
export function ago(utcMs: number, now: number, today: CivilDate): string {
  const minutes = Math.floor((now - utcMs) / MINUTE);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${String(minutes)} min ago`;
  const at = new Date(utcMs);
  const day =
    `${String(at.getFullYear())}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}` as CivilDate;
  if (minutes < 60 * 12 && day === today) return `${String(Math.floor(minutes / 60))} h ago`;
  return relativeDay(day, today);
}

/** Where a project stands on the calendar, in a few words. */
export function timeLeft(dates: ProjectDates, today: CivilDate): string {
  if (dates.start > today) return `Starts ${shortDate(dates.start, today)}`;
  if (dates.end === null) return 'Ongoing';
  const days = diffDays(dates.end, today);
  if (days < 0) return `Ended ${shortDate(dates.end, today)}`;
  if (days === 0) return 'Last day';
  if (days <= 14) return days === 1 ? '1 day left' : `${String(days)} days left`;
  return `Until ${shortDate(dates.end, today)}`;
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${String(Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1) : String(Math.round(mb))} MB`;
}

export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${String(n)} ${n === 1 ? one : many}`;

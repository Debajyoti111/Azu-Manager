import {
  ALL_DAYS,
  unwrap,
  weekdayMaskFromDays,
  type TesterFacts,
  type WeekdayMask,
} from '@azu/core';
import type { AzuApi, DeviceInfo } from './api.js';

export interface SampleHabit {
  readonly title: string;
  readonly days: string;
  readonly mask: WeekdayMask;
}

/** The onboarding offer (§11.1 item 8): small, flexible habits the user can keep or remove. */
export const SAMPLE_HABITS: readonly SampleHabit[] = [
  { title: 'Drink a glass of water', days: 'Every day', mask: ALL_DAYS },
  { title: 'Stretch for 5 minutes', days: 'Every day', mask: ALL_DAYS },
  { title: 'Read 10 pages', days: 'Every day', mask: ALL_DAYS },
  {
    title: 'Walk for 20 minutes',
    days: 'Mon, Wed, Fri',
    mask: unwrap(weekdayMaskFromDays([1, 3, 5])),
  },
];

/** Adds the picked habits; returns how many failed (each is its own transaction). */
export async function addSampleHabits(
  api: AzuApi,
  picked: readonly SampleHabit[],
): Promise<number> {
  let failed = 0;
  // One after another: each is a write transaction, and the database has one writer.
  for (const h of picked) {
    const r = await api.createTask({
      title: h.title,
      schedule: { kind: 'recurring', horizon: 'flexible', weekdays: h.mask, activeDateRange: null },
    });
    if (!r.ok) failed++;
  }
  return failed;
}

/**
 * Makers that dontkillmyapp.com ranks as killing background apps (§8.1.1 item 6); their
 * users get the battery tip in onboarding and in "Reminders not arriving?".
 */
const AGGRESSIVE = [
  'huawei',
  'honor',
  'xiaomi',
  'oneplus',
  'samsung',
  'oppo',
  'vivo',
  'realme',
  'meizu',
  'asus',
];

export function batteryTipFor(maker: string): string | null {
  const m = maker.trim().toLowerCase();
  return AGGRESSIVE.includes(m) ? `dontkillmyapp.com/${m}` : null;
}

const pad = (n: number) => String(n).padStart(2, '0');

function localStamp(utc: number): string {
  const d = new Date(utc);
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * The "Share tester report" text (§11.1): version, phone, active days and reminder timing.
 * It is built only from counts and times, so no task title can reach it.
 */
export function testerReportText(
  facts: TesterFacts,
  appVersion: string,
  device: DeviceInfo | null,
): string {
  const lines = [
    'Azu Manager tester report',
    `App version: ${appVersion}`,
    device ? `Phone: ${device.maker}, Android ${device.osVersion}` : 'Phone: unknown',
    `Days with something completed (last 30): ${String(facts.activeDays)}`,
    `Late reminders (over 2 minutes): ${String(facts.late.length)}`,
    ...facts.late.map((l) => `  ${localStamp(l.fireAtUtc)}, ${String(l.delayMinutes)} min late`),
    `Missed reminders: ${String(facts.missed.length)}`,
    ...facts.missed.map((m) => `  ${localStamp(m.fireAtUtc)}`),
  ];
  return lines.join('\n');
}

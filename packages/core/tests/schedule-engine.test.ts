import { describe, expect, it } from 'vitest';
import {
  buildToday,
  effectiveToday,
  expandReminderWindow,
  isRecurringDueOn,
  localToUtc,
  newSyncMeta,
  occurrenceKey,
  utcToLocal,
  type Reminder,
  type ReminderTrigger,
  type Task,
  type TaskOccurrence,
} from '../src/index.js';
import { HLC, at, d, id, mask, t, task, tz } from './helpers.js';

const UTC = tz('UTC');

describe('weekday recurrence', () => {
  const gym = task({
    kind: 'recurring',
    horizon: 'intraday',
    weekdays: mask(1, 3, 5),
    startTime: t('07:00'),
    endTime: null,
    activeDateRange: null,
  });
  it('is due only on its weekdays', () => {
    expect(isRecurringDueOn(gym, d('2026-12-07'))).toBe(true); // Mon
    expect(isRecurringDueOn(gym, d('2026-12-08'))).toBe(false); // Tue
    expect(isRecurringDueOn(gym, d('2026-12-11'))).toBe(true); // Fri
  });
  it('respects the active range and paused status', () => {
    const ranged = task({
      ...gym.schedule,
      activeDateRange: { start: d('2026-12-08'), end: d('2026-12-31') },
    } as Task['schedule']);
    expect(isRecurringDueOn(ranged, d('2026-12-07'))).toBe(false);
    expect(isRecurringDueOn(ranged, d('2026-12-09'))).toBe(true);
    expect(isRecurringDueOn(ranged, d('2027-01-04'))).toBe(false);
    expect(isRecurringDueOn({ ...gym, status: 'paused' }, d('2026-12-07'))).toBe(false);
    expect(isRecurringDueOn({ ...gym, deletedAtUtc: 1 }, d('2026-12-07'))).toBe(false);
  });
});

describe('Today and dayStartsAt', () => {
  const london = tz('Europe/London');
  it('treats the small hours as the previous day', () => {
    expect(effectiveToday(at('2026-12-10T02:30:00Z'), london, t('03:00'))).toBe('2026-12-09');
    expect(effectiveToday(at('2026-12-10T03:00:00Z'), london, t('03:00'))).toBe('2026-12-10');
    expect(effectiveToday(at('2026-12-10T02:30:00Z'), london, t('00:00'))).toBe('2026-12-10');
  });
  it('uses the device zone, not UTC', () => {
    // 23:30 UTC on the 9th is 05:00 on the 10th in Kolkata.
    expect(effectiveToday(at('2026-12-09T23:30:00Z'), tz('Asia/Kolkata'), t('04:00'))).toBe(
      '2026-12-10',
    );
  });

  const today = d('2026-12-09'); // Wednesday
  const habitTimed = task(
    {
      kind: 'recurring',
      horizon: 'intraday',
      weekdays: mask(3),
      startTime: t('07:00'),
      endTime: t('08:00'),
      activeDateRange: null,
    },
    { title: 'gym' },
  );
  const habitAnytime = task(
    {
      kind: 'recurring',
      horizon: 'flexible',
      weekdays: mask(0, 1, 2, 3, 4, 5, 6),
      activeDateRange: null,
    },
    { title: 'read' },
  );
  const habitDone = task(
    { kind: 'recurring', horizon: 'flexible', weekdays: mask(3), activeDateRange: null },
    { title: 'water' },
  );
  const notToday = task({
    kind: 'recurring',
    horizon: 'flexible',
    weekdays: mask(4),
    activeDateRange: null,
  });
  const datedTimed = task(
    { kind: 'once', horizon: 'dated', date: today, startTime: t('06:00'), endTime: null },
    { title: 'call' },
  );
  const datedUntimed = task(
    { kind: 'once', horizon: 'dated', date: today, startTime: null, endTime: null },
    { title: 'bank' },
  );
  const overdueDated = task({
    kind: 'once',
    horizon: 'dated',
    date: d('2026-12-08'),
    startTime: null,
    endTime: null,
  });
  const overdueLong = task({
    kind: 'once',
    horizon: 'long_term',
    dateRange: { start: d('2026-12-01'), end: d('2026-12-08') },
    startTime: null,
    endTime: null,
    dueTime: null,
  });
  const longSpanning = task(
    {
      kind: 'once',
      horizon: 'long_term',
      dateRange: { start: d('2026-12-01'), end: d('2026-12-20') },
      startTime: null,
      endTime: null,
      dueTime: null,
    },
    { title: 'essay' },
  );
  const completedPast = task(
    { kind: 'once', horizon: 'dated', date: d('2026-12-01'), startTime: null, endTime: null },
    { status: 'completed', completedAtUtc: 1 },
  );
  const cancelledPast = task(
    { kind: 'once', horizon: 'dated', date: d('2026-12-01'), startTime: null, endTime: null },
    { status: 'cancelled' },
  );
  const inbox = task({ kind: 'once', horizon: 'unscheduled' });
  const occ: TaskOccurrence = {
    ...newSyncMeta(0, HLC),
    id: id(),
    taskId: habitDone.id,
    occurrenceDate: today,
    state: 'done',
    completedAtUtc: 0,
  };

  const view = buildToday(
    [
      habitTimed,
      habitAnytime,
      habitDone,
      notToday,
      datedTimed,
      datedUntimed,
      overdueDated,
      overdueLong,
      longSpanning,
      completedPast,
      cancelledPast,
      inbox,
    ],
    new Map([[habitDone.id, occ]]),
    today,
  );

  it('groups items and orders timed ones by time', () => {
    expect(view.timed.map((i) => i.task.title)).toEqual(['call', 'gym']);
    expect(view.anytime.map((i) => i.task.title).sort()).toEqual(['bank', 'essay', 'read']);
    expect(view.done.map((i) => i.task.title)).toEqual(['water']);
  });
  it('lists open past tasks as overdue, never completed or cancelled ones', () => {
    expect(view.overdue.map((x) => x.id).sort()).toEqual([overdueDated.id, overdueLong.id].sort());
    const all = [
      ...view.overdue.map((x) => x.id),
      ...[...view.timed, ...view.anytime, ...view.done].map((i) => i.task.id),
    ];
    expect(all).not.toContain(completedPast.id);
    expect(all).not.toContain(cancelledPast.id);
    expect(all).not.toContain(inbox.id);
    expect(all).not.toContain(notToday.id);
  });
});

describe('DST resolution (§6.2)', () => {
  const cases: [string, string, string, string][] = [
    // zone, date, wall time, expected UTC instant
    ['America/New_York', '2026-03-08', '02:30', '2026-03-08T07:00:00Z'], // gap -> 03:00 EDT
    ['America/New_York', '2026-11-01', '01:30', '2026-11-01T05:30:00Z'], // overlap -> first (EDT)
    ['Europe/London', '2026-03-29', '01:30', '2026-03-29T01:00:00Z'], // gap -> 02:00 BST
    ['Europe/London', '2026-10-25', '01:30', '2026-10-25T00:30:00Z'], // overlap -> first (BST)
    ['Australia/Lord_Howe', '2026-10-04', '02:15', '2026-10-03T15:30:00Z'], // 30-min gap -> 02:30 (+11)
    ['Australia/Lord_Howe', '2026-04-05', '01:45', '2026-04-04T14:45:00Z'], // 30-min overlap -> first (+11)
    ['Asia/Kolkata', '2026-03-08', '02:30', '2026-03-07T21:00:00Z'], // no DST
  ];
  it.each(cases)('%s %s %s', (zone, date, time, expected) => {
    expect(new Date(localToUtc(d(date), t(time), tz(zone))).toISOString()).toBe(
      new Date(expected).toISOString(),
    );
  });
  it('round-trips ordinary times', () => {
    const z = tz('Europe/London');
    const ms = localToUtc(d('2026-07-01'), t('09:15'), z);
    expect(utcToLocal(ms, z)).toEqual({ date: '2026-07-01', minutes: 9 * 60 + 15 });
  });
});

describe('reminder window', () => {
  const reminder = (
    taskId: Task['id'],
    trigger: ReminderTrigger,
    extra: Partial<Reminder> = {},
  ): Reminder => ({
    ...newSyncMeta(0, HLC),
    id: id(),
    targetType: 'task',
    targetId: taskId,
    delivery: 'notification',
    trigger,
    snoozeMinutes: 10,
    enabled: true,
    ...extra,
  });

  it('expands a habit over its due days in the 7-day window, skipping done and skipped days', () => {
    const habit = task({
      kind: 'recurring',
      horizon: 'intraday',
      weekdays: mask(1, 3, 5),
      startTime: t('07:00'),
      endTime: null,
      activeDateRange: null,
    });
    const r = reminder(habit.id, { mode: 'at_start' });
    const out = expandReminderWindow({
      reminders: [r],
      tasks: new Map([[habit.id, habit]]),
      closedOccurrences: new Set([`${habit.id}:2026-12-09`]),
      fromUtcMs: at('2026-12-07T00:00:00Z'),
      zone: UTC,
    });
    expect(out.map((f) => f.occurrenceKey)).toEqual([
      occurrenceKey(habit.id, d('2026-12-07'), t('07:00')),
      occurrenceKey(habit.id, d('2026-12-11'), t('07:00')),
    ]);
  });

  it('fires minutes before, at due, and at a custom time; drops past and closed tasks', () => {
    const dated = task({
      kind: 'once',
      horizon: 'dated',
      date: d('2026-12-10'),
      startTime: t('09:00'),
      endTime: null,
    });
    const long = task({
      kind: 'once',
      horizon: 'long_term',
      dateRange: { start: d('2026-12-08'), end: d('2026-12-12') },
      startTime: null,
      endTime: null,
      dueTime: t('17:00'),
    });
    const done = task(
      {
        kind: 'once',
        horizon: 'dated',
        date: d('2026-12-10'),
        startTime: t('09:00'),
        endTime: null,
      },
      { status: 'completed', completedAtUtc: 1 },
    );
    const flexible = task({
      kind: 'recurring',
      horizon: 'flexible',
      weekdays: mask(4),
      activeDateRange: null,
    });
    const rs = [
      reminder(dated.id, { mode: 'minutes_before', offsetMinutes: 30 }),
      reminder(long.id, { mode: 'at_due' }, { delivery: 'alarm' }),
      reminder(done.id, { mode: 'at_start' }),
      reminder(flexible.id, { mode: 'custom_time', customDate: null, customTime: t('20:00') }),
      reminder(dated.id, { mode: 'at_start' }, { enabled: false }),
    ];
    const out = expandReminderWindow({
      reminders: rs,
      tasks: new Map([dated, long, done, flexible].map((x) => [x.id, x])),
      closedOccurrences: new Set(),
      fromUtcMs: at('2026-12-09T12:00:00Z'),
      zone: UTC,
    });
    expect(out.map((f) => new Date(f.fireAtUtc).toISOString())).toEqual([
      '2026-12-10T08:30:00.000Z',
      '2026-12-10T20:00:00.000Z',
      '2026-12-12T17:00:00.000Z',
    ]);
    expect(out[2]?.delivery).toBe('alarm');
  });

  it('fires at the end and after the start, past midnight too, but not for a day that is done', () => {
    const habit = task({
      kind: 'recurring',
      horizon: 'intraday',
      weekdays: mask(0, 1, 2, 3, 4, 5, 6),
      startTime: t('22:00'),
      endTime: t('23:00'),
      activeDateRange: null,
    });
    const days = task({
      kind: 'once',
      horizon: 'long_term',
      dateRange: { start: d('2026-12-08'), end: d('2026-12-10') },
      startTime: t('09:00'),
      endTime: t('10:00'),
      dueTime: null,
    });
    const run = (done: string[]) =>
      expandReminderWindow({
        reminders: [
          reminder(habit.id, { mode: 'at_due' }),
          reminder(habit.id, { mode: 'minutes_after', offsetMinutes: 1440 }),
          reminder(habit.id, { mode: 'minutes_after', offsetMinutes: 180 }),
          reminder(days.id, { mode: 'at_due' }),
        ],
        tasks: new Map([habit, days].map((x) => [x.id, x])),
        closedOccurrences: new Set(done.map((x) => `${habit.id}:${x}`)),
        fromUtcMs: at('2026-12-09T00:30:00Z'),
        zone: UTC,
        days: 1,
      }).map((f) => new Date(f.fireAtUtc).toISOString().slice(0, 16));
    // The first two hang on the 8th, before the window starts.
    const today = ['2026-12-09T22:00', '2026-12-09T23:00'];
    expect(run([])).toEqual(['2026-12-09T01:00', ...today]);
    expect(run(['2026-12-08'])).toEqual(['2026-12-09T23:00']);
    expect(
      expandReminderWindow({
        reminders: [reminder(days.id, { mode: 'at_due' })],
        tasks: new Map([[days.id, days]]),
        closedOccurrences: new Set(),
        fromUtcMs: at('2026-12-09T00:30:00Z'),
        zone: UTC,
      }).map((f) => new Date(f.fireAtUtc).toISOString()),
    ).toEqual(['2026-12-10T10:00:00.000Z']);
  });

  it('keeps occurrence keys stable across a time-zone change (idempotency)', () => {
    const habit = task({
      kind: 'recurring',
      horizon: 'intraday',
      weekdays: mask(0, 1, 2, 3, 4, 5, 6),
      startTime: t('07:30'),
      endTime: null,
      activeDateRange: null,
    });
    const r = reminder(habit.id, { mode: 'at_start' });
    const input = {
      reminders: [r],
      tasks: new Map([[habit.id, habit]]),
      closedOccurrences: new Set<string>(),
      fromUtcMs: at('2026-12-09T00:00:00Z'),
      days: 2,
    };
    const london = expandReminderWindow({ ...input, zone: tz('Europe/London') });
    const kolkata = expandReminderWindow({ ...input, zone: tz('Asia/Kolkata') });
    const keysL = london.map((f) => f.occurrenceKey);
    const keysK = kolkata.map((f) => f.occurrenceKey);
    expect(keysK.filter((k) => keysL.includes(k)).length).toBeGreaterThan(0);
    for (const k of keysK.filter((x) => keysL.includes(x))) {
      const l = london.find((f) => f.occurrenceKey === k)!;
      const ko = kolkata.find((f) => f.occurrenceKey === k)!;
      expect(l.fireAtUtc - ko.fireAtUtc).toBe(5.5 * 3_600_000); // same civil 07:30, re-resolved
    }
    // Expanding twice gives the same set: no duplicates.
    expect(expandReminderWindow({ ...input, zone: tz('Europe/London') })).toEqual(london);
    expect(new Set(keysL).size).toBe(keysL.length);
  });

  it('excludes firings already owned by the mirror, hides titles, caps entries', () => {
    const habit = task(
      {
        kind: 'recurring',
        horizon: 'intraday',
        weekdays: mask(0, 1, 2, 3, 4, 5, 6),
        startTime: t('07:30'),
        endTime: null,
        activeDateRange: null,
      },
      { title: 'secret' },
    );
    const r = reminder(habit.id, { mode: 'at_start' });
    const base = {
      reminders: [r],
      tasks: new Map([[habit.id, habit]]),
      closedOccurrences: new Set<string>(),
      fromUtcMs: at('2026-12-09T00:00:00Z'),
      zone: UTC,
    };
    const first = occurrenceKey(habit.id, d('2026-12-09'), t('07:30'));
    const out = expandReminderWindow({
      ...base,
      excludedFirings: new Set([`${r.id}|${first}`]),
      hideContent: true,
      maxEntries: 3,
    });
    expect(out).toHaveLength(3);
    expect(out[0]?.occurrenceKey).not.toBe(first);
    expect(out.every((f) => f.title === 'Reminder')).toBe(true);
  });

  it('applies the DST gap rule to a 02:30 habit in New York', () => {
    const habit = task({
      kind: 'recurring',
      horizon: 'intraday',
      weekdays: mask(0),
      startTime: t('02:30'),
      endTime: null,
      activeDateRange: null,
    });
    const r = reminder(habit.id, { mode: 'at_start' });
    const out = expandReminderWindow({
      reminders: [r],
      tasks: new Map([[habit.id, habit]]),
      closedOccurrences: new Set(),
      fromUtcMs: at('2026-03-07T00:00:00Z'),
      zone: tz('America/New_York'),
    });
    expect(new Date(out[0]!.fireAtUtc).toISOString()).toBe('2026-03-08T07:00:00.000Z');
    expect(out[0]!.occurrenceKey.endsWith(':2026-03-08:02:30')).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import {
  fitScheduleToProject,
  validateProjectDraft,
  validateReminderFor,
  validateSchedule,
  validateTitle,
} from '../src/index.js';
import { d, mask, t } from './helpers.js';

describe('task schedule rules', () => {
  it('requires start before end and an end only with a start', () => {
    expect(
      validateSchedule({
        kind: 'once',
        horizon: 'dated',
        date: d('2026-12-09'),
        startTime: t('10:00'),
        endTime: t('09:00'),
      }).ok,
    ).toBe(false);
    expect(
      validateSchedule({
        kind: 'once',
        horizon: 'dated',
        date: d('2026-12-09'),
        startTime: null,
        endTime: t('09:00'),
      }).ok,
    ).toBe(false);
    expect(
      validateSchedule({
        kind: 'recurring',
        horizon: 'intraday',
        weekdays: mask(1),
        startTime: t('07:00'),
        endTime: null,
        activeDateRange: null,
      }).ok,
    ).toBe(true);
    expect(validateTitle('   ').ok).toBe(false);
    expect(validateTitle(' x ')).toEqual({ ok: true, value: 'x' });
  });
  it('checks containment against the project, open end included', () => {
    const project = { start: d('2026-12-01'), end: d('2026-12-31') };
    expect(
      fitScheduleToProject(
        { kind: 'once', horizon: 'dated', date: d('2027-01-01'), startTime: null, endTime: null },
        project,
      ).ok,
    ).toBe(false);
    expect(
      fitScheduleToProject(
        { kind: 'once', horizon: 'dated', date: d('2027-06-01'), startTime: null, endTime: null },
        { start: project.start, end: null },
      ).ok,
    ).toBe(true);
    const habit = fitScheduleToProject(
      { kind: 'recurring', horizon: 'flexible', weekdays: mask(1), activeDateRange: null },
      project,
    );
    expect(habit).toMatchObject({
      ok: true,
      value: { activeDateRange: { start: '2026-12-01', end: '2026-12-31' } },
    });
    const openHabit = fitScheduleToProject(
      { kind: 'recurring', horizon: 'flexible', weekdays: mask(1), activeDateRange: null },
      { start: project.start, end: null },
    );
    expect(openHabit).toMatchObject({ ok: true, value: { activeDateRange: null } });
    expect(
      validateProjectDraft({ title: 'p', dates: { start: d('2026-12-02'), end: d('2026-12-01') } })
        .ok,
    ).toBe(false);
  });
});

describe('reminder rules', () => {
  const flexible = {
    kind: 'recurring',
    horizon: 'flexible',
    weekdays: mask(1),
    activeDateRange: null,
  } as const;
  const untimed = {
    kind: 'once',
    horizon: 'dated',
    date: d('2026-12-09'),
    startTime: null,
    endTime: null,
  } as const;
  const timed = { ...untimed, startTime: t('09:00') } as const;
  const long = {
    kind: 'once',
    horizon: 'long_term',
    dateRange: { start: d('2026-12-01'), end: d('2026-12-09') },
    startTime: null,
    endTime: null,
    dueTime: t('17:00'),
  } as const;
  it('needs a time to fire at', () => {
    expect(
      validateReminderFor(
        { kind: 'once', horizon: 'unscheduled' },
        { mode: 'custom_time', customDate: null, customTime: t('09:00') },
        10,
      ).ok,
    ).toBe(false);
    expect(validateReminderFor(flexible, { mode: 'at_start' }, 10).ok).toBe(false);
    expect(validateReminderFor(untimed, { mode: 'minutes_before', offsetMinutes: 5 }, 10).ok).toBe(
      false,
    );
    expect(validateReminderFor(timed, { mode: 'minutes_before', offsetMinutes: 5 }, 10).ok).toBe(
      true,
    );
    expect(
      validateReminderFor(
        flexible,
        { mode: 'custom_time', customDate: null, customTime: t('20:00') },
        10,
      ).ok,
    ).toBe(true);
  });
  it('allows minutes after only with a start time, up to a day', () => {
    const after = (offsetMinutes: number) => ({ mode: 'minutes_after', offsetMinutes }) as const;
    expect(validateReminderFor(timed, after(1440), 10).ok).toBe(true);
    expect(validateReminderFor(timed, after(1441), 10).ok).toBe(false);
    expect(validateReminderFor(timed, after(0), 10).ok).toBe(false);
    expect(validateReminderFor(untimed, after(5), 10).ok).toBe(false);
  });

  it('allows at_due only with an end time or a due time', () => {
    expect(validateReminderFor({ ...timed, endTime: t('10:00') }, { mode: 'at_due' }, 10).ok).toBe(
      true,
    );
    expect(validateReminderFor(long, { mode: 'at_due' }, 10).ok).toBe(true);
    expect(validateReminderFor(timed, { mode: 'at_due' }, 10).ok).toBe(false);
  });
  it('bounds offsets and snooze', () => {
    expect(
      validateReminderFor(timed, { mode: 'minutes_before', offsetMinutes: 10_081 }, 10).ok,
    ).toBe(false);
    expect(validateReminderFor(timed, { mode: 'at_start' }, 0).ok).toBe(false);
  });
});

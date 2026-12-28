import { describe, expect, it } from 'vitest';
import { describeSchedule, parseQuickAdd, unwrap, type DateOrder } from '../src/index.js';
import { d, mask } from './helpers.js';

const today = d('2026-12-09'); // Wednesday
const parse = (text: string, dateOrder: DateOrder = 'DMY') =>
  unwrap(parseQuickAdd(text, { today, dateOrder }));

describe('quick-add', () => {
  it('parses a timed habit with no end time', () => {
    const r = parse('gym mon wed fri 7am');
    expect(r.title).toBe('gym');
    expect(r.schedule).toEqual({
      kind: 'recurring',
      horizon: 'intraday',
      weekdays: mask(1, 3, 5),
      startTime: '07:00',
      endTime: null,
      activeDateRange: null,
    });
    expect(describeSchedule(r.schedule)).toBe('Habit · Mon Wed Fri 07:00');
  });
  it('parses an untimed habit and recurring keywords', () => {
    expect(parse('read daily').schedule).toMatchObject({ horizon: 'flexible', weekdays: 127 });
    expect(parse('stretch every day').schedule).toMatchObject({
      horizon: 'flexible',
      weekdays: 127,
    });
    expect(parse('standup weekdays 9:30').schedule).toMatchObject({
      horizon: 'intraday',
      weekdays: mask(1, 2, 3, 4, 5),
      startTime: '09:30',
    });
    expect(parse('piano every sat').schedule).toMatchObject({
      kind: 'recurring',
      weekdays: mask(6),
    });
  });
  it('treats a single weekday as the next such date, today included', () => {
    expect(parse('call the bank fri').schedule).toEqual({
      kind: 'once',
      horizon: 'dated',
      date: '2026-12-11',
      startTime: null,
      endTime: null,
    });
    expect(parse('call the bank on wed').schedule).toMatchObject({ date: '2026-12-09' });
    expect(parse('call the bank tue').schedule).toMatchObject({ date: '2026-12-15' });
  });
  it('parses today, tomorrow and times with ranges', () => {
    expect(parse('dentist tomorrow 3:15pm').schedule).toEqual({
      kind: 'once',
      horizon: 'dated',
      date: '2026-12-10',
      startTime: '15:15',
      endTime: null,
    });
    expect(parse('meeting today 9:00-10:30').schedule).toMatchObject({
      startTime: '09:00',
      endTime: '10:30',
    });
    expect(parse('walk 7-8am').schedule).toMatchObject({
      date: today,
      startTime: '07:00',
      endTime: '08:00',
    });
    expect(parse('lunch 11-1pm').schedule).toMatchObject({ startTime: '11:00', endTime: '13:00' });
    expect(parse('call mum at 7 pm').schedule).toMatchObject({ startTime: '19:00' });
    expect(parse('meet at 19:30').title).toBe('meet');
  });
  it('reads numeric dates in the locale order', () => {
    expect(parse('report 12/1', 'DMY').schedule).toMatchObject({ date: '2027-01-12' });
    expect(parse('report 12/1', 'MDY').schedule).toMatchObject({ date: '2027-12-01' });
    expect(parse('report 12/10', 'MDY').schedule).toMatchObject({ date: '2026-12-10' });
    expect(parse('report 1/12', 'YMD').schedule).toMatchObject({ date: '2027-01-12' });
    expect(parse('report 10/12/2026', 'DMY').schedule).toMatchObject({ date: '2026-12-10' });
    expect(parse('report 12/10/2026', 'MDY').schedule).toMatchObject({ date: '2026-12-10' });
    expect(parse('report 2026/12/10', 'YMD').schedule).toMatchObject({ date: '2026-12-10' });
    expect(parse('report 2026-12-10', 'MDY').schedule).toMatchObject({ date: '2026-12-10' });
    expect(parse('report 31/2', 'DMY').title).toBe('report 31/2'); // not a date
  });
  it('reads month names in either order', () => {
    expect(parse('trip 12 jan').schedule).toMatchObject({ date: '2027-01-12' });
    expect(parse('trip jan 12th', 'MDY').schedule).toMatchObject({ date: '2027-01-12' });
    expect(parse('trip 25 dec').schedule).toMatchObject({ date: '2026-12-25' });
    expect(describeSchedule(parse('trip 12 jan').schedule)).toBe('Tue 12 Jan');
  });
  it('leaves plain words and bare numbers in the title; no date means inbox', () => {
    const r = parse('buy 3 apples at the shop');
    expect(r.title).toBe('buy 3 apples at the shop');
    expect(r.schedule).toEqual({ kind: 'once', horizon: 'unscheduled' });
    expect(parse('may the force').title).toBe('may the force');
  });
  it('rejects an empty title', () => {
    expect(parseQuickAdd('mon 7am', { today, dateOrder: 'DMY' }).ok).toBe(false);
  });
});

describe('quick-add tokens', () => {
  it('reads #project and !alarm and leaves them out of the title', () => {
    const r = parse('Pay rent #Home tomorrow 9am !alarm');
    expect(r.title).toBe('Pay rent');
    expect(r.projectTag).toBe('home');
    expect(r.reminder).toBe('alarm');
  });
  it('needs a time for a reminder', () => {
    expect(parseQuickAdd('Call bank !remind', { today, dateOrder: 'DMY' }).ok).toBe(false);
  });
  it('keeps a lone # or ! in the title', () => {
    expect(parse('Buy # 2 pencils!').title).toBe('Buy # 2 pencils!');
  });

  it('puts a time without a date on the day in view', () => {
    const day = '2026-12-14' as typeof today;
    const at = (text: string) =>
      unwrap(parseQuickAdd(text, { today, day, dateOrder: 'DMY' })).schedule;
    expect(at('Dentist 3pm')).toMatchObject({ date: day, startTime: '15:00' });
    expect(at('Dentist tomorrow 3pm')).toMatchObject({ date: '2026-12-10' });
  });

  it('takes the word between two days out of the name', () => {
    expect(parse('Yoga every tue and thu 7am').title).toBe('Yoga');
    expect(parse('Salt and pepper tue').title).toBe('Salt and pepper');
  });
});

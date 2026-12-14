import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  addDays,
  dateRange,
  diffDays,
  formatHlc,
  fromEpochDay,
  maskDays,
  maskIncludes,
  parseCivilDate,
  parseEntityId,
  parseHlc,
  parseWallTime,
  rangeWithin,
  receiveHlc,
  tickHlc,
  toEpochDay,
  unwrap,
  uuidV7,
  weekdayMask,
  weekdayOf,
} from '../src/index.js';
import { d, mask } from './helpers.js';

describe('CivilDate', () => {
  it('accepts real calendar dates only', () => {
    expect(parseCivilDate('2026-02-28').ok).toBe(true);
    expect(parseCivilDate('2026-02-29').ok).toBe(false);
    expect(parseCivilDate('2028-02-29').ok).toBe(true);
    expect(parseCivilDate('2100-02-29').ok).toBe(false);
    expect(parseCivilDate('2000-02-29').ok).toBe(true);
    expect(parseCivilDate('2026-02-30').ok).toBe(false);
    expect(parseCivilDate('2026-13-01').ok).toBe(false);
    expect(parseCivilDate('2026-04-31').ok).toBe(false);
    expect(parseCivilDate('2026-99-xx').ok).toBe(false);
    expect(parseCivilDate('26-1-1').ok).toBe(false);
  });

  it('does day arithmetic across months, years and leap days', () => {
    expect(addDays(d('2026-12-31'), 1)).toBe('2027-01-01');
    expect(addDays(d('2028-02-28'), 1)).toBe('2028-02-29');
    expect(addDays(d('2026-03-01'), -1)).toBe('2026-02-28');
    expect(diffDays(d('2027-01-01'), d('2026-01-01'))).toBe(365);
    expect(weekdayOf(d('2026-12-09'))).toBe(3); // a Wednesday
    expect(weekdayOf(d('1970-01-01'))).toBe(4);
  });

  it('round-trips through epoch days (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: -700_000, max: 2_900_000 }), (n) => {
        const date = fromEpochDay(n);
        expect(unwrap(parseCivilDate(date))).toBe(date);
        expect(toEpochDay(date)).toBe(n);
        expect(weekdayOf(addDays(date, 7))).toBe(weekdayOf(date));
      }),
    );
  });
});

describe('WallTime and WeekdayMask', () => {
  it('validates HH:mm', () => {
    expect(parseWallTime('07:30').ok).toBe(true);
    expect(parseWallTime('24:00').ok).toBe(false);
    expect(parseWallTime('7:30').ok).toBe(false);
  });
  it('rejects an empty mask and maps days to bits', () => {
    expect(weekdayMask(0).ok).toBe(false);
    expect(weekdayMask(128).ok).toBe(false);
    const m = mask(1, 3, 5);
    expect(m).toBe(0b0101010);
    expect(maskIncludes(m, 3)).toBe(true);
    expect(maskIncludes(m, 0)).toBe(false);
    expect(maskDays(m)).toEqual([1, 3, 5]);
  });
});

describe('date containment (property)', () => {
  const dateArb = fc.integer({ min: 19_000, max: 22_000 }).map(fromEpochDay);
  it('a range built from ordered dates contains exactly the days between', () => {
    fc.assert(
      fc.property(dateArb, dateArb, dateArb, (a, b, x) => {
        const [s, e] = a <= b ? [a, b] : [b, a];
        const r = unwrap(dateRange(s, e));
        expect(r.start <= x && x <= r.end).toBe(
          toEpochDay(s) <= toEpochDay(x) && toEpochDay(x) <= toEpochDay(e),
        );
        expect(dateRange(e, s).ok).toBe(s === e);
      }),
    );
  });
  it('an open-ended parent bounds only the start', () => {
    fc.assert(
      fc.property(dateArb, dateArb, dateArb, (p, a, b) => {
        const [s, e] = a <= b ? [a, b] : [b, a];
        expect(rangeWithin({ start: s, end: e }, { start: p, end: null })).toBe(p <= s);
      }),
    );
  });
  it('containment is transitive', () => {
    fc.assert(
      fc.property(fc.array(dateArb, { minLength: 6, maxLength: 6 }), (ds) => {
        const s = [...ds].sort();
        const outer = { start: s[0]!, end: s[5]! };
        const mid = { start: s[1]!, end: s[4]! };
        const inner = { start: s[2]!, end: s[3]! };
        expect(rangeWithin(mid, outer) && rangeWithin(inner, mid)).toBe(true);
        expect(rangeWithin(inner, outer)).toBe(true);
      }),
    );
  });
});

describe('EntityId', () => {
  it('builds valid, time-ordered UUIDv7s', () => {
    const a = uuidV7(1_765_000_000_000, new Uint8Array(10).fill(255));
    const b = uuidV7(1_765_000_000_001, new Uint8Array(10));
    expect(parseEntityId(a).ok).toBe(true);
    expect(parseEntityId(b).ok).toBe(true);
    expect(a < b).toBe(true);
    expect(parseEntityId('not-a-uuid').ok).toBe(false);
  });
});

describe('HLC', () => {
  const base = { physicalMs: 1_000, counter: 0, deviceId: 'dev-a' };
  it('ticks forward even when the wall clock goes backwards', () => {
    const h1 = tickHlc(base, 5_000);
    const h2 = tickHlc(unwrap(parseHlc(h1)), 4_000);
    const h3 = tickHlc(unwrap(parseHlc(h2)), 4_000);
    expect(h1 < h2 && h2 < h3).toBe(true);
  });
  it('rolls an exhausted counter into the next millisecond', () => {
    const h = tickHlc({ physicalMs: 10, counter: 0xffff, deviceId: 'x' }, 10);
    expect(unwrap(parseHlc(h))).toEqual({ physicalMs: 11, counter: 0, deviceId: 'x' });
  });
  it('orders every event after its causes (property)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            now: fc.integer({ min: 0, max: 1e12 }),
            remote: fc.option(fc.integer({ min: 0, max: 1e12 })),
          }),
          {
            minLength: 1,
            maxLength: 50,
          },
        ),
        (events) => {
          let last = formatHlc(base);
          for (const e of events) {
            const lp = unwrap(parseHlc(last));
            let next;
            if (e.remote === null) next = tickHlc(lp, e.now);
            else {
              const remote = formatHlc({ physicalMs: e.remote, counter: 3, deviceId: 'dev-b' });
              next = receiveHlc(lp, unwrap(parseHlc(remote)), e.now);
              expect(next.slice(0, 18) > remote.slice(0, 18)).toBe(true);
            }
            expect(next > last).toBe(true);
            last = next;
          }
        },
      ),
    );
  });
});

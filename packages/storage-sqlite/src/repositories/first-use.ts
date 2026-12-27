import { parseCivilDate, unwrap, type ClockPort } from '@azu/core';
import type { SqlRunner, SqliteExecutor } from '../driver.js';
import { FIRST_USE_KEY } from '../sync.js';
import { SqliteStore } from './sqlite-store.js';

/** Nobody had Questline before this month: an earlier time comes from a wrong clock. */
export const EARLIEST_FIRST_USE = Date.UTC(2026, 11, 1);

/** When this database was made, and when each thing in it was. */
const EVIDENCE = [
  ['schema_migrations', 'applied_at_utc'],
  ['projects', 'created_at_utc'],
  ['milestones', 'created_at_utc'],
  ['tasks', 'created_at_utc'],
  ['subtasks', 'created_at_utc'],
  ['task_occurrences', 'created_at_utc'],
  ['reminders', 'created_at_utc'],
  ['notes', 'created_at_utc'],
  ['attachments', 'created_at_utc'],
  ['project_links', 'created_at_utc'],
  ['xp_awards', 'awarded_at_utc'],
] as const;

async function earliest(
  db: SqlRunner,
  sources: readonly (readonly [table: string, column: string])[],
  where = '1',
): Promise<number | null> {
  const [r] = await db.query(
    `SELECT min(t) AS t FROM (${sources
      .map(
        ([table, col]) => `SELECT min(${col}) AS t FROM ${table} WHERE ${col} >= ?1 AND ${where}`,
      )
      .join(' UNION ALL ')})`,
    [EARLIEST_FIRST_USE],
  );
  return r?.['t'] == null ? null : Number(r['t']);
}

/**
 * Records since when this person has used Questline, and returns it (UTC ms). Run it at every
 * start: it writes only when it finds an earlier time than the one recorded, in the data here
 * or in `known`, what the device remembers outside this database. So the earliest one wins
 * after an update, a restore or a sync.
 *
 * It is kept as a row of `xp_awards` that is worth nothing (0 XP, revoked), because that table
 * is already in every backup and sync: versions from before this carry the row along, while a
 * new table or entity type would make them refuse the data. The time is part of the key, so
 * rows from two devices sit side by side and no merge rule can put a later time over an
 * earlier one.
 *
 * Null when the clock is set to before Questline existed and nothing else tells.
 */
export async function keepFirstUse(
  db: SqliteExecutor,
  clock: ClockPort,
  known: number | null,
): Promise<number | null> {
  const recorded = await earliest(
    db,
    [['xp_awards', 'awarded_at_utc']],
    `source_key LIKE '${FIRST_USE_KEY}%'`,
  );
  const times = [recorded, await earliest(db, EVIDENCE), known, clock.nowUtcMs()].filter(
    (t) => t !== null && Number.isSafeInteger(t) && t >= EARLIEST_FIRST_USE,
  ) as number[];
  if (!times.length) return null;
  const first = Math.min(...times);
  if (first !== recorded)
    await new SqliteStore(db, clock).runInTransaction(async (uow) =>
      uow.putXpAward({
        sourceKey: `${FIRST_USE_KEY}${String(first)}`,
        eventType: 'first_use',
        awardDate: unwrap(parseCivilDate(new Date(first).toISOString().slice(0, 10))),
        xp: 0,
        awardedAtUtc: first,
        revoked: true,
        hlc: await uow.nextHlc(),
      }),
    );
  return first;
}

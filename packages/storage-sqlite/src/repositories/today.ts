import {
  buildToday,
  weekdayOf,
  type CivilDate,
  type EntityId,
  type Hlc,
  type TaskOccurrence,
  type TodayView,
} from '@azu/core';
import type { Row, SqlRunner } from '../driver.js';
import { rowToTask } from './rows.js';

const OCC_COLUMNS = `o.id AS occ_id, o.state AS occ_state, o.completed_at_utc AS occ_completed_at_utc,
  o.created_at_utc AS occ_created_at_utc, o.updated_at_utc AS occ_updated_at_utc, o.hlc AS occ_hlc`;

/**
 * Today as one query with two UNION ALL branches (§7.1): one-off tasks by the date index
 * (on the day, spanning it, or open and overdue) and active habits by weekday bit, each
 * left-joined to today's occurrence. No per-task queries.
 */
export const TODAY_SQL = `
SELECT t.*, ${OCC_COLUMNS}
FROM tasks t
LEFT JOIN task_occurrences o ON 0
WHERE t.kind = 'once' AND t.deleted_at_utc IS NULL AND t.start_date <= ?1
  AND (t.end_date >= ?1 OR t.status IN ('pending', 'in_progress'))
  AND t.status <> 'cancelled'
UNION ALL
SELECT t.*, ${OCC_COLUMNS}
FROM tasks t
LEFT JOIN task_occurrences o
  ON o.task_id = t.id AND o.occurrence_date = ?1 AND o.deleted_at_utc IS NULL
WHERE t.kind = 'recurring' AND t.deleted_at_utc IS NULL AND t.status = 'active'
  AND (t.weekday_mask & ?2) <> 0
  AND (t.start_date IS NULL OR t.start_date <= ?1)
  AND (t.end_date IS NULL OR t.end_date >= ?1)`;

function occurrenceFrom(r: Row, date: CivilDate): TaskOccurrence | undefined {
  if (r['occ_id'] === null || r['occ_id'] === undefined) return undefined;
  return {
    id: r['occ_id'] as EntityId,
    taskId: r['id'] as EntityId,
    occurrenceDate: date,
    state: r['occ_state'] as TaskOccurrence['state'],
    completedAtUtc: Number(r['occ_completed_at_utc']),
    createdAtUtc: Number(r['occ_created_at_utc']),
    updatedAtUtc: Number(r['occ_updated_at_utc']),
    deletedAtUtc: null,
    deletedByCascadeOf: null,
    hlc: r['occ_hlc'] as Hlc,
  };
}

export async function loadToday(db: SqlRunner, today: CivilDate): Promise<TodayView> {
  const rows = await db.query(TODAY_SQL, [today, 1 << weekdayOf(today)]);
  const occurrences = new Map<EntityId, TaskOccurrence>();
  const tasks = rows.map((r) => {
    const occ = occurrenceFrom(r, today);
    if (occ) occurrences.set(occ.taskId, occ);
    return rowToTask(r);
  });
  return buildToday(tasks, occurrences, today);
}

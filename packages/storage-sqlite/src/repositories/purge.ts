import type { SqliteExecutor } from '../driver.js';

export const TRASH_RETENTION_MS = 30 * 86_400_000;

/**
 * Hard-deletes tombstones older than the retention period, children before parents (the
 * foreign keys are RESTRICT for exactly this reason, §6.5). A parent is only purged once
 * nothing references it any more. xp_awards are never purged: earned XP is kept.
 * Phase 1 has no sync, so no acknowledgement from other devices is needed yet.
 */
export async function purgeDeleted(
  db: SqliteExecutor,
  nowUtcMs: number,
  retentionMs = TRASH_RETENTION_MS,
): Promise<number> {
  const cutoff = nowUtcMs - retentionMs;
  return db.transaction(async (tx) => {
    let removed = 0;
    const steps = [
      'DELETE FROM reminder_firings WHERE reminder_id IN (SELECT id FROM reminders WHERE deleted_at_utc IS NOT NULL AND deleted_at_utc < ?1)',
      'DELETE FROM reminders WHERE deleted_at_utc IS NOT NULL AND deleted_at_utc < ?1',
      'DELETE FROM notes WHERE deleted_at_utc IS NOT NULL AND deleted_at_utc < ?1',
      'DELETE FROM task_occurrences WHERE deleted_at_utc IS NOT NULL AND deleted_at_utc < ?1',
      'DELETE FROM subtasks WHERE deleted_at_utc IS NOT NULL AND deleted_at_utc < ?1',
      `DELETE FROM tasks WHERE deleted_at_utc IS NOT NULL AND deleted_at_utc < ?1
         AND NOT EXISTS (SELECT 1 FROM subtasks s WHERE s.task_id = tasks.id)
         AND NOT EXISTS (SELECT 1 FROM task_occurrences o WHERE o.task_id = tasks.id)`,
      `DELETE FROM milestones WHERE deleted_at_utc IS NOT NULL AND deleted_at_utc < ?1
         AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.milestone_id = milestones.id)`,
      `DELETE FROM projects WHERE deleted_at_utc IS NOT NULL AND deleted_at_utc < ?1
         AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = projects.id)
         AND NOT EXISTS (SELECT 1 FROM milestones m WHERE m.project_id = projects.id)`,
    ];
    for (const sql of steps) removed += (await tx.exec(sql, [cutoff])).changes;
    return removed;
  });
}

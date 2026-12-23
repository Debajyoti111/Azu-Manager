import type { SqliteExecutor } from '../driver.js';

export const TRASH_RETENTION_MS = 30 * 86_400_000;

/** Bytes of purged files, and parts whose file never arrived. */
const ORPHAN_CHUNKS =
  'DELETE FROM attachment_chunks WHERE attachment_id NOT IN (SELECT id FROM attachments)';

/**
 * Frees the space of files that have been in the Trash for the retention period. Run it at
 * start-up, before sync: a download stores a file's parts before the row that names it.
 */
export async function purgeFiles(db: SqliteExecutor, nowUtcMs: number): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.exec(
      'DELETE FROM attachments WHERE deleted_at_utc IS NOT NULL AND deleted_at_utc < ?',
      [nowUtcMs - TRASH_RETENTION_MS],
    );
    await tx.exec(ORPHAN_CHUNKS);
  });
}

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
      'DELETE FROM attachments WHERE deleted_at_utc IS NOT NULL AND deleted_at_utc < ?1',
      'DELETE FROM project_links WHERE deleted_at_utc IS NOT NULL AND deleted_at_utc < ?1',
      // Pages before their diary.
      `DELETE FROM notes WHERE book_id IS NOT NULL AND deleted_at_utc IS NOT NULL AND deleted_at_utc < ?1
         AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.note_id = notes.id)`,
      `DELETE FROM notes WHERE book_id IS NULL AND deleted_at_utc IS NOT NULL AND deleted_at_utc < ?1
         AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.note_id = notes.id)
         AND NOT EXISTS (SELECT 1 FROM notes p WHERE p.book_id = notes.id)`,
      'DELETE FROM task_occurrences WHERE deleted_at_utc IS NOT NULL AND deleted_at_utc < ?1',
      'DELETE FROM subtasks WHERE deleted_at_utc IS NOT NULL AND deleted_at_utc < ?1',
      `DELETE FROM tasks WHERE deleted_at_utc IS NOT NULL AND deleted_at_utc < ?1
         AND NOT EXISTS (SELECT 1 FROM subtasks s WHERE s.task_id = tasks.id)
         AND NOT EXISTS (SELECT 1 FROM task_occurrences o WHERE o.task_id = tasks.id)`,
      `DELETE FROM milestones WHERE deleted_at_utc IS NOT NULL AND deleted_at_utc < ?1
         AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.milestone_id = milestones.id)`,
      `DELETE FROM projects WHERE deleted_at_utc IS NOT NULL AND deleted_at_utc < ?1
         AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = projects.id)
         AND NOT EXISTS (SELECT 1 FROM milestones m WHERE m.project_id = projects.id)
         AND NOT EXISTS (SELECT 1 FROM notes n WHERE n.project_id = projects.id)
         AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.project_id = projects.id)
         AND NOT EXISTS (SELECT 1 FROM project_links l WHERE l.project_id = projects.id)`,
    ];
    for (const sql of steps) removed += (await tx.exec(sql, [cutoff])).changes;
    await tx.exec(ORPHAN_CHUNKS);
    return removed;
  });
}

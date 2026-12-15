import {
  formatHlc,
  parseHlc,
  tickHlc,
  type CivilDate,
  type ClockPort,
  type EntityId,
  type Hlc,
  type IdPort,
  type Milestone,
  type Note,
  type Project,
  type Reminder,
  type StoragePort,
  type Subtask,
  type Task,
  type TaskOccurrence,
  type UnitOfWork,
  type XpAward,
} from '@azu/core';
import type { SqlRunner, SqliteExecutor } from '../driver.js';
import { stampChangedFields } from '../sync.js';
import {
  occurrenceToRow,
  projectToRow,
  reminderToRow,
  rowToOccurrence,
  rowToProject,
  rowToMilestone,
  milestoneToRow,
  rowToNote,
  noteToRow,
  rowToReminder,
  rowToSubtask,
  rowToTask,
  rowToXp,
  subtaskToRow,
  taskToRow,
  xpToRow,
  type RowObject,
} from './rows.js';

type SyncedTable =
  | 'projects'
  | 'milestones'
  | 'notes'
  | 'tasks'
  | 'subtasks'
  | 'task_occurrences'
  | 'reminders'
  | 'xp_awards';

const ENTITY_TYPE: Record<SyncedTable, string> = {
  projects: 'project',
  milestones: 'milestone',
  notes: 'note',
  tasks: 'task',
  subtasks: 'subtask',
  task_occurrences: 'occurrence',
  reminders: 'reminder',
  xp_awards: 'xp_award',
};

/** Creates device_state on first run (random device id, HLC seeded from the clock). */
export async function ensureDeviceState(
  db: SqliteExecutor,
  ids: IdPort,
  clock: ClockPort,
): Promise<void> {
  const rows = await db.query('SELECT device_id FROM device_state WHERE id = 1');
  if (rows.length > 0) return;
  const deviceId = ids.newDeviceId();
  const now = clock.nowUtcMs();
  await db.transaction(async (tx) => {
    await tx.exec('INSERT INTO device_state (id, device_id, last_hlc) VALUES (1, ?, ?)', [
      deviceId,
      formatHlc({ physicalMs: now, counter: 0, deviceId }),
    ]);
    await tx.exec('INSERT OR IGNORE INTO user_stats (id, updated_at_utc) VALUES (1, ?)', [now]);
  });
}

class SqliteUnitOfWork implements UnitOfWork {
  private lastHlc: Hlc | null = null;
  private deviceId = '';

  constructor(
    private readonly tx: SqlRunner,
    readonly nowUtcMs: number,
  ) {}

  async nextHlc(): Promise<Hlc> {
    if (this.lastHlc === null) {
      const [row] = await this.tx.query(
        'SELECT device_id, last_hlc FROM device_state WHERE id = 1',
      );
      if (!row) throw new Error('device_state missing: call ensureDeviceState at start-up');
      this.deviceId = row['device_id'] as string;
      this.lastHlc = row['last_hlc'] as Hlc;
    }
    const parsed = parseHlc(this.lastHlc);
    if (!parsed.ok) throw new Error(`corrupt device HLC: ${this.lastHlc}`);
    const next = tickHlc(parsed.value, this.nowUtcMs);
    this.lastHlc = next;
    await this.tx.exec('UPDATE device_state SET last_hlc = ? WHERE id = 1', [next]);
    return next;
  }

  /** Upsert one row and its changelog entry in the same transaction (§5 outbox). */
  private async write(table: SyncedTable, pk: string, row: RowObject): Promise<void> {
    const cols = Object.keys(row);
    const [before] = await this.tx.query(`SELECT * FROM ${table} WHERE ${pk} = ?`, [
      row[pk] ?? null,
    ]);
    await stampChangedFields(this.tx, table, before, row, row['hlc'] as string);
    const placeholders = cols.map(() => '?').join(', ');
    const updates = cols
      .filter((c) => c !== pk)
      .map((c) => `${c} = excluded.${c}`)
      .join(', ');
    await this.tx.exec(
      `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders}) ON CONFLICT(${pk}) DO UPDATE SET ${updates}`,
      cols.map((c) => row[c] ?? null),
    );
    if (this.deviceId === '') await this.nextHlcPrime();
    await this.tx.exec(
      'INSERT INTO sync_changelog (entity_type, entity_id, operation, changed_fields_json, hlc, origin_device_id, changed_at_utc) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [
        ENTITY_TYPE[table],
        row[pk] as string,
        row['deleted_at_utc'] !== null && row['deleted_at_utc'] !== undefined ? 'delete' : 'upsert',
        JSON.stringify(row),
        row['hlc'] as string,
        this.deviceId,
        this.nowUtcMs,
      ],
    );
  }

  private async nextHlcPrime(): Promise<void> {
    const [row] = await this.tx.query('SELECT device_id FROM device_state WHERE id = 1');
    if (!row) throw new Error('device_state missing: call ensureDeviceState at start-up');
    this.deviceId = row['device_id'] as string;
  }

  async getTask(id: EntityId): Promise<Task | null> {
    const [r] = await this.tx.query('SELECT * FROM tasks WHERE id = ?', [id]);
    return r ? rowToTask(r) : null;
  }
  putTask(task: Task): Promise<void> {
    return this.write('tasks', 'id', taskToRow(task));
  }
  async getProject(id: EntityId): Promise<Project | null> {
    const [r] = await this.tx.query('SELECT * FROM projects WHERE id = ?', [id]);
    return r ? rowToProject(r) : null;
  }
  putProject(project: Project): Promise<void> {
    return this.write('projects', 'id', projectToRow(project));
  }
  async getMilestone(id: EntityId): Promise<Milestone | null> {
    const [r] = await this.tx.query('SELECT * FROM milestones WHERE id = ?', [id]);
    return r ? rowToMilestone(r) : null;
  }
  putMilestone(milestone: Milestone): Promise<void> {
    return this.write('milestones', 'id', milestoneToRow(milestone));
  }
  async listMilestones(projectId: EntityId): Promise<Milestone[]> {
    const rows = await this.tx.query(
      'SELECT * FROM milestones WHERE project_id = ? AND deleted_at_utc IS NULL ORDER BY sort_key',
      [projectId],
    );
    return rows.map(rowToMilestone);
  }
  async getNote(id: EntityId): Promise<Note | null> {
    const [r] = await this.tx.query('SELECT * FROM notes WHERE id = ?', [id]);
    return r ? rowToNote(r) : null;
  }
  putNote(note: Note): Promise<void> {
    return this.write('notes', 'id', noteToRow(note));
  }
  async listRecurringTasks(): Promise<Task[]> {
    const rows = await this.tx.query(
      "SELECT * FROM tasks WHERE kind = 'recurring' AND deleted_at_utc IS NULL",
    );
    return rows.map(rowToTask);
  }
  async listOccurrencesOn(date: CivilDate): Promise<TaskOccurrence[]> {
    const rows = await this.tx.query(
      'SELECT * FROM task_occurrences WHERE occurrence_date = ? AND deleted_at_utc IS NULL',
      [date],
    );
    return rows.map(rowToOccurrence);
  }
  async listSubtasks(taskId: EntityId): Promise<Subtask[]> {
    const rows = await this.tx.query(
      'SELECT * FROM subtasks WHERE task_id = ? ORDER BY sort_key, id',
      [taskId],
    );
    return rows.map(rowToSubtask);
  }
  putSubtask(subtask: Subtask): Promise<void> {
    return this.write('subtasks', 'id', subtaskToRow(subtask));
  }
  async getOccurrence(taskId: EntityId, date: CivilDate): Promise<TaskOccurrence | null> {
    const [r] = await this.tx.query(
      'SELECT * FROM task_occurrences WHERE task_id = ? AND occurrence_date = ?',
      [taskId, date],
    );
    return r ? rowToOccurrence(r) : null;
  }
  putOccurrence(o: TaskOccurrence): Promise<void> {
    return this.write('task_occurrences', 'id', occurrenceToRow(o));
  }
  async listReminders(taskId: EntityId): Promise<Reminder[]> {
    const rows = await this.tx.query(
      "SELECT * FROM reminders WHERE target_type = 'task' AND target_id = ? ORDER BY id",
      [taskId],
    );
    return rows.map(rowToReminder);
  }
  putReminder(reminder: Reminder): Promise<void> {
    return this.write('reminders', 'id', reminderToRow(reminder));
  }

  async getXpAward(sourceKey: string): Promise<XpAward | null> {
    const [r] = await this.tx.query('SELECT * FROM xp_awards WHERE source_key = ?', [sourceKey]);
    return r ? rowToXp(r) : null;
  }
  /** Keeps user_stats.total_xp in step in the same transaction (rebuildable by Repair). */
  async putXpAward(award: XpAward): Promise<void> {
    const before = await this.getXpAward(award.sourceKey);
    const delta = (award.revoked ? 0 : award.xp) - (before && !before.revoked ? before.xp : 0);
    await this.write('xp_awards', 'source_key', xpToRow(award));
    if (delta !== 0)
      await this.tx.exec(
        'UPDATE user_stats SET total_xp = total_xp + ?, updated_at_utc = ? WHERE id = 1',
        [delta, this.nowUtcMs],
      );
  }
  async xpEarnedOn(date: CivilDate): Promise<number> {
    const [r] = await this.tx.query(
      'SELECT COALESCE(SUM(xp), 0) AS total FROM xp_awards WHERE award_date = ? AND revoked = 0',
      [date],
    );
    return Number(r?.['total'] ?? 0);
  }
  async subtaskXpForTask(taskId: EntityId): Promise<number> {
    const [r] = await this.tx.query(
      "SELECT COALESCE(SUM(x.xp), 0) AS total FROM xp_awards x JOIN subtasks s ON x.source_key = 'subtask:' || s.id WHERE s.task_id = ? AND x.revoked = 0",
      [taskId],
    );
    return Number(r?.['total'] ?? 0);
  }

  // ------------------------------------------------------------------------------------------
  // Cascading soft delete (§6.5). Each touched row gets its own HLC and changelog entry.

  private async descendantTaskIds(
    root: { type: 'task' | 'project'; id: EntityId },
    live: boolean,
  ): Promise<string[]> {
    if (root.type === 'task') return [root.id];
    const rows = live
      ? await this.tx.query(
          'SELECT id FROM tasks WHERE project_id = ? AND deleted_at_utc IS NULL',
          [root.id],
        )
      : await this.tx.query(
          'SELECT id FROM tasks WHERE project_id = ? AND deleted_by_cascade_of = ?',
          [root.id, root.id],
        );
    return rows.map((r) => r['id'] as string);
  }

  private async tombstone(
    table: SyncedTable,
    rows: RowObject[],
    cascadeOf: string | null,
    deleted: boolean,
  ): Promise<void> {
    for (const row of rows) {
      const hlc = await this.nextHlc();
      await this.write(table, 'id', {
        ...row,
        deleted_at_utc: deleted ? this.nowUtcMs : null,
        deleted_by_cascade_of: deleted ? cascadeOf : null,
        updated_at_utc: this.nowUtcMs,
        hlc,
      });
    }
  }

  private async childRows(taskIds: readonly string[], rootId: string, live: boolean) {
    const out: { table: SyncedTable; rows: RowObject[] }[] = [];
    const filter = live ? 'deleted_at_utc IS NULL' : 'deleted_by_cascade_of = ?';
    const extra = live ? [] : [rootId];
    for (const taskId of taskIds) {
      out.push({
        table: 'subtasks',
        rows: await this.tx.query(`SELECT * FROM subtasks WHERE task_id = ? AND ${filter}`, [
          taskId,
          ...extra,
        ]),
      });
      out.push({
        table: 'task_occurrences',
        rows: await this.tx.query(
          `SELECT * FROM task_occurrences WHERE task_id = ? AND ${filter}`,
          [taskId, ...extra],
        ),
      });
      out.push({
        table: 'reminders',
        rows: await this.tx.query(
          `SELECT * FROM reminders WHERE target_type = 'task' AND target_id = ? AND ${filter}`,
          [taskId, ...extra],
        ),
      });
    }
    return out;
  }

  async softDeleteTree(root: { type: 'task' | 'project'; id: EntityId }): Promise<void> {
    const rootTable: SyncedTable = root.type === 'task' ? 'tasks' : 'projects';
    const rootRows = (await this.tx.query(
      `SELECT * FROM ${rootTable} WHERE id = ? AND deleted_at_utc IS NULL`,
      [root.id],
    )) as RowObject[];
    if (rootRows.length === 0) return;
    const taskIds = await this.descendantTaskIds(root, true);
    for (const { table, rows } of await this.childRows(taskIds, root.id, true))
      await this.tombstone(table, rows, root.id, true);
    if (root.type === 'project') {
      const tasks = (await this.tx.query(
        'SELECT * FROM tasks WHERE project_id = ? AND deleted_at_utc IS NULL',
        [root.id],
      )) as RowObject[];
      await this.tombstone('tasks', tasks, root.id, true);
    }
    await this.tombstone(rootTable, rootRows, null, true);
  }

  async restoreTree(root: { type: 'task' | 'project'; id: EntityId }): Promise<void> {
    const rootTable: SyncedTable = root.type === 'task' ? 'tasks' : 'projects';
    const rootRows = (await this.tx.query(
      `SELECT * FROM ${rootTable} WHERE id = ? AND deleted_at_utc IS NOT NULL`,
      [root.id],
    )) as RowObject[];
    if (rootRows.length === 0) return;
    await this.tombstone(rootTable, rootRows, null, false);
    if (root.type === 'project') {
      const tasks = (await this.tx.query(
        'SELECT * FROM tasks WHERE project_id = ? AND deleted_by_cascade_of = ?',
        [root.id, root.id],
      )) as RowObject[];
      await this.tombstone('tasks', tasks, null, false);
    }
    const taskIds =
      root.type === 'task'
        ? [root.id]
        : (
            await this.tx.query(
              'SELECT id FROM tasks WHERE project_id = ? AND deleted_at_utc IS NULL',
              [root.id],
            )
          ).map((r) => r['id'] as string);
    for (const { table, rows } of await this.childRows(taskIds, root.id, false))
      await this.tombstone(table, rows, null, false);
  }
}

/** StoragePort over any SqliteExecutor: Tauri IPC on device, node:sqlite in tests. */
export class SqliteStore implements StoragePort {
  constructor(
    private readonly db: SqliteExecutor,
    private readonly clock: ClockPort,
  ) {}

  runInTransaction<T>(fn: (uow: UnitOfWork) => Promise<T>): Promise<T> {
    return this.db.transaction((tx) => fn(new SqliteUnitOfWork(tx, this.clock.nowUtcMs())));
  }
}

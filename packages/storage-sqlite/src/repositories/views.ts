import {
  addDays,
  habitStrength,
  isRecurringDueOn,
  levelProgress,
  maxDate,
  meanProgress,
  taskProgress,
  utcToLocal,
  type CivilDate,
  type EntityId,
  type HabitDay,
  type HabitView,
  type IanaTimezone,
  type ProjectView,
  type StatsView,
  type Reminder,
  type Subtask,
  type Task,
} from '@azu/core';
import type { SqlRunner } from '../driver.js';
import { rowToProject, rowToReminder, rowToSubtask, rowToTask } from './rows.js';

/** Days of history behind habit strength; the EMA forgets older days anyway. */
const STRENGTH_DAYS = 60;

/**
 * Every live habit with its week strip and strength, from two queries. Days before the habit
 * existed are not due, so a new habit starts with no misses.
 */
export async function loadHabits(
  db: SqlRunner,
  today: CivilDate,
  zone: IanaTimezone,
): Promise<HabitView[]> {
  const tasks = (
    await db.query(
      `SELECT * FROM tasks WHERE kind = 'recurring' AND deleted_at_utc IS NULL
       AND status IN ('active', 'paused') ORDER BY status, sort_key, title`,
    )
  ).map(rowToTask);
  if (tasks.length === 0) return [];
  const from = addDays(today, -(STRENGTH_DAYS - 1));
  const occ = await db.query(
    `SELECT task_id, occurrence_date, state FROM task_occurrences
     WHERE deleted_at_utc IS NULL AND occurrence_date BETWEEN ? AND ?`,
    [from, today],
  );
  const states = new Map<string, 'done' | 'skipped'>();
  for (const r of occ)
    states.set(`${String(r['task_id'])}:${String(r['occurrence_date'])}`, r['state'] as 'done');

  return tasks.map((task) => {
    const born = utcToLocal(task.createdAtUtc, zone).date;
    const stateOn = (d: CivilDate): HabitDay => {
      if (d < born || !isRecurringDueOn(task, d)) return 'not_due';
      const s = states.get(`${task.id}:${d}`);
      if (s) return s;
      return d === today ? 'open' : 'missed';
    };
    const history: ('done' | 'skipped' | 'missed')[] = [];
    for (let d = maxDate(from, born); d <= today; d = addDays(d, 1)) {
      const s = stateOn(d);
      if (s === 'done' || s === 'skipped' || s === 'missed') history.push(s);
    }
    const week = Array.from({ length: 7 }, (_, i) => {
      const date = addDays(today, i - 6);
      return { date, state: stateOn(date) };
    });
    return { task, week, strength: habitStrength(history) };
  });
}

export async function loadProjects(db: SqlRunner): Promise<ProjectView[]> {
  const projects = (
    await db.query(
      `SELECT * FROM projects WHERE deleted_at_utc IS NULL AND status <> 'archived'
       ORDER BY status, title`,
    )
  ).map(rowToProject);
  if (projects.length === 0) return [];
  // One row per one-off task with its subtask counts; habits do not count toward progress.
  const rows = await db.query(
    `SELECT t.project_id, t.status,
       (SELECT count(*) FROM subtasks s WHERE s.task_id = t.id AND s.deleted_at_utc IS NULL) AS live,
       (SELECT count(*) FROM subtasks s WHERE s.task_id = t.id AND s.deleted_at_utc IS NULL AND s.is_done = 1) AS done
     FROM tasks t
     WHERE t.project_id IS NOT NULL AND t.kind = 'once' AND t.deleted_at_utc IS NULL
       AND t.status <> 'cancelled'`,
  );
  const byProject = new Map<string, { open: number; done: number; progress: number[] }>();
  for (const r of rows) {
    const key = String(r['project_id']);
    const acc = byProject.get(key) ?? { open: 0, done: 0, progress: [] };
    const completed = r['status'] === 'completed';
    if (completed) acc.done++;
    else acc.open++;
    acc.progress.push(taskProgress(Number(r['live']), Number(r['done']), completed));
    byProject.set(key, acc);
  }
  return projects.map((project) => {
    const acc = byProject.get(project.id);
    return {
      project,
      openTasks: acc?.open ?? 0,
      doneTasks: acc?.done ?? 0,
      progress: meanProgress(acc?.progress ?? []),
    };
  });
}

/** A project's tasks: open first (by date, then manual order), completed last. */
export async function loadProjectTasks(db: SqlRunner, projectId: EntityId): Promise<Task[]> {
  return (
    await db.query(
      `SELECT * FROM tasks WHERE project_id = ? AND deleted_at_utc IS NULL AND status <> 'cancelled'
       ORDER BY status IN ('completed', 'ended'), start_date IS NULL, start_date, sort_key, title`,
      [projectId],
    )
  ).map(rowToTask);
}

/** Undated tasks still to do (§11.2 Inbox). */
export async function loadInbox(db: SqlRunner): Promise<Task[]> {
  return (
    await db.query(
      `SELECT * FROM tasks WHERE kind = 'once' AND horizon = 'unscheduled'
       AND deleted_at_utc IS NULL AND status IN ('pending', 'in_progress')
       ORDER BY sort_key, created_at_utc`,
    )
  ).map(rowToTask);
}

export async function loadStats(db: SqlRunner, today: CivilDate): Promise<StatsView> {
  const [stats] = await db.query('SELECT total_xp FROM user_stats WHERE id = 1');
  const [day] = await db.query(
    'SELECT coalesce(sum(xp), 0) AS xp FROM xp_awards WHERE award_date = ? AND revoked = 0',
    [today],
  );
  const totalXp = Number(stats?.['total_xp'] ?? 0);
  return { totalXp, xpToday: Number(day?.['xp'] ?? 0), ...levelProgress(totalXp) };
}

export interface TaskDetailView {
  readonly task: Task;
  readonly subtasks: Subtask[];
  readonly reminders: Reminder[];
  readonly todayState: 'done' | 'skipped' | null;
}

/** A live task with its live subtasks and, for a habit, today's state. Null once deleted. */
export async function loadTaskDetail(
  db: SqlRunner,
  id: EntityId,
  today: CivilDate,
): Promise<TaskDetailView | null> {
  const [row] = await db.query('SELECT * FROM tasks WHERE id = ? AND deleted_at_utc IS NULL', [id]);
  if (!row) return null;
  const subtasks = (
    await db.query(
      'SELECT * FROM subtasks WHERE task_id = ? AND deleted_at_utc IS NULL ORDER BY sort_key, created_at_utc',
      [id],
    )
  ).map(rowToSubtask);
  const reminders = (
    await db.query(
      `SELECT * FROM reminders WHERE target_type = 'task' AND target_id = ? AND deleted_at_utc IS NULL
       ORDER BY created_at_utc`,
      [id],
    )
  ).map(rowToReminder);
  const [occ] = await db.query(
    `SELECT state FROM task_occurrences
     WHERE task_id = ? AND occurrence_date = ? AND deleted_at_utc IS NULL`,
    [id, today],
  );
  return {
    task: rowToTask(row),
    subtasks,
    reminders,
    todayState: (occ?.['state'] as 'done' | 'skipped' | undefined) ?? null,
  };
}

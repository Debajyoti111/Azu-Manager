import {
  addDays,
  blocksToText,
  countedXp,
  habitStrength,
  isRecurringDueOn,
  levelProgress,
  maxDate,
  meanProgress,
  noteBlocks,
  taskProgress,
  utcToLocal,
  type Attachment,
  type CivilDate,
  type EntityId,
  type HabitDay,
  type HabitView,
  type IanaTimezone,
  type LogView,
  type LogsView,
  type Milestone,
  type MilestoneView,
  type Note,
  type ProjectPage,
  type ProjectView,
  type StatsView,
  type TesterFacts,
  type Reminder,
  type Subtask,
  type Task,
  type TrashItem,
} from '@azu/core';
import type { Row, SqlRunner, SqlValue } from '../driver.js';
import {
  rowToAttachment,
  rowToLink,
  rowToMilestone,
  rowToNote,
  rowToProject,
  rowToReminder,
  rowToSubtask,
  rowToTask,
} from './rows.js';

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
  return projectViews(
    db,
    await db.query(
      `SELECT * FROM projects WHERE deleted_at_utc IS NULL AND status <> 'archived'
       ORDER BY status, title`,
    ),
  );
}

async function projectViews(db: SqlRunner, projectRows: readonly Row[]): Promise<ProjectView[]> {
  const projects = projectRows.map(rowToProject);
  if (projects.length === 0) return [];
  const ids = JSON.stringify(projects.map((p) => p.id));
  // One row per one-off task with its subtask counts; habits do not count toward progress.
  const rows = await db.query(
    `SELECT t.project_id, t.milestone_id, t.status, t.title,
       (SELECT count(*) FROM subtasks s WHERE s.task_id = t.id AND s.deleted_at_utc IS NULL) AS live,
       (SELECT count(*) FROM subtasks s WHERE s.task_id = t.id AND s.deleted_at_utc IS NULL AND s.is_done = 1) AS done
     FROM tasks t
     WHERE t.project_id IN (SELECT value FROM json_each(?)) AND t.kind = 'once'
       AND t.deleted_at_utc IS NULL AND t.status <> 'cancelled'
     ORDER BY t.start_date IS NULL, coalesce(t.end_date, t.start_date), t.sort_key, t.created_at_utc`,
    [ids],
  );
  interface Sum {
    open: number;
    done: number;
    next: string | null;
    progress: number[];
  }
  const sums = new Map<string, Sum>();
  const at = (key: string): Sum => {
    const found = sums.get(key) ?? { open: 0, done: 0, next: null, progress: [] };
    sums.set(key, found);
    return found;
  };
  for (const r of rows) {
    const completed = r['status'] === 'completed';
    const project = at(String(r['project_id']));
    project.progress.push(taskProgress(Number(r['live']), Number(r['done']), completed));
    if (!completed) project.next ??= String(r['title']);
    for (const sum of r['milestone_id'] === null
      ? [project]
      : [project, at(String(r['milestone_id']))])
      if (completed) sum.done++;
      else sum.open++;
  }
  const milestones = (
    await db.query(
      `SELECT * FROM milestones WHERE deleted_at_utc IS NULL
         AND project_id IN (SELECT value FROM json_each(?)) ORDER BY sort_key, start_date`,
      [ids],
    )
  ).map(rowToMilestone);
  const covers = new Map(
    (
      await db.query(
        `SELECT p.id, a.thumb FROM projects p JOIN attachments a ON a.id = p.cover_id
         WHERE a.deleted_at_utc IS NULL AND p.id IN (SELECT value FROM json_each(?))`,
        [ids],
      )
    ).map((r) => [String(r['id']), String(r['thumb'])]),
  );
  return projects.map((project) => {
    const sum = sums.get(project.id);
    return {
      project,
      openTasks: sum?.open ?? 0,
      doneTasks: sum?.done ?? 0,
      progress: meanProgress(sum?.progress ?? []),
      coverThumb: covers.get(project.id) ?? '',
      next: sum?.next ?? null,
      milestones: milestones
        .filter((m) => m.projectId === project.id)
        .map((milestone): MilestoneView => {
          const m = sums.get(milestone.id);
          const openTasks = m?.open ?? 0;
          const doneTasks = m?.done ?? 0;
          const done = milestone.doneAtUtc !== null || (doneTasks > 0 && openTasks === 0);
          return { milestone, openTasks, doneTasks, done };
        }),
    };
  });
}

/** Everything on a project's page, or null once it is deleted. */
export async function loadProjectPage(db: SqlRunner, id: EntityId): Promise<ProjectPage | null> {
  const [view] = await projectViews(
    db,
    await db.query('SELECT * FROM projects WHERE id = ? AND deleted_at_utc IS NULL', [id]),
  );
  if (!view) return null;
  const [tasks, steps, logs, files, links] = await Promise.all([
    loadProjectTasks(db, id),
    db.query(
      `SELECT s.task_id, count(*) AS total, sum(s.is_done) AS done FROM subtasks s
       JOIN tasks t ON t.id = s.task_id
       WHERE t.project_id = ? AND s.deleted_at_utc IS NULL GROUP BY s.task_id`,
      [id],
    ),
    logViews(db, 'n.project_id = ?', [id]),
    db.query(
      `SELECT * FROM attachments WHERE project_id = ? AND role = 'file' AND deleted_at_utc IS NULL
       ORDER BY created_at_utc DESC, id DESC`,
      [id],
    ),
    db.query(
      `SELECT * FROM project_links WHERE project_id = ? AND deleted_at_utc IS NULL
       ORDER BY sort_key, id`,
      [id],
    ),
  ]);
  return {
    view,
    tasks,
    steps: Object.fromEntries(
      steps.map((r) => [
        String(r['task_id']),
        { done: Number(r['done']), total: Number(r['total']) },
      ]),
    ),
    logs,
    files: files.map(rowToAttachment),
    links: links.map(rowToLink),
  };
}

/** Enough of a text for a preview: marks and picture lines take some of it. */
const PREVIEW_SOURCE = 1200;
const PREVIEW = 280;

/** Live logs matching `where`, pinned first, then the latest. Pages are left out. */
async function logViews(
  db: SqlRunner,
  where: string,
  params: readonly SqlValue[] = [],
): Promise<LogView[]> {
  const rows = await db.query(
    `SELECT n.id, n.project_id, n.title, n.subtitle, substr(n.body, 1, ${PREVIEW_SOURCE}) AS body,
       n.format, n.kind, n.book_id, n.page_date, n.pinned, n.created_at_utc, n.updated_at_utc,
       n.deleted_at_utc, n.deleted_by_cascade_of, n.hlc, p.title AS project_title,
       (SELECT a.thumb FROM attachments a WHERE a.note_id = n.id AND a.deleted_at_utc IS NULL
          ORDER BY a.created_at_utc, a.id LIMIT 1) AS thumb,
       (SELECT count(*) FROM notes g WHERE g.book_id = n.id AND g.deleted_at_utc IS NULL) AS pages,
       (SELECT max(g.page_date) FROM notes g WHERE g.book_id = n.id AND g.deleted_at_utc IS NULL) AS last_page
     FROM notes n LEFT JOIN projects p ON p.id = n.project_id
     WHERE n.deleted_at_utc IS NULL AND n.kind <> 'page' AND (${where})
     ORDER BY n.pinned DESC, n.updated_at_utc DESC`,
    params,
  );
  return rows.map((r) => {
    const { body, ...note } = rowToNote(r);
    return {
      note,
      preview: blocksToText(noteBlocks({ body, format: note.format })).slice(0, PREVIEW),
      thumb: String(r['thumb'] ?? ''),
      pages: Number(r['pages']),
      lastPage: (r['last_page'] ?? null) as CivilDate | null,
      projectTitle: r['project_title'] === null ? null : String(r['project_title']),
    };
  });
}

/** The Logs tab. */
export async function loadLogs(db: SqlRunner, today: CivilDate): Promise<LogsView> {
  const from = addDays(today, -6);
  const [logs, days] = await Promise.all([
    logViews(db, '1'),
    db.query(
      `SELECT page_date, count(*) AS n FROM notes
       WHERE kind = 'page' AND deleted_at_utc IS NULL AND page_date BETWEEN ? AND ?
       GROUP BY page_date`,
      [from, today],
    ),
  ]);
  const pages = new Map(days.map((r) => [String(r['page_date']), Number(r['n'])]));
  return {
    notes: logs.filter((l) => l.note.kind === 'note'),
    diaries: logs.filter((l) => l.note.kind === 'diary'),
    week: Array.from({ length: 7 }, (_, i) => {
      const date = addDays(from, i);
      return { date, pages: pages.get(date) ?? 0 };
    }),
  };
}

/** One live log with its whole text. */
export async function loadNote(db: SqlRunner, id: EntityId): Promise<Note | null> {
  const [r] = await db.query('SELECT * FROM notes WHERE id = ? AND deleted_at_utc IS NULL', [id]);
  return r ? rowToNote(r) : null;
}

/** A diary's pages with their text, in the order of their days. */
export async function loadPages(db: SqlRunner, bookId: EntityId): Promise<Note[]> {
  return (
    await db.query(
      `SELECT * FROM notes WHERE book_id = ? AND deleted_at_utc IS NULL
       ORDER BY page_date, created_at_utc, id`,
      [bookId],
    )
  ).map(rowToNote);
}

/** A stored file without its bytes, deleted ones too: an undo may still show them. */
export async function loadAttachment(db: SqlRunner, id: EntityId): Promise<Attachment | null> {
  const [r] = await db.query('SELECT * FROM attachments WHERE id = ?', [id]);
  return r ? rowToAttachment(r) : null;
}

/**
 * A file's bytes as base64 parts, read one at a time so that no single message to the database
 * is large. Null while parts are still on their way from another device.
 */
export async function loadAttachmentChunks(
  db: SqlRunner,
  id: EntityId,
  count: number,
): Promise<string[] | null> {
  const out: string[] = [];
  for (let seq = 0; seq < count; seq++) {
    const [r] = await db.query(
      'SELECT data FROM attachment_chunks WHERE attachment_id = ? AND seq = ?',
      [id, seq],
    );
    if (!r) return null;
    out.push(String(r['data']));
  }
  return out;
}

/** Bytes of the live files of this profile. */
export async function loadFileUsage(db: SqlRunner): Promise<number> {
  const [r] = await db.query(
    'SELECT coalesce(sum(size), 0) AS n FROM attachments WHERE deleted_at_utc IS NULL',
  );
  return Number(r?.['n'] ?? 0);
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

/** Open one-off tasks that start after `today`, soonest first: the Inbox's Planned part. */
export async function loadPlanned(db: SqlRunner, today: CivilDate): Promise<Task[]> {
  return (
    await db.query(
      `SELECT * FROM tasks WHERE kind = 'once' AND start_date > ?
       AND deleted_at_utc IS NULL AND status IN ('pending', 'in_progress')
       ORDER BY start_date, start_time IS NULL, start_time, sort_key`,
      [today],
    )
  ).map(rowToTask);
}

/** What each day counts for, oldest first; days without XP are left out. */
async function countedDays(db: SqlRunner, from: CivilDate | '', to?: CivilDate): Promise<DayXp[]> {
  const rows = await db.query(
    `SELECT award_date AS d, sum(xp) AS xp FROM xp_awards
     WHERE revoked = 0 AND award_date BETWEEN ? AND ? GROUP BY award_date ORDER BY award_date`,
    [from, to ?? '9999'],
  );
  return rows.map((r) => {
    const date = String(r['d']) as CivilDate;
    return { date, xp: countedXp(date, Number(r['xp'])) };
  });
}

export async function loadStats(db: SqlRunner, today: CivilDate): Promise<StatsView> {
  // Added up from the awards each time, so a sync, a restore or a new rule can't leave it behind.
  const days = await countedDays(db, '');
  const totalXp = days.reduce((sum, d) => sum + d.xp, 0);
  const xpToday = days.find((d) => d.date === today)?.xp ?? 0;
  return { totalXp, xpToday, ...levelProgress(totalXp) };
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

const LATE_MS = 2 * 60_000;
const MISSED_MS = 15 * 60_000;

/**
 * The tester report's facts (§11.1). Completion days come from live XP awards, which every
 * completion writes; reminder lateness from `delivered_at_utc` against the planned time.
 */
export async function loadTesterFacts(
  db: SqlRunner,
  today: CivilDate,
  nowUtc: number,
): Promise<TesterFacts> {
  const from = addDays(today, -29);
  const sinceUtc = nowUtc - 30 * 86_400_000;
  const [days] = await db.query(
    `SELECT count(DISTINCT award_date) AS n FROM xp_awards
     WHERE revoked = 0 AND award_date BETWEEN ? AND ?`,
    [from, today],
  );
  const firings = await db.query(
    `SELECT state, fire_at_utc, delivered_at_utc FROM reminder_firings
     WHERE fire_at_utc BETWEEN ? AND ? ORDER BY fire_at_utc`,
    [sinceUtc, nowUtc],
  );
  const late: { fireAtUtc: number; delayMinutes: number }[] = [];
  const missed: { fireAtUtc: number }[] = [];
  for (const f of firings) {
    const fireAt = Number(f['fire_at_utc']);
    const delivered = f['delivered_at_utc'] === null ? null : Number(f['delivered_at_utc']);
    if (f['state'] === 'missed' || (delivered === null && nowUtc - fireAt > MISSED_MS)) {
      if (f['state'] !== 'dismissed') missed.push({ fireAtUtc: fireAt });
    } else if (delivered !== null && delivered - fireAt > LATE_MS) {
      late.push({ fireAtUtc: fireAt, delayMinutes: Math.round((delivered - fireAt) / 60_000) });
    }
  }
  return { activeDays: Number(days?.['n'] ?? 0), late, missed };
}

/** True once any task was ever created here, deleted ones included (onboarding, §11.1). */
export async function hasAnyTask(db: SqlRunner): Promise<boolean> {
  const rows = await db.query('SELECT 1 AS x FROM tasks LIMIT 1');
  return rows.length > 0;
}

/** What can still be restored, newest first (§6.5 Trash). Things inside a deleted one are not listed. */
export async function loadTrash(db: SqlRunner): Promise<TrashItem[]> {
  const rows = await db.query(
    `SELECT 'task' AS type, CASE t.kind WHEN 'recurring' THEN 'habit' ELSE 'task' END AS kind,
       t.id, t.title, t.deleted_at_utc AS at, p.id AS parent, p.title AS origin
     FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
     WHERE t.deleted_at_utc IS NOT NULL AND t.deleted_by_cascade_of IS NULL
     UNION ALL
     SELECT 'project', 'project', id, title, deleted_at_utc, NULL, NULL
     FROM projects WHERE deleted_at_utc IS NOT NULL AND deleted_by_cascade_of IS NULL
     UNION ALL
     SELECT 'milestone', 'milestone', m.id, m.short_name, m.deleted_at_utc, p.id, p.title
     FROM milestones m JOIN projects p ON p.id = m.project_id
     WHERE m.deleted_at_utc IS NOT NULL AND m.deleted_by_cascade_of IS NULL
     UNION ALL
     SELECT 'note', n.kind, n.id, n.title, n.deleted_at_utc, coalesce(b.id, p.id), coalesce(b.title, p.title)
     FROM notes n LEFT JOIN projects p ON p.id = n.project_id LEFT JOIN notes b ON b.id = n.book_id
     WHERE n.deleted_at_utc IS NOT NULL AND n.deleted_by_cascade_of IS NULL
     UNION ALL
     SELECT 'attachment', 'attachment', a.id, a.name, a.deleted_at_utc, p.id, p.title
     FROM attachments a JOIN projects p ON p.id = a.project_id
     WHERE a.role = 'file' AND a.deleted_at_utc IS NOT NULL AND a.deleted_by_cascade_of IS NULL
     UNION ALL
     SELECT 'link', 'link', l.id, l.title, l.deleted_at_utc, p.id, p.title
     FROM project_links l JOIN projects p ON p.id = l.project_id
     WHERE l.deleted_at_utc IS NOT NULL AND l.deleted_by_cascade_of IS NULL
     ORDER BY at DESC LIMIT 200`,
  );
  return rows.map((r) => ({
    root: { type: String(r['type']) as TrashItem['root']['type'], id: r['id'] as EntityId },
    kind: String(r['kind']) as TrashItem['kind'],
    title: String(r['title']),
    deletedAtUtc: Number(r['at']),
    from: r['origin'] === null ? null : String(r['origin']),
    parentId: r['parent'] as EntityId | null,
  }));
}

/** LIKE wildcards in user text match literally. */
const likePattern = (text: string): string => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * Live tasks whose title or description contains the text, title matches first. A plain
 * LIKE scan is fast enough for Phase 1-sized data; FTS5 can replace it behind this function.
 */
export async function searchTasks(db: SqlRunner, text: string, limit = 50): Promise<Task[]> {
  const q = text.trim();
  if (!q) return [];
  const pattern = likePattern(q.slice(0, 200));
  return (
    await db.query(
      `SELECT * FROM tasks WHERE deleted_at_utc IS NULL
         AND (title LIKE ?1 ESCAPE '\\' OR description LIKE ?1 ESCAPE '\\')
       ORDER BY (title LIKE ?1 ESCAPE '\\') DESC, status IN ('completed', 'cancelled'), updated_at_utc DESC
       LIMIT ?2`,
      [pattern, limit],
    )
  ).map(rowToTask);
}

export interface DayXp {
  readonly date: CivilDate;
  readonly xp: number;
}

/** XP earned per day for the last `days` days ending today, oldest first, zero-filled. */
export async function loadXpHistory(db: SqlRunner, today: CivilDate, days = 84): Promise<DayXp[]> {
  const from = addDays(today, -(days - 1));
  const byDay = new Map((await countedDays(db, from, today)).map((d) => [d.date, d.xp]));
  return Array.from({ length: days }, (_, i) => {
    const date = addDays(from, i);
    return { date, xp: byDay.get(date) ?? 0 };
  });
}

/** Live milestones of a project, in order. */
export async function loadMilestones(db: SqlRunner, projectId: EntityId): Promise<Milestone[]> {
  return (
    await db.query(
      'SELECT * FROM milestones WHERE project_id = ? AND deleted_at_utc IS NULL ORDER BY sort_key',
      [projectId],
    )
  ).map(rowToMilestone);
}

/** Live logs with their whole text, pinned first, then most recently edited. */
export async function loadNotes(db: SqlRunner): Promise<Note[]> {
  return (
    await db.query(
      'SELECT * FROM notes WHERE deleted_at_utc IS NULL ORDER BY pinned DESC, updated_at_utc DESC',
    )
  ).map(rowToNote);
}

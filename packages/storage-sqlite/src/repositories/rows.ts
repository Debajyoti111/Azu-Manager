import type {
  Attachment,
  CivilDate,
  EntityId,
  Hlc,
  IanaTimezone,
  Milestone,
  Note,
  Project,
  ProjectLink,
  Reminder,
  ReminderTrigger,
  Subtask,
  Task,
  TaskOccurrence,
  TaskSchedule,
  WallTime,
  WeekdayMask,
  XpAward,
} from '@azu/core';
import type { Row, SqlValue } from '../driver.js';

// Rows come from our own schema, whose CHECK constraints already enforce every invariant
// (§1 principle 2), so mapping trusts the shapes instead of re-validating each column.
const str = (r: Row, k: string): string => r[k] as string;
const strOrNull = (r: Row, k: string): string | null => (r[k] ?? null) as string | null;
const num = (r: Row, k: string): number => Number(r[k]);
const numOrNull = (r: Row, k: string): number | null =>
  r[k] === null || r[k] === undefined ? null : Number(r[k]);

export type RowObject = Record<string, SqlValue>;

function metaToRow(m: {
  createdAtUtc: number;
  updatedAtUtc: number;
  deletedAtUtc: number | null;
  deletedByCascadeOf: EntityId | null;
  hlc: Hlc;
}): RowObject {
  return {
    created_at_utc: m.createdAtUtc,
    updated_at_utc: m.updatedAtUtc,
    deleted_at_utc: m.deletedAtUtc,
    deleted_by_cascade_of: m.deletedByCascadeOf,
    hlc: m.hlc,
  };
}

function rowToMeta(r: Row) {
  return {
    createdAtUtc: num(r, 'created_at_utc'),
    updatedAtUtc: num(r, 'updated_at_utc'),
    deletedAtUtc: numOrNull(r, 'deleted_at_utc'),
    deletedByCascadeOf: strOrNull(r, 'deleted_by_cascade_of') as EntityId | null,
    hlc: str(r, 'hlc') as Hlc,
  };
}

export function scheduleColumns(s: TaskSchedule): RowObject {
  const base: RowObject = {
    kind: s.kind,
    horizon: s.horizon,
    weekday_mask: null,
    start_date: null,
    end_date: null,
    start_time: null,
    end_time: null,
    due_time: null,
  };
  switch (s.horizon) {
    case 'intraday':
      return {
        ...base,
        weekday_mask: s.weekdays,
        start_time: s.startTime,
        end_time: s.endTime,
        start_date: s.activeDateRange?.start ?? null,
        end_date: s.activeDateRange?.end ?? null,
      };
    case 'flexible':
      return {
        ...base,
        weekday_mask: s.weekdays,
        start_date: s.activeDateRange?.start ?? null,
        end_date: s.activeDateRange?.end ?? null,
      };
    case 'dated':
      return {
        ...base,
        start_date: s.date,
        end_date: s.date,
        start_time: s.startTime,
        end_time: s.endTime,
      };
    case 'long_term':
      return {
        ...base,
        start_date: s.dateRange.start,
        end_date: s.dateRange.end,
        start_time: s.startTime,
        end_time: s.endTime,
        due_time: s.dueTime,
      };
    case 'unscheduled':
      return base;
  }
}

function rowToSchedule(r: Row): TaskSchedule {
  const start = strOrNull(r, 'start_date') as CivilDate | null;
  const end = strOrNull(r, 'end_date') as CivilDate | null;
  const range = start !== null && end !== null ? { start, end } : null;
  const startTime = strOrNull(r, 'start_time') as WallTime | null;
  const endTime = strOrNull(r, 'end_time') as WallTime | null;
  switch (str(r, 'horizon')) {
    case 'intraday':
      return {
        kind: 'recurring',
        horizon: 'intraday',
        weekdays: num(r, 'weekday_mask') as WeekdayMask,
        startTime: startTime as WallTime,
        endTime,
        activeDateRange: range,
      };
    case 'flexible':
      return {
        kind: 'recurring',
        horizon: 'flexible',
        weekdays: num(r, 'weekday_mask') as WeekdayMask,
        activeDateRange: range,
      };
    case 'dated':
      return { kind: 'once', horizon: 'dated', date: start as CivilDate, startTime, endTime };
    case 'long_term':
      return {
        kind: 'once',
        horizon: 'long_term',
        dateRange: range as { start: CivilDate; end: CivilDate },
        startTime,
        endTime,
        dueTime: strOrNull(r, 'due_time') as WallTime | null,
      };
    default:
      return { kind: 'once', horizon: 'unscheduled' };
  }
}

export const taskToRow = (t: Task): RowObject => ({
  id: t.id,
  title: t.title,
  description: t.description,
  ...scheduleColumns(t.schedule),
  project_id: t.projectId,
  milestone_id: t.projectId === null ? null : (t.milestoneId ?? null),
  pinned_timezone: t.pinnedTimezone,
  status: t.status,
  completed_at_utc: t.completedAtUtc,
  effort: t.effort,
  custom_values_json: '{}',
  sort_key: t.sortKey,
  ...metaToRow(t),
});

export const rowToTask = (r: Row): Task => ({
  id: str(r, 'id') as EntityId,
  title: str(r, 'title'),
  description: str(r, 'description'),
  projectId: strOrNull(r, 'project_id') as EntityId | null,
  milestoneId: strOrNull(r, 'milestone_id') as EntityId | null,
  schedule: rowToSchedule(r),
  pinnedTimezone: strOrNull(r, 'pinned_timezone') as IanaTimezone | null,
  status: str(r, 'status') as Task['status'],
  completedAtUtc: numOrNull(r, 'completed_at_utc'),
  effort: numOrNull(r, 'effort') as Task['effort'],
  sortKey: str(r, 'sort_key'),
  ...rowToMeta(r),
});

export const projectToRow = (p: Project): RowObject => ({
  id: p.id,
  title: p.title,
  description: p.description,
  start_date: p.dates.start,
  end_date: p.dates.end,
  status: p.status,
  color_token: p.colorToken,
  icon_token: p.iconToken,
  custom_field_schema_json: '[]',
  cover_id: p.coverId,
  attachments_on: p.attachmentsOn ? 1 : 0,
  diaries_on: p.diariesOn ? 1 : 0,
  ...metaToRow(p),
});

export const rowToProject = (r: Row): Project => ({
  id: str(r, 'id') as EntityId,
  title: str(r, 'title'),
  description: str(r, 'description'),
  dates: {
    start: str(r, 'start_date') as CivilDate,
    end: strOrNull(r, 'end_date') as CivilDate | null,
  },
  status: str(r, 'status') as Project['status'],
  colorToken: str(r, 'color_token'),
  iconToken: str(r, 'icon_token'),
  coverId: strOrNull(r, 'cover_id') as EntityId | null,
  attachmentsOn: num(r, 'attachments_on') === 1,
  diariesOn: num(r, 'diaries_on') === 1,
  ...rowToMeta(r),
});

export const subtaskToRow = (s: Subtask): RowObject => ({
  id: s.id,
  task_id: s.taskId,
  text: s.text,
  is_done: s.isDone ? 1 : 0,
  sort_key: s.sortKey,
  ...metaToRow(s),
});

export const rowToSubtask = (r: Row): Subtask => ({
  id: str(r, 'id') as EntityId,
  taskId: str(r, 'task_id') as EntityId,
  text: str(r, 'text'),
  isDone: num(r, 'is_done') === 1,
  sortKey: str(r, 'sort_key'),
  ...rowToMeta(r),
});

export const occurrenceToRow = (o: TaskOccurrence): RowObject => ({
  id: o.id,
  task_id: o.taskId,
  occurrence_date: o.occurrenceDate,
  state: o.state,
  completed_at_utc: o.completedAtUtc,
  ...metaToRow(o),
});

export const rowToOccurrence = (r: Row): TaskOccurrence => ({
  id: str(r, 'id') as EntityId,
  taskId: str(r, 'task_id') as EntityId,
  occurrenceDate: str(r, 'occurrence_date') as CivilDate,
  state: str(r, 'state') as TaskOccurrence['state'],
  completedAtUtc: num(r, 'completed_at_utc'),
  ...rowToMeta(r),
});

function triggerColumns(t: ReminderTrigger): RowObject {
  return {
    trigger_mode: t.mode === 'minutes_after' ? 'at_start' : t.mode,
    offset_minutes: t.mode === 'minutes_before' ? t.offsetMinutes : null,
    custom_date: t.mode === 'custom_time' ? t.customDate : null,
    custom_time: t.mode === 'custom_time' ? t.customTime : null,
    after_minutes: t.mode === 'minutes_after' ? t.offsetMinutes : null,
  };
}

function rowToTrigger(r: Row): ReminderTrigger {
  switch (str(r, 'trigger_mode')) {
    case 'minutes_before':
      return { mode: 'minutes_before', offsetMinutes: num(r, 'offset_minutes') };
    case 'at_due':
      return { mode: 'at_due' };
    case 'custom_time':
      return {
        mode: 'custom_time',
        customDate: strOrNull(r, 'custom_date') as CivilDate | null,
        customTime: str(r, 'custom_time') as WallTime,
      };
    default: {
      const after = numOrNull(r, 'after_minutes');
      return after === null
        ? { mode: 'at_start' }
        : { mode: 'minutes_after', offsetMinutes: after };
    }
  }
}

export const reminderToRow = (m: Reminder): RowObject => ({
  id: m.id,
  target_type: m.targetType,
  target_id: m.targetId,
  delivery: m.delivery,
  ...triggerColumns(m.trigger),
  snooze_minutes: m.snoozeMinutes,
  enabled: m.enabled ? 1 : 0,
  ...metaToRow(m),
});

export const rowToReminder = (r: Row): Reminder => ({
  id: str(r, 'id') as EntityId,
  targetType: 'task',
  targetId: str(r, 'target_id') as EntityId,
  delivery: str(r, 'delivery') as Reminder['delivery'],
  trigger: rowToTrigger(r),
  snoozeMinutes: num(r, 'snooze_minutes'),
  enabled: num(r, 'enabled') === 1,
  ...rowToMeta(r),
});

export const xpToRow = (x: XpAward): RowObject => ({
  source_key: x.sourceKey,
  event_type: x.eventType,
  award_date: x.awardDate,
  xp: x.xp,
  awarded_at_utc: x.awardedAtUtc,
  revoked: x.revoked ? 1 : 0,
  hlc: x.hlc,
});

export const rowToXp = (r: Row): XpAward => ({
  sourceKey: str(r, 'source_key'),
  eventType: str(r, 'event_type') as XpAward['eventType'],
  awardDate: str(r, 'award_date') as CivilDate,
  xp: num(r, 'xp'),
  awardedAtUtc: num(r, 'awarded_at_utc'),
  revoked: num(r, 'revoked') === 1,
  hlc: str(r, 'hlc') as Hlc,
});

export const milestoneToRow = (m: Milestone): RowObject => ({
  id: m.id,
  project_id: m.projectId,
  short_name: m.shortName,
  title: m.title,
  description: '',
  start_date: m.start,
  end_date: m.end,
  sort_key: m.sortKey,
  done_at_utc: m.doneAtUtc,
  ...metaToRow(m),
});

export const rowToMilestone = (r: Row): Milestone => ({
  id: str(r, 'id') as EntityId,
  projectId: str(r, 'project_id') as EntityId,
  shortName: str(r, 'short_name'),
  title: str(r, 'title'),
  start: str(r, 'start_date') as CivilDate,
  end: str(r, 'end_date') as CivilDate,
  sortKey: str(r, 'sort_key'),
  doneAtUtc: numOrNull(r, 'done_at_utc'),
  ...rowToMeta(r),
});

export const noteToRow = (n: Note): RowObject => ({
  id: n.id,
  project_id: n.projectId,
  title: n.title,
  subtitle: n.subtitle,
  body: n.body,
  format: n.format,
  kind: n.kind,
  book_id: n.bookId,
  page_date: n.pageDate,
  pinned: n.pinned ? 1 : 0,
  ...metaToRow(n),
});

export const rowToNote = (r: Row): Note => ({
  id: str(r, 'id') as EntityId,
  projectId: strOrNull(r, 'project_id') as EntityId | null,
  title: str(r, 'title'),
  subtitle: str(r, 'subtitle'),
  body: str(r, 'body'),
  format: str(r, 'format') as Note['format'],
  kind: str(r, 'kind') as Note['kind'],
  bookId: strOrNull(r, 'book_id') as EntityId | null,
  pageDate: strOrNull(r, 'page_date') as CivilDate | null,
  pinned: num(r, 'pinned') === 1,
  ...rowToMeta(r),
});

export const attachmentToRow = (a: Attachment): RowObject => ({
  id: a.id,
  project_id: a.projectId,
  note_id: a.noteId,
  role: a.role,
  name: a.name,
  mime: a.mime,
  size: a.size,
  width: a.width,
  height: a.height,
  thumb: a.thumb,
  chunk_count: a.chunkCount,
  ...metaToRow(a),
});

export const rowToAttachment = (r: Row): Attachment => ({
  id: str(r, 'id') as EntityId,
  projectId: strOrNull(r, 'project_id') as EntityId | null,
  noteId: strOrNull(r, 'note_id') as EntityId | null,
  role: str(r, 'role') as Attachment['role'],
  name: str(r, 'name'),
  mime: str(r, 'mime'),
  size: num(r, 'size'),
  width: numOrNull(r, 'width'),
  height: numOrNull(r, 'height'),
  thumb: str(r, 'thumb'),
  chunkCount: num(r, 'chunk_count'),
  ...rowToMeta(r),
});

export const linkToRow = (l: ProjectLink): RowObject => ({
  id: l.id,
  project_id: l.projectId,
  title: l.title,
  url: l.url,
  sort_key: l.sortKey,
  ...metaToRow(l),
});

export const rowToLink = (r: Row): ProjectLink => ({
  id: str(r, 'id') as EntityId,
  projectId: str(r, 'project_id') as EntityId,
  title: str(r, 'title'),
  url: str(r, 'url'),
  sortKey: str(r, 'sort_key'),
  ...rowToMeta(r),
});

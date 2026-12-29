import {
  dateRange,
  describeSchedule,
  isRecurringDueOn,
  maskDays,
  parseCivilDate,
  parseEntityId,
  parseWallTime,
  validateReminderFor,
  validateSchedule,
  weekdayMaskFromDays,
  type CivilDate,
  type DomainError,
  type EntityId,
  type NewReminder,
  type Note,
  type ReminderTrigger,
  type TrashItem,
  type TreeRoot,
  type Result,
  type Task,
  type TaskEdit,
  type TaskSchedule,
  type WallTime,
  type Weekday,
  type WeekdayMask,
} from '@azu/core';
import type { AgentLevel, AzuApi } from '@azu/ui';

/**
 * Executes one assistant tool call against the same api the screens use, so validation, XP,
 * reminders, sync changes and refresh all behave as if the person had done it. Rust has already
 * checked the token, level and argument shapes; they are checked again here because this side
 * is the one that writes.
 */

export type AgentOutcome =
  | { readonly ok: true; readonly data: Record<string, unknown> }
  | { readonly ok: false; readonly code: string; readonly message: string };

class Refused extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const invalid = (message: string): Refused => new Refused('validation', message);

function unwrap<T>(r: Result<T, DomainError>): T {
  if (r.ok) return r.value;
  const e = r.error;
  switch (e.kind) {
    case 'validation':
      throw invalid(`${e.field}: ${e.message}`);
    case 'not_found':
      throw new Refused('not_found', `There is no ${e.entity} with id ${e.id}.`);
    case 'range_conflict':
      throw invalid(e.conflicts.map((c) => c.reason).join('; '));
    case 'open_subtasks':
      throw new Refused(
        'open_subtasks',
        `These subtasks are still open: ${e.subtasks.join('; ')}. Ask the person, then finish them one by one or call again with include_subtasks true.`,
      );
  }
}

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

/**
 * Reads a call's arguments. `end` refuses anything that was not read, so a handler reads every
 * argument before it writes.
 */
class Args {
  private readonly left: Map<string, unknown>;

  constructor(value: unknown, at = 'arguments') {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      throw invalid(`${at} must be an object`);
    this.left = new Map(Object.entries(value));
  }

  private take(name: string): unknown {
    const v = this.left.get(name);
    this.left.delete(name);
    return v;
  }

  has(name: string): boolean {
    return this.left.has(name);
  }

  optString(name: string): string | undefined {
    const v = this.take(name);
    if (v === undefined) return undefined;
    if (typeof v !== 'string') throw invalid(`${name} must be text`);
    return v;
  }

  string(name: string): string {
    const v = this.optString(name);
    if (v === undefined) throw invalid(`${name} is required`);
    return v;
  }

  optBool(name: string): boolean | undefined {
    const v = this.take(name);
    if (v === undefined) return undefined;
    if (typeof v !== 'boolean') throw invalid(`${name} must be true or false`);
    return v;
  }

  optInt(name: string, min: number, max: number): number | undefined {
    const v = this.take(name);
    if (v === undefined) return undefined;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max)
      throw invalid(`${name} must be a whole number from ${min} to ${max}`);
    return v;
  }

  optList(name: string, max: number): readonly unknown[] | undefined {
    const v = this.take(name);
    if (v === undefined) return undefined;
    if (!Array.isArray(v) || v.length > max)
      throw invalid(`${name} must be a list of at most ${max}`);
    return v as readonly unknown[];
  }

  /** undefined: not given; null: clear it. */
  patch<T>(name: string, parse: (text: string) => Result<T, DomainError>): T | null | undefined {
    const v = this.take(name);
    if (v === undefined || v === null) return v;
    if (typeof v !== 'string') throw invalid(`${name} must be text or null`);
    const r = parse(v);
    if (!r.ok) throw invalid(`${name}: ${r.error.kind === 'validation' ? r.error.message : v}`);
    return r.value;
  }

  private opt<T>(name: string, parse: (text: string) => Result<T, DomainError>): T | undefined {
    const v = this.patch(name, parse);
    if (v === null) throw invalid(`${name} cannot be null`);
    return v;
  }

  id(name: string): EntityId {
    const v = this.opt(name, parseEntityId);
    if (v === undefined) throw invalid(`${name} is required`);
    return v;
  }

  optId = (name: string): EntityId | undefined => this.opt(name, parseEntityId);
  optDate = (name: string): CivilDate | undefined => this.opt(name, parseCivilDate);
  optTime = (name: string): WallTime | undefined => this.opt(name, parseWallTime);

  optWeekdays(name: string): WeekdayMask | undefined {
    const list = this.optList(name, 7);
    if (list === undefined) return undefined;
    const days = list.map((d) => {
      const i = DAYS.indexOf(d as (typeof DAYS)[number]);
      if (i < 0) throw invalid(`${name} takes mon, tue, wed, thu, fri, sat or sun`);
      return i as Weekday;
    });
    return unwrap(weekdayMaskFromDays(days));
  }

  end(): void {
    const [extra] = this.left.keys();
    if (extra !== undefined) throw invalid(`unknown field "${extra}"`);
  }
}

// ---- output ----

type Names = ReadonlyMap<EntityId, string>;

const projectNames = async (api: AzuApi): Promise<Names> =>
  new Map((await api.projects()).map((p) => [p.project.id, p.project.title]));

/**
 * A read that only decorates the answer of a write. Failing it must not report a saved change as
 * failed, or the assistant would make the change again.
 */
const bestEffort = <T>(read: Promise<T>): Promise<T | null> =>
  read.catch((e: unknown) => {
    console.error('assistant could not read back a change', e);
    return null;
  });

/** Leaves out what a task does not have, to keep answers short. */
const compact = (o: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));

function scheduleFields(s: TaskSchedule): Record<string, unknown> {
  switch (s.horizon) {
    case 'intraday':
    case 'flexible':
      return {
        repeat_days: maskDays(s.weekdays).map((d) => DAYS[d]),
        time: s.horizon === 'intraday' ? s.startTime : null,
        end_time: s.horizon === 'intraday' ? s.endTime : null,
        date: s.activeDateRange?.start,
        end_date: s.activeDateRange?.end,
      };
    case 'dated':
      return { date: s.date, time: s.startTime, end_time: s.endTime };
    case 'long_term':
      return {
        date: s.dateRange.start,
        end_date: s.dateRange.end,
        time: s.startTime,
        end_time: s.endTime,
        due_time: s.dueTime,
      };
    case 'unscheduled':
      return {};
  }
}

function taskOut(t: Task, names: Names): Record<string, unknown> {
  const habit = t.schedule.kind === 'recurring';
  return compact({
    id: t.id,
    title: t.title,
    type: habit ? 'habit' : 'task',
    done: habit ? null : t.status === 'completed',
    in_progress: t.status === 'in_progress' ? true : null,
    schedule: describeSchedule(t.schedule),
    ...scheduleFields(t.schedule),
    project_id: t.projectId,
    project: t.projectId === null ? null : names.get(t.projectId),
    milestone_id: t.milestoneId,
    has_notes: t.description === '' ? null : true,
  });
}

function listOut(key: string, all: readonly unknown[], limit: number): Record<string, unknown> {
  return { [key]: all.slice(0, limit), total: all.length, truncated: all.length > limit };
}

const limitOf = (a: Args): number => a.optInt('limit', 1, 200) ?? 50;

const noteOut = (n: Note, body: string): Record<string, unknown> =>
  compact({
    id: n.id,
    kind: n.kind,
    title: n.title,
    subtitle: n.subtitle || null,
    pinned: n.pinned,
    project_id: n.projectId,
    diary_id: n.bookId,
    date: n.pageDate,
    format: n.format,
    body,
  });

/** What a write answers: enough to find the log again, without repeating its text. */
const savedNote = (n: Note): Record<string, unknown> => ({
  note: compact({
    id: n.id,
    kind: n.kind,
    title: n.title,
    pinned: n.pinned,
    diary_id: n.bookId,
    date: n.pageDate,
  }),
});

const TRASHABLE = {
  project: 'project',
  milestone: 'milestone',
  file: 'attachment',
  link: 'link',
} as const satisfies Record<string, TreeRoot['type']>;

/** Tasks and notes have tools of their own. */
function rootOf(a: Args): { type: (typeof TRASHABLE)[keyof typeof TRASHABLE]; id: EntityId } {
  const type = a.string('type');
  const id = a.id('id');
  if (!Object.hasOwn(TRASHABLE, type)) throw invalid('type is project, milestone, file or link');
  return { type: TRASHABLE[type as keyof typeof TRASHABLE], id };
}

const trashOut = (i: TrashItem): Record<string, unknown> =>
  compact({
    id: i.root.id,
    type: i.kind === 'attachment' ? 'file' : i.kind,
    title: i.title,
    from: i.from,
    deleted_at: new Date(i.deletedAtUtc).toISOString(),
  });

const EXCERPT = 200;
const excerpt = (text: string): string =>
  text.length > EXCERPT ? `${text.slice(0, EXCERPT)}…` : text;
/** Most items of one kind in a day's plan. */
const DAY_MAX = 200;

// ---- lookups ----

async function liveTask(api: AzuApi, id: EntityId) {
  const found = await api.task(id);
  if (!found) throw new Refused('not_found', `There is no task with id ${id}. It may be in Trash.`);
  return found;
}

async function liveNote(api: AzuApi, id: EntityId): Promise<Note> {
  const note = await api.note(id);
  if (!note) throw new Refused('not_found', `There is no note with id ${id}. It may be in Trash.`);
  return note;
}

async function liveProject(api: AzuApi, id: EntityId) {
  const found = (await api.projects()).find((p) => p.project.id === id);
  if (!found) throw new Refused('not_found', `There is no project with id ${id}.`);
  return found.project;
}

async function savedTask(api: AzuApi, task: Task): Promise<Record<string, unknown>> {
  return { task: taskOut(task, (await bestEffort(projectNames(api))) ?? new Map()) };
}

// ---- schedules and reminders ----

interface When {
  readonly date?: CivilDate | null | undefined;
  readonly endDate?: CivilDate | null | undefined;
  readonly time?: WallTime | null | undefined;
  readonly endTime?: WallTime | null | undefined;
  readonly dueTime?: WallTime | null | undefined;
}

function habitSchedule(weekdays: WeekdayMask, w: When): TaskSchedule {
  if (w.dueTime) throw invalid('due_time does not apply to a habit');
  const date = w.date ?? null;
  const endDate = w.endDate ?? null;
  if ((date === null) !== (endDate === null))
    throw invalid('a habit needs both date and end_date to be limited to a period, or neither');
  const activeDateRange = date && endDate ? unwrap(dateRange(date, endDate)) : null;
  if (w.time)
    return {
      kind: 'recurring',
      horizon: 'intraday',
      weekdays,
      startTime: w.time,
      endTime: w.endTime ?? null,
      activeDateRange,
    };
  if (w.endTime) throw invalid('end_time needs time');
  return { kind: 'recurring', horizon: 'flexible', weekdays, activeDateRange };
}

function onceSchedule(w: When): TaskSchedule {
  const { date, endDate } = w;
  const startTime = w.time ?? null;
  const endTime = w.endTime ?? null;
  if (!date) {
    if (endDate || startTime || endTime || w.dueTime)
      throw invalid('a task needs a date before it can have times or an end date');
    return { kind: 'once', horizon: 'unscheduled' };
  }
  if (endDate)
    return {
      kind: 'once',
      horizon: 'long_term',
      dateRange: unwrap(dateRange(date, endDate)),
      startTime,
      endTime,
      dueTime: w.dueTime ?? null,
    };
  if (w.dueTime) throw invalid('due_time needs end_date (a multi-day task)');
  return { kind: 'once', horizon: 'dated', date, startTime, endTime };
}

/** A new value wins, null clears, and a missing one keeps what was there. */
const merged = <T>(next: T | null | undefined, old: T | null): T | null =>
  next === undefined ? old : next;

function patchSchedule(
  old: TaskSchedule,
  weekdays: WeekdayMask | undefined,
  p: When,
): TaskSchedule {
  if (old.kind === 'recurring') {
    const range = old.activeDateRange;
    const time = merged(p.time, old.horizon === 'intraday' ? old.startTime : null);
    return habitSchedule(weekdays ?? old.weekdays, {
      date: merged(p.date, range?.start ?? null),
      endDate: merged(p.endDate, range?.end ?? null),
      time,
      // Clearing the start time clears the end time with it.
      endTime: merged(p.endTime, time && old.horizon === 'intraday' ? old.endTime : null),
      dueTime: p.dueTime,
    });
  }
  if (weekdays !== undefined) throw invalid('a task cannot become a habit, or a habit a task');
  // Moving a task to the Inbox drops its times.
  if (p.date === null) return onceSchedule(p);
  const oldDate =
    old.horizon === 'dated' ? old.date : old.horizon === 'long_term' ? old.dateRange.start : null;
  const times = old.horizon === 'unscheduled' ? null : old;
  const time = merged(p.time, times?.startTime ?? null);
  const endDate = merged(p.endDate, old.horizon === 'long_term' ? old.dateRange.end : null);
  return onceSchedule({
    date: p.date ?? oldDate,
    endDate,
    time,
    endTime: merged(p.endTime, time ? (times?.endTime ?? null) : null),
    dueTime: merged(p.dueTime, endDate && old.horizon === 'long_term' ? old.dueTime : null),
  });
}

/** Reads one reminder's arguments; used on its own and inside create_task. */
function reminderFrom(a: Args): NewReminder {
  const type = a.string('type');
  const minutes = a.optInt('minutes_before', 0, 10_080);
  const after = a.optInt('minutes_after', 1, 1440);
  const time = a.optTime('time');
  const date = a.optDate('date');
  const delivery = a.optString('delivery') ?? 'notification';
  const snoozeMinutes = a.optInt('snooze_minutes', 1, 1440);
  if (delivery !== 'notification' && delivery !== 'alarm')
    throw invalid('delivery is notification or alarm');
  let trigger: ReminderTrigger;
  switch (type) {
    case 'at_start':
      trigger = { mode: 'at_start' };
      break;
    case 'at_end':
    case 'at_due':
      trigger = { mode: 'at_due' };
      break;
    case 'before_start':
      if (minutes === undefined) throw invalid('before_start needs minutes_before');
      trigger = { mode: 'minutes_before', offsetMinutes: minutes };
      break;
    case 'after_start':
      if (after === undefined) throw invalid('after_start needs minutes_after');
      trigger = { mode: 'minutes_after', offsetMinutes: after };
      break;
    case 'at_time':
      if (time === undefined) throw invalid('at_time needs time');
      trigger = { mode: 'custom_time', customDate: date ?? null, customTime: time };
      break;
    default:
      throw invalid('type is at_start, at_end, before_start, after_start, at_due or at_time');
  }
  if (minutes !== undefined && type !== 'before_start')
    throw invalid('minutes_before goes with before_start');
  if (after !== undefined && type !== 'after_start')
    throw invalid('minutes_after goes with after_start');
  if ((time !== undefined || date !== undefined) && type !== 'at_time')
    throw invalid('time and date go with at_time');
  return { delivery, trigger, ...(snoozeMinutes === undefined ? {} : { snoozeMinutes }) };
}

async function checkMilestone(api: AzuApi, projectId: EntityId | null, id: EntityId) {
  if (projectId === null) throw invalid('milestone_id needs a project');
  if (!(await api.milestones(projectId)).some((m) => m.id === id))
    throw invalid('milestone_id is not a milestone of that project');
}

// ---- the tools ----

/** Everything is checked before the first write, so a refused call changes nothing. */
async function createTask(api: AzuApi, a: Args): Promise<Record<string, unknown>> {
  const title = a.string('title');
  const description = a.optString('notes');
  const projectId = a.optId('project_id') ?? null;
  const milestoneId = a.optId('milestone_id');
  const when: When = {
    date: a.optDate('date'),
    endDate: a.optDate('end_date'),
    time: a.optTime('time'),
    endTime: a.optTime('end_time'),
    dueTime: a.optTime('due_time'),
  };
  const weekdays = a.optWeekdays('repeat_days');
  const reminders = (a.optList('reminders', 5) ?? []).map((item) => {
    const r = new Args(item, 'a reminder');
    const reminder = reminderFrom(r);
    r.end();
    return reminder;
  });
  const subtasks = (a.optList('subtasks', 30) ?? []).map((s) => {
    if (typeof s !== 'string' || s.trim().length < 1 || s.trim().length > 500)
      throw invalid('each subtask is 1 to 500 characters of text');
    return s;
  });
  a.optString('request_id'); // Rust remembers it, so a retry is not run again.
  a.end();

  const schedule = unwrap(
    validateSchedule(weekdays === undefined ? onceSchedule(when) : habitSchedule(weekdays, when)),
  );
  if (schedule.kind === 'recurring' && subtasks.length > 0)
    throw invalid('habits do not have subtasks');
  for (const r of reminders)
    unwrap(validateReminderFor(schedule, r.trigger, r.snoozeMinutes ?? 10));
  if (milestoneId !== undefined) await checkMilestone(api, projectId, milestoneId);

  let task = unwrap(
    await api.createTask({
      title,
      schedule,
      projectId,
      ...(description === undefined ? {} : { description }),
    }),
  );
  // The task exists from here on: say what else failed instead of reporting total failure.
  const warnings: string[] = [];
  const extra = async <T>(what: string, run: () => Promise<Result<T, DomainError>>) => {
    try {
      return unwrap(await run());
    } catch (e) {
      warnings.push(`${what}: ${e instanceof Refused ? e.message : 'could not be saved'}`);
      return null;
    }
  };
  if (milestoneId !== undefined)
    task = (await extra('milestone', () => api.updateTask(task.id, { milestoneId }))) ?? task;
  for (const r of reminders) await extra('reminder', () => api.addReminder(task.id, r));
  for (const s of subtasks) await extra('subtask', () => api.addSubtask(task.id, s));
  return {
    ...(await savedTask(api, task)),
    ...(warnings.length > 0
      ? { warnings, note: 'The task was created. Do not create it again.' }
      : {}),
  };
}

async function updateTask(api: AzuApi, a: Args): Promise<Record<string, unknown>> {
  const id = a.id('task_id');
  const title = a.optString('title');
  const description = a.optString('notes');
  const projectId = a.patch('project_id', parseEntityId);
  const milestoneId = a.patch('milestone_id', parseEntityId);
  const moves = ['date', 'end_date', 'time', 'end_time', 'due_time', 'repeat_days'].some((k) =>
    a.has(k),
  );
  const when: When = {
    date: a.patch('date', parseCivilDate),
    endDate: a.patch('end_date', parseCivilDate),
    time: a.patch('time', parseWallTime),
    endTime: a.patch('end_time', parseWallTime),
    dueTime: a.patch('due_time', parseWallTime),
  };
  const weekdays = a.optWeekdays('repeat_days');
  a.end();
  const { task } = await liveTask(api, id);
  const edit: TaskEdit = {
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
    ...(projectId === undefined ? {} : { projectId }),
    ...(milestoneId === undefined ? {} : { milestoneId }),
    ...(moves ? { schedule: patchSchedule(task.schedule, weekdays, when) } : {}),
  };
  if (Object.keys(edit).length === 0) throw invalid('give at least one field to change');
  return savedTask(api, unwrap(await api.updateTask(id, edit)));
}

async function setCompleted(api: AzuApi, a: Args, completed: boolean) {
  const id = a.id('task_id');
  const all = completed ? (a.optBool('include_subtasks') ?? false) : false;
  a.end();
  const task = unwrap(await api.setCompleted(id, completed, all));
  const stats = await bestEffort(api.stats());
  return {
    ...(await savedTask(api, task)),
    ...(stats ? { xp_today: stats.xpToday, total_xp: stats.totalXp, level: stats.level } : {}),
  };
}

type Tool = (api: AzuApi, a: Args) => Promise<Record<string, unknown>>;

/** Levels match `tools.json` (a test holds them together). */
export const AGENT_TOOLS: Readonly<Record<string, { level: AgentLevel; run: Tool }>> = {
  get_day: {
    level: 'read',
    async run(api, a) {
      const date = a.optDate('date');
      a.end();
      const [day, names] = await Promise.all([api.today(date), projectNames(api)]);
      const { overdue, timed, anytime, done } = day.view;
      const items = (list: typeof timed) =>
        list.slice(0, DAY_MAX).map((i) => ({
          ...taskOut(i.task, names),
          ...(i.occurrence ? { habit_day: i.occurrence.state } : {}),
        }));
      return {
        date: day.view.date,
        today: day.today,
        overdue: overdue.slice(0, DAY_MAX).map((t) => taskOut(t, names)),
        timed: items(timed),
        anytime: items(anytime),
        done: items(done),
        inbox_count: day.inboxCount,
        truncated: [overdue, timed, anytime, done].some((list) => list.length > DAY_MAX),
      };
    },
  },
  get_day_loads: {
    level: 'read',
    async run(api, a) {
      const from = a.optDate('from');
      const days = a.optInt('days', 1, 62) ?? 7;
      a.end();
      if (!from) throw invalid('from is required');
      return { days: await api.dayLoads(from, days) };
    },
  },
  list_inbox: {
    level: 'read',
    async run(api, a) {
      const limit = limitOf(a);
      a.end();
      const names = await projectNames(api);
      return listOut(
        'tasks',
        (await api.inbox()).map((t) => taskOut(t, names)),
        limit,
      );
    },
  },
  search_tasks: {
    level: 'read',
    async run(api, a) {
      const query = a.string('query');
      const limit = limitOf(a);
      a.end();
      const names = await projectNames(api);
      return listOut(
        'tasks',
        (await api.search(query)).map((t) => taskOut(t, names)),
        limit,
      );
    },
  },
  list_projects: {
    level: 'read',
    async run(api, a) {
      const limit = limitOf(a);
      a.end();
      const projects = (await api.projects()).map((p) =>
        compact({
          id: p.project.id,
          title: p.project.title,
          description: excerpt(p.project.description) || null,
          start_date: p.project.dates.start,
          end_date: p.project.dates.end,
          status: p.project.status,
          open_tasks: p.openTasks,
          done_tasks: p.doneTasks,
          progress_percent: Math.round(p.progress * 100),
        }),
      );
      return listOut('projects', projects, limit);
    },
  },
  list_project_tasks: {
    level: 'read',
    async run(api, a) {
      const id = a.id('project_id');
      const limit = limitOf(a);
      a.end();
      await liveProject(api, id);
      const names = await projectNames(api);
      return listOut(
        'tasks',
        (await api.projectTasks(id)).map((t) => taskOut(t, names)),
        limit,
      );
    },
  },
  list_milestones: {
    level: 'read',
    async run(api, a) {
      const id = a.id('project_id');
      const limit = limitOf(a);
      a.end();
      await liveProject(api, id);
      const milestones = (await api.milestones(id)).map((m) =>
        compact({
          id: m.id,
          short_name: m.shortName,
          title: m.title || null,
          start_date: m.start,
          end_date: m.end,
        }),
      );
      return listOut('milestones', milestones, limit);
    },
  },
  get_project: {
    level: 'read',
    async run(api, a) {
      const id = a.id('project_id');
      a.end();
      const page = await api.projectPage(id);
      if (!page) throw new Refused('not_found', `There is no project with id ${id}.`);
      const { project, milestones, openTasks, doneTasks, progress, next } = page.view;
      return {
        project: compact({
          id,
          title: project.title,
          description: project.description || null,
          start_date: project.dates.start,
          end_date: project.dates.end,
          open_tasks: openTasks,
          done_tasks: doneTasks,
          progress_percent: Math.round(progress * 100),
          next_task: next,
        }),
        milestones: milestones.map((m) => ({
          id: m.milestone.id,
          short_name: m.milestone.shortName,
          title: m.milestone.title,
          start_date: m.milestone.start,
          end_date: m.milestone.end,
          open_tasks: m.openTasks,
          done_tasks: m.doneTasks,
          done: m.done,
        })),
        logs: page.logs.map((l) => ({ id: l.note.id, kind: l.note.kind, title: l.note.title })),
        files: page.files.map((f) => ({ id: f.id, name: f.name, type: f.mime, bytes: f.size })),
        links: page.links.map((l) => ({ id: l.id, title: l.title, url: l.url })),
      };
    },
  },
  get_task: {
    level: 'read',
    async run(api, a) {
      const id = a.id('task_id');
      a.end();
      const { task, subtasks, reminders, todayState } = await liveTask(api, id);
      return {
        task: { ...taskOut(task, await projectNames(api)), notes: task.description },
        ...(task.schedule.kind === 'recurring' ? { today_state: todayState } : {}),
        subtasks: subtasks.map((s) => ({ id: s.id, text: s.text, done: s.isDone })),
        reminders: reminders.map((r) => ({
          id: r.id,
          delivery: r.delivery,
          trigger: r.trigger,
          snooze_minutes: r.snoozeMinutes,
        })),
      };
    },
  },
  list_habits: {
    level: 'read',
    async run(api, a) {
      a.end();
      const names = await projectNames(api);
      const habits = (await api.habits()).map((h) => ({
        ...taskOut(h.task, names),
        strength: Math.round(h.strength),
        last_7_days: h.week,
      }));
      return listOut('habits', habits, 200);
    },
  },
  list_notes: {
    level: 'read',
    async run(api, a) {
      const query = a.optString('query')?.toLowerCase();
      const projectId = a.optId('project_id');
      const diaryId = a.optId('diary_id');
      const limit = limitOf(a);
      a.end();
      const notes = (diaryId === undefined ? await api.notes() : await api.pages(diaryId))
        // Pages are listed by their diary, or when a search finds them.
        .filter((n) => n.kind !== 'page' || diaryId !== undefined || Boolean(query))
        .filter((n) => projectId === undefined || n.projectId === projectId)
        .filter((n) => !query || `${n.title}\n${n.body}`.toLowerCase().includes(query))
        .map((n) => noteOut(n, excerpt(n.body)));
      return listOut('notes', notes, limit);
    },
  },
  get_note: {
    level: 'read',
    async run(api, a) {
      const id = a.id('note_id');
      a.end();
      const note = await liveNote(api, id);
      return { note: noteOut(note, note.body) };
    },
  },
  list_trash: {
    level: 'read',
    async run(api, a) {
      const limit = limitOf(a);
      a.end();
      return listOut('items', (await api.trash()).map(trashOut), limit);
    },
  },
  get_stats: {
    level: 'read',
    async run(api, a) {
      const days = a.optInt('history_days', 1, 84) ?? 14;
      a.end();
      const [s, history] = await Promise.all([api.stats(), api.xpHistory()]);
      return {
        level: s.level,
        total_xp: s.totalXp,
        xp_today: s.xpToday,
        xp_into_level: s.xpIntoLevel,
        xp_for_next_level: s.xpForNextLevel,
        xp_by_day: history.slice(-days),
      };
    },
  },

  create_task: { level: 'edit', run: createTask },
  update_task: { level: 'edit', run: updateTask },
  complete_task: { level: 'edit', run: (api, a) => setCompleted(api, a, true) },
  reopen_task: { level: 'edit', run: (api, a) => setCompleted(api, a, false) },
  set_habit_day: {
    level: 'edit',
    async run(api, a) {
      const id = a.id('task_id');
      const given = a.optDate('date');
      const state = a.string('state');
      a.end();
      if (state !== 'done' && state !== 'skipped' && state !== 'clear')
        throw invalid('state is done, skipped or clear');
      const date = given ?? api.quickAddContext().today;
      const { task } = await liveTask(api, id);
      // The screens offer only the days a habit is due.
      if (state !== 'clear' && task.schedule.kind === 'recurring' && !isRecurringDueOn(task, date))
        throw invalid(`date: this habit is not due on ${date}`);
      unwrap(await api.setOccurrence(id, date, state === 'clear' ? null : state));
      return { task_id: id, date, state };
    },
  },
  add_subtask: {
    level: 'edit',
    async run(api, a) {
      const id = a.id('task_id');
      const text = a.string('text');
      a.optString('request_id');
      a.end();
      const { task } = await liveTask(api, id);
      if (task.schedule.kind === 'recurring') throw invalid('habits do not have subtasks');
      const s = unwrap(await api.addSubtask(id, text));
      return { task_id: id, subtask: { id: s.id, text: s.text, done: s.isDone } };
    },
  },
  set_subtask_done: {
    level: 'edit',
    async run(api, a) {
      const id = a.id('task_id');
      const subtaskId = a.id('subtask_id');
      const done = a.optBool('done');
      a.end();
      if (done === undefined) throw invalid('done is required');
      await liveTask(api, id);
      unwrap(await api.setSubtaskDone(id, subtaskId, done));
      return { task_id: id, subtask_id: subtaskId, done };
    },
  },
  rename_subtask: {
    level: 'edit',
    async run(api, a) {
      const id = a.id('task_id');
      const subtaskId = a.id('subtask_id');
      const text = a.string('text');
      a.end();
      await liveTask(api, id);
      unwrap(await api.renameSubtask(id, subtaskId, text));
      return { task_id: id, subtask_id: subtaskId, text: text.trim() };
    },
  },
  set_task_stage: {
    level: 'edit',
    async run(api, a) {
      const id = a.id('task_id');
      const stage = a.string('stage');
      a.end();
      if (stage !== 'todo' && stage !== 'doing') throw invalid('stage is todo or doing');
      const task = unwrap(await api.setStage(id, stage === 'doing' ? 'in_progress' : 'pending'));
      return savedTask(api, task);
    },
  },
  add_reminder: {
    level: 'edit',
    async run(api, a) {
      const id = a.id('task_id');
      a.optString('request_id');
      const reminder = reminderFrom(a);
      a.end();
      const saved = unwrap(await api.addReminder(id, reminder));
      return { task_id: id, reminder_id: saved.id };
    },
  },
  create_project: {
    level: 'edit',
    async run(api, a) {
      const title = a.string('title');
      const description = a.optString('description');
      const start = a.optDate('start_date') ?? api.quickAddContext().today;
      const end = a.optDate('end_date') ?? null;
      a.optString('request_id');
      a.end();
      const p = unwrap(
        await api.createProject({
          title,
          dates: { start, end },
          ...(description === undefined ? {} : { description }),
        }),
      );
      return {
        project: compact({
          id: p.id,
          title: p.title,
          start_date: p.dates.start,
          end_date: p.dates.end,
        }),
      };
    },
  },
  update_project: {
    level: 'edit',
    async run(api, a) {
      const id = a.id('project_id');
      const title = a.optString('title');
      const description = a.optString('description');
      const start = a.optDate('start_date');
      const end = a.patch('end_date', parseCivilDate);
      a.end();
      const { dates } = await liveProject(api, id);
      const moves = start !== undefined || end !== undefined;
      if (title === undefined && description === undefined && !moves)
        throw invalid('give at least one field to change');
      const p = unwrap(
        await api.updateProject(id, {
          ...(title === undefined ? {} : { title }),
          ...(description === undefined ? {} : { description }),
          ...(moves ? { dates: { start: start ?? dates.start, end: merged(end, dates.end) } } : {}),
        }),
      );
      return {
        project: compact({
          id,
          title: p.title,
          start_date: p.dates.start,
          end_date: p.dates.end,
        }),
      };
    },
  },
  add_link: {
    level: 'edit',
    async run(api, a) {
      const projectId = a.id('project_id');
      const url = a.string('url');
      const title = a.optString('title');
      a.optString('request_id');
      a.end();
      const l = unwrap(
        await api.saveLink(projectId, { url, ...(title === undefined ? {} : { title }) }),
      );
      return { link: { id: l.id, title: l.title, url: l.url, project_id: projectId } };
    },
  },
  set_milestone_done: {
    level: 'edit',
    async run(api, a) {
      const id = a.id('milestone_id');
      const done = a.optBool('done');
      a.end();
      if (done === undefined) throw invalid('done is required');
      unwrap(await api.setMilestoneDone(id, done));
      return { milestone_id: id, done };
    },
  },
  create_milestone: {
    level: 'edit',
    async run(api, a) {
      const projectId = a.id('project_id');
      const shortName = a.string('short_name');
      const title = a.optString('title');
      const start = a.optDate('start_date');
      const end = a.optDate('end_date');
      a.optString('request_id');
      a.end();
      if (!start || !end) throw invalid('start_date and end_date are required');
      const m = unwrap(
        await api.createMilestone(projectId, {
          shortName,
          start,
          end,
          ...(title === undefined ? {} : { title }),
        }),
      );
      return { milestone: { id: m.id, short_name: m.shortName, project_id: projectId } };
    },
  },
  create_note: {
    level: 'edit',
    async run(api, a) {
      const title = a.string('title');
      const subtitle = a.optString('subtitle') ?? '';
      const body = a.optString('body') ?? '';
      const pinned = a.optBool('pinned') ?? false;
      const kind = a.optString('kind') ?? 'note';
      const projectId = a.optId('project_id') ?? null;
      a.optString('request_id');
      a.end();
      if (kind !== 'note' && kind !== 'diary') throw invalid('kind is note or diary');
      return savedNote(
        unwrap(
          await api.saveNote({
            kind,
            title,
            subtitle,
            body,
            format: 'markdown',
            pinned,
            projectId,
          }),
        ),
      );
    },
  },
  add_diary_page: {
    level: 'edit',
    async run(api, a) {
      const bookId = a.id('diary_id');
      const pageDate = a.optDate('date') ?? api.quickAddContext().today;
      const title = a.optString('title') ?? '';
      const body = a.optString('body') ?? '';
      a.optString('request_id');
      a.end();
      return savedNote(
        unwrap(
          await api.saveNote({ kind: 'page', bookId, pageDate, title, body, format: 'markdown' }),
        ),
      );
    },
  },
  update_note: {
    level: 'edit',
    async run(api, a) {
      const id = a.id('note_id');
      const title = a.optString('title');
      const subtitle = a.optString('subtitle');
      const body = a.optString('body');
      const pinned = a.optBool('pinned');
      a.end();
      if ([title, subtitle, body, pinned].every((v) => v === undefined))
        throw invalid('give at least one field to change');
      const old = await liveNote(api, id);
      return savedNote(
        unwrap(
          await api.saveNote(
            {
              title: title ?? old.title,
              ...(subtitle === undefined ? {} : { subtitle }),
              ...(body === undefined ? {} : { body }),
              ...(pinned === undefined ? {} : { pinned }),
            },
            id,
          ),
        ),
      );
    },
  },
  restore_task: {
    level: 'edit',
    async run(api, a) {
      const id = a.id('task_id');
      a.end();
      const live = await api.task(id);
      if (live) return savedTask(api, live.task);
      unwrap(await api.restore({ type: 'task', id }));
      const back = await bestEffort(api.task(id));
      return back ? savedTask(api, back.task) : { task_id: id, restored: true };
    },
  },
  restore_note: {
    level: 'edit',
    async run(api, a) {
      const id = a.id('note_id');
      a.end();
      let note = await api.note(id);
      if (!note) {
        unwrap(await api.restore({ type: 'note', id }));
        note = await bestEffort(api.note(id));
      }
      return note ? savedNote(note) : { note_id: id, restored: true };
    },
  },
  restore_item: {
    level: 'edit',
    async run(api, a) {
      const root = rootOf(a);
      a.end();
      unwrap(await api.restore(root));
      return { id: root.id, restored: true };
    },
  },

  trash_task: {
    level: 'full',
    async run(api, a) {
      const id = a.id('task_id');
      a.end();
      const { task } = await liveTask(api, id);
      unwrap(await api.deleteTask(id));
      return { task_id: id, title: task.title, moved_to_trash: true };
    },
  },
  trash_note: {
    level: 'full',
    async run(api, a) {
      const id = a.id('note_id');
      a.end();
      const note = await liveNote(api, id);
      unwrap(await api.remove({ type: 'note', id }));
      return { note_id: id, title: note.title, moved_to_trash: true };
    },
  },
  trash_item: {
    level: 'full',
    async run(api, a) {
      const root = rootOf(a);
      a.end();
      unwrap(await api.remove(root));
      return { id: root.id, moved_to_trash: true };
    },
  },
  remove_subtask: {
    level: 'full',
    async run(api, a) {
      const id = a.id('task_id');
      const subtaskId = a.id('subtask_id');
      a.end();
      await liveTask(api, id);
      unwrap(await api.deleteSubtask(id, subtaskId));
      return { task_id: id, subtask_id: subtaskId, removed: true };
    },
  },
  remove_reminder: {
    level: 'full',
    async run(api, a) {
      const id = a.id('task_id');
      const reminderId = a.id('reminder_id');
      a.end();
      await liveTask(api, id);
      unwrap(await api.deleteReminder(id, reminderId));
      return { task_id: id, reminder_id: reminderId, removed: true };
    },
  },
};

const RANK: Readonly<Record<AgentLevel, number>> = { read: 0, edit: 1, full: 2 };

export async function runAgentTool(
  api: AzuApi,
  tool: string,
  args: unknown,
  level: AgentLevel,
): Promise<AgentOutcome> {
  const found = Object.hasOwn(AGENT_TOOLS, tool) ? AGENT_TOOLS[tool] : undefined;
  try {
    if (!found) return { ok: false, code: 'unknown_tool', message: 'There is no such tool.' };
    // An unknown level ranks below everything: fail closed.
    const rank = Object.hasOwn(RANK, level) ? RANK[level] : -1;
    if (rank < RANK[found.level])
      return { ok: false, code: 'forbidden', message: 'This connection may not do that.' };
    return { ok: true, data: await found.run(api, new Args(args)) };
  } catch (e) {
    if (e instanceof Refused) return { ok: false, code: e.code, message: e.message };
    console.error('assistant tool failed', tool, e);
    if (found?.level === 'read')
      return { ok: false, code: 'internal', message: 'Questline hit an error while doing this.' };
    return {
      ok: false,
      code: 'maybe_applied',
      message:
        'Questline hit an error while doing this. The change may have been applied: list the items before trying again.',
    };
  }
}

/** For callers that need to know whether a tool call can have changed anything. */
export const changesData = (tool: string): boolean => AGENT_TOOLS[tool]?.level !== 'read';

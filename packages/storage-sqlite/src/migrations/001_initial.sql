-- Azu Manager schema, Phase 1 (DESIGN.md §5 v1.5.1). Shipped as 001 because nothing is released yet.
-- Phase 1 tables carry the full sync columns so Phase 7 sync needs no data migration (§11.1).
-- Run by Rust at start-up on Android/Windows and by the TypeScript runner in Node tests; the
-- runner wraps this file in one transaction and records it in schema_migrations.
-- Deviation from §5: time columns use a stricter pattern than GLOB '[0-2][0-9]:[0-5][0-9]',
-- which accepted '25:00'.

CREATE TABLE IF NOT EXISTS device_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  device_id TEXT NOT NULL,
  last_hlc TEXT NOT NULL,
  first_day_of_week INTEGER NOT NULL DEFAULT 1 CHECK (first_day_of_week BETWEEN 0 AND 6)
);

-- Phase 1 addition (not in §5): user preferences such as dayStartsAt. Synced like other rows.
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY CHECK (length(key) BETWEEN 1 AND 64),
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  updated_at_utc INTEGER NOT NULL,
  hlc TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_stats (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  total_xp INTEGER NOT NULL DEFAULT 0,
  current_streak INTEGER NOT NULL DEFAULT 0,
  best_streak INTEGER NOT NULL DEFAULT 0,
  streak_freezes_available INTEGER NOT NULL DEFAULT 0,
  updated_at_utc INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 20000),
  start_date TEXT NOT NULL CHECK (start_date IS date(start_date)),
  end_date TEXT CHECK (end_date IS NULL OR (end_date IS date(end_date) AND start_date <= end_date)),
  status TEXT NOT NULL CHECK (status IN ('active', 'completed', 'archived')),
  color_token TEXT NOT NULL DEFAULT 'indigo',
  icon_token TEXT NOT NULL DEFAULT 'folder',
  custom_field_schema_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(custom_field_schema_json)),
  created_at_utc INTEGER NOT NULL,
  updated_at_utc INTEGER NOT NULL,
  deleted_at_utc INTEGER,
  deleted_by_cascade_of TEXT,
  hlc TEXT NOT NULL
);

-- Milestones are built in Phase 3; the table exists now as the target of the tasks composite FK.
CREATE TABLE IF NOT EXISTS milestones (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  short_name TEXT NOT NULL CHECK (length(trim(short_name)) BETWEEN 1 AND 32),
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  start_date TEXT NOT NULL CHECK (start_date IS date(start_date)),
  end_date TEXT NOT NULL CHECK (end_date IS date(end_date) AND start_date <= end_date),
  sort_key TEXT NOT NULL,
  created_at_utc INTEGER NOT NULL,
  updated_at_utc INTEGER NOT NULL,
  deleted_at_utc INTEGER,
  deleted_by_cascade_of TEXT,
  hlc TEXT NOT NULL,
  UNIQUE (id, project_id)
);
CREATE INDEX IF NOT EXISTS idx_milestones_project ON milestones(project_id, sort_key) WHERE deleted_at_utc IS NULL;

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 300),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 50000),
  kind TEXT NOT NULL CHECK (kind IN ('recurring', 'once')),
  horizon TEXT NOT NULL CHECK (horizon IN ('intraday', 'dated', 'long_term', 'flexible', 'unscheduled')),
  project_id TEXT REFERENCES projects(id) ON DELETE RESTRICT,
  milestone_id TEXT,
  weekday_mask INTEGER CHECK (weekday_mask IS NULL OR weekday_mask BETWEEN 1 AND 127),
  start_date TEXT CHECK (start_date IS NULL OR start_date IS date(start_date)),
  end_date TEXT CHECK (end_date IS NULL OR end_date IS date(end_date)),
  start_time TEXT CHECK (start_time IS NULL OR (start_time GLOB '[01][0-9]:[0-5][0-9]' OR start_time GLOB '2[0-3]:[0-5][0-9]')),
  end_time TEXT CHECK (end_time IS NULL OR (end_time GLOB '[01][0-9]:[0-5][0-9]' OR end_time GLOB '2[0-3]:[0-5][0-9]')),
  due_time TEXT CHECK (due_time IS NULL OR ((due_time GLOB '[01][0-9]:[0-5][0-9]' OR due_time GLOB '2[0-3]:[0-5][0-9]') AND horizon = 'long_term')),
  pinned_timezone TEXT,
  status TEXT NOT NULL,
  completed_at_utc INTEGER,
  effort INTEGER CHECK (effort IS NULL OR effort IN (1, 2, 3, 5, 8)),
  custom_values_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(custom_values_json)),
  sort_key TEXT NOT NULL DEFAULT '',
  created_at_utc INTEGER NOT NULL,
  updated_at_utc INTEGER NOT NULL,
  deleted_at_utc INTEGER,
  deleted_by_cascade_of TEXT,
  hlc TEXT NOT NULL,
  FOREIGN KEY (milestone_id, project_id) REFERENCES milestones(id, project_id) ON DELETE RESTRICT,
  CHECK (milestone_id IS NULL OR project_id IS NOT NULL),
  CHECK (start_date IS NULL OR end_date IS NULL OR start_date <= end_date),
  CHECK (start_time IS NULL OR end_time IS NULL OR start_time < end_time),
  CHECK (
    (kind = 'recurring' AND horizon = 'intraday'    AND weekday_mask IS NOT NULL AND start_time IS NOT NULL AND status IN ('active','paused','ended')) OR
    (kind = 'recurring' AND horizon = 'flexible'    AND weekday_mask IS NOT NULL AND start_time IS NULL AND status IN ('active','paused','ended')) OR
    (kind = 'once'      AND horizon = 'dated'       AND weekday_mask IS NULL AND start_date IS NOT NULL AND start_date = end_date AND (end_time IS NULL OR start_time IS NOT NULL) AND status IN ('pending','in_progress','completed','cancelled')) OR
    (kind = 'once'      AND horizon = 'long_term'   AND weekday_mask IS NULL AND start_date IS NOT NULL AND end_date IS NOT NULL AND status IN ('pending','in_progress','completed','cancelled')) OR
    (kind = 'once'      AND horizon = 'unscheduled' AND weekday_mask IS NULL AND start_date IS NULL AND end_date IS NULL AND status IN ('pending','in_progress','completed','cancelled'))
  ),
  CHECK ((status = 'completed') = (completed_at_utc IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_tasks_project_milestone ON tasks(project_id, milestone_id) WHERE deleted_at_utc IS NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_once_dates ON tasks(start_date, end_date) WHERE kind = 'once' AND deleted_at_utc IS NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_recurring ON tasks(weekday_mask) WHERE kind = 'recurring' AND deleted_at_utc IS NULL;

CREATE TABLE IF NOT EXISTS subtasks (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  text TEXT NOT NULL CHECK (length(trim(text)) BETWEEN 1 AND 500),
  is_done INTEGER NOT NULL DEFAULT 0 CHECK (is_done IN (0, 1)),
  sort_key TEXT NOT NULL,
  created_at_utc INTEGER NOT NULL,
  updated_at_utc INTEGER NOT NULL,
  deleted_at_utc INTEGER,
  deleted_by_cascade_of TEXT,
  hlc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subtasks_task ON subtasks(task_id, sort_key) WHERE deleted_at_utc IS NULL;

CREATE TABLE IF NOT EXISTS task_occurrences (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  occurrence_date TEXT NOT NULL CHECK (occurrence_date IS date(occurrence_date)),
  state TEXT NOT NULL CHECK (state IN ('done', 'skipped')),
  completed_at_utc INTEGER NOT NULL,
  created_at_utc INTEGER NOT NULL,
  updated_at_utc INTEGER NOT NULL,
  deleted_at_utc INTEGER,
  deleted_by_cascade_of TEXT,
  hlc TEXT NOT NULL,
  UNIQUE (task_id, occurrence_date)
);
CREATE INDEX IF NOT EXISTS idx_occurrences_date ON task_occurrences(occurrence_date) WHERE deleted_at_utc IS NULL;

CREATE TABLE IF NOT EXISTS xp_awards (
  source_key TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  award_date TEXT NOT NULL CHECK (award_date IS date(award_date)),
  xp INTEGER NOT NULL CHECK (xp >= 0),
  awarded_at_utc INTEGER NOT NULL,
  revoked BOOLEAN NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)),
  hlc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_xp_awards_date ON xp_awards(award_date) WHERE revoked = 0;

CREATE TABLE IF NOT EXISTS sync_changelog (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('upsert', 'delete')),
  changed_fields_json TEXT NOT NULL CHECK (json_valid(changed_fields_json)),
  hlc TEXT NOT NULL,
  origin_device_id TEXT NOT NULL,
  changed_at_utc INTEGER NOT NULL,
  synced_at_utc INTEGER
);
CREATE INDEX IF NOT EXISTS idx_changelog_unsynced ON sync_changelog(seq) WHERE synced_at_utc IS NULL;

CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK (target_type IN ('task', 'milestone', 'project')),
  target_id TEXT NOT NULL,
  delivery TEXT NOT NULL CHECK (delivery IN ('notification', 'alarm')),
  trigger_mode TEXT NOT NULL CHECK (trigger_mode IN ('at_start', 'minutes_before', 'at_due', 'custom_time')),
  offset_minutes INTEGER CHECK (offset_minutes IS NULL OR offset_minutes BETWEEN 0 AND 10080),
  custom_date TEXT CHECK (custom_date IS NULL OR custom_date IS date(custom_date)),
  custom_time TEXT CHECK (custom_time IS NULL OR (custom_time GLOB '[01][0-9]:[0-5][0-9]' OR custom_time GLOB '2[0-3]:[0-5][0-9]')),
  snooze_minutes INTEGER NOT NULL DEFAULT 10 CHECK (snooze_minutes BETWEEN 1 AND 1440),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at_utc INTEGER NOT NULL,
  updated_at_utc INTEGER NOT NULL,
  deleted_at_utc INTEGER,
  deleted_by_cascade_of TEXT,
  hlc TEXT NOT NULL,
  CHECK ((trigger_mode = 'minutes_before') = (offset_minutes IS NOT NULL)),
  CHECK ((trigger_mode = 'custom_time') = (custom_time IS NOT NULL)),
  CHECK (custom_date IS NULL OR trigger_mode = 'custom_time')
);
CREATE INDEX IF NOT EXISTS idx_reminders_target ON reminders(target_type, target_id) WHERE deleted_at_utc IS NULL;

-- Device-local, never synced or exported: each device decides whether it has shown a firing.
CREATE TABLE IF NOT EXISTS reminder_firings (
  reminder_id TEXT NOT NULL,
  occurrence_key TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('scheduled', 'fired', 'snoozed', 'dismissed', 'missed')),
  fire_at_utc INTEGER NOT NULL,
  delivered_at_utc INTEGER,
  updated_at_utc INTEGER NOT NULL,
  PRIMARY KEY (reminder_id, occurrence_key)
);
CREATE INDEX IF NOT EXISTS idx_firings_due ON reminder_firings(fire_at_utc) WHERE state IN ('scheduled', 'snoozed');

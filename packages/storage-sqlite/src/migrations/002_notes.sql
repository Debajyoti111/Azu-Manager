-- Notes (DESIGN.md §11 Phase 3): free text, optionally filed under a project.
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  body TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 100000),
  pinned BOOLEAN NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  created_at_utc INTEGER NOT NULL,
  updated_at_utc INTEGER NOT NULL,
  deleted_at_utc INTEGER,
  deleted_by_cascade_of TEXT,
  hlc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notes_live ON notes(pinned DESC, updated_at_utc DESC) WHERE deleted_at_utc IS NULL;

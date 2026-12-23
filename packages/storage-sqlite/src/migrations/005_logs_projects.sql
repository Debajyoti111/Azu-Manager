-- Logs (notes and diaries), project files, links and settings (DESIGN.md §11 Phase 3).
-- Only new columns with defaults and new tables: existing notes stay plain text, so a "*" or
-- "#" typed before this version still shows as typed.
ALTER TABLE notes ADD COLUMN subtitle TEXT NOT NULL DEFAULT '' CHECK (length(subtitle) <= 200);
ALTER TABLE notes ADD COLUMN format TEXT NOT NULL DEFAULT 'plain' CHECK (format IN ('plain', 'markdown'));
-- 'diary' is a book; its pages are rows of their own ('page' with book_id), so two devices that
-- write different pages never overwrite each other.
ALTER TABLE notes ADD COLUMN kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note', 'diary', 'page'));
ALTER TABLE notes ADD COLUMN book_id TEXT REFERENCES notes(id) CHECK ((kind = 'page') = (book_id IS NOT NULL));
ALTER TABLE notes ADD COLUMN page_date TEXT CHECK (page_date IS NULL OR page_date IS date(page_date));
CREATE INDEX IF NOT EXISTS idx_notes_book ON notes(book_id, page_date) WHERE book_id IS NOT NULL;

-- No foreign key: the picture may arrive from another device after the project.
ALTER TABLE projects ADD COLUMN cover_id TEXT;
ALTER TABLE projects ADD COLUMN attachments_on INTEGER NOT NULL DEFAULT 1 CHECK (attachments_on IN (0, 1));
ALTER TABLE projects ADD COLUMN diaries_on INTEGER NOT NULL DEFAULT 1 CHECK (diaries_on IN (0, 1));

ALTER TABLE milestones ADD COLUMN done_at_utc INTEGER;

-- What a file is; its bytes are in attachment_chunks. It belongs to a project or to a note.
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE RESTRICT,
  note_id TEXT REFERENCES notes(id) ON DELETE RESTRICT,
  role TEXT NOT NULL CHECK (role IN ('file', 'inline', 'cover')),
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  mime TEXT NOT NULL CHECK (length(mime) BETWEEN 1 AND 100),
  size INTEGER NOT NULL CHECK (size BETWEEN 1 AND 10485760),
  width INTEGER,
  height INTEGER,
  -- A small preview as a data: URL, so lists never load the full picture.
  thumb TEXT NOT NULL DEFAULT '' CHECK (length(thumb) <= 65536),
  chunk_count INTEGER NOT NULL CHECK (chunk_count BETWEEN 1 AND 64),
  created_at_utc INTEGER NOT NULL,
  updated_at_utc INTEGER NOT NULL,
  deleted_at_utc INTEGER,
  deleted_by_cascade_of TEXT,
  hlc TEXT NOT NULL,
  CHECK ((project_id IS NULL) <> (note_id IS NULL)),
  CHECK ((role = 'inline') = (note_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_attachments_project ON attachments(project_id) WHERE project_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_attachments_note ON attachments(note_id) WHERE note_id IS NOT NULL;

-- Written once and never changed. No foreign key: a part may arrive before its attachment.
CREATE TABLE IF NOT EXISTS attachment_chunks (
  id TEXT PRIMARY KEY,
  attachment_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq BETWEEN 0 AND 63),
  data TEXT NOT NULL CHECK (length(data) BETWEEN 1 AND 262144),
  hlc TEXT NOT NULL,
  UNIQUE (attachment_id, seq)
);

CREATE TABLE IF NOT EXISTS project_links (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  url TEXT NOT NULL CHECK (length(url) <= 2000 AND (url LIKE 'https://%' OR url LIKE 'http://%')),
  sort_key TEXT NOT NULL DEFAULT '',
  created_at_utc INTEGER NOT NULL,
  updated_at_utc INTEGER NOT NULL,
  deleted_at_utc INTEGER,
  deleted_by_cascade_of TEXT,
  hlc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_links_project ON project_links(project_id, sort_key) WHERE deleted_at_utc IS NULL;

-- A log is saved while it is typed; the older outbox entries of the same row are looked up here.
CREATE INDEX IF NOT EXISTS idx_changelog_entity ON sync_changelog(entity_type, entity_id);

-- Device-local state for cloud sync (DESIGN.md §9.3). Not in backups: a restored profile
-- starts with these tables empty and goes through "Connecting sync" again.

-- Present once this device has finished connecting. device_id is this device's id in the
-- cloud store (minted in Rust on every connect), next_seq the next batch number it may use.
CREATE TABLE IF NOT EXISTS cloud_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  device_id TEXT NOT NULL,
  next_seq INTEGER NOT NULL CHECK (next_seq >= 1),
  -- 1: the next upload sends every row, e.g. after a Wi-Fi merge brought rows that were
  -- never in this device's outbox.
  full_upload INTEGER NOT NULL CHECK (full_upload IN (0, 1))
);

-- Batches with their number already assigned, waiting for the store to confirm them.
CREATE TABLE IF NOT EXISTS cloud_outbox (
  seq INTEGER PRIMARY KEY CHECK (seq >= 1),
  payload TEXT NOT NULL
);

-- The last batch of each other device that has been applied here.
CREATE TABLE IF NOT EXISTS cloud_cursors (
  device_id TEXT PRIMARY KEY,
  last_seq INTEGER NOT NULL CHECK (last_seq >= 1)
) WITHOUT ROWID;

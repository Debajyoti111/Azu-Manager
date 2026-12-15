-- Per-field clocks for Wi-Fi Merge (DESIGN.md §9.3.1): the HLC of the last local or merged
-- write that changed each column. A missing entry means "as old as the row's hlc", so rows
-- written before this migration need no backfill.
CREATE TABLE IF NOT EXISTS field_clocks (
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  field TEXT NOT NULL,
  hlc TEXT NOT NULL,
  PRIMARY KEY (entity_type, entity_id, field)
) WITHOUT ROWID;

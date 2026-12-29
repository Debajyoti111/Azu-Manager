-- "After start" reminders: at_start plus this many minutes. Only a new, empty column, so every
-- reminder that is already there keeps working as it is.
ALTER TABLE reminders ADD COLUMN after_minutes INTEGER
  CHECK (after_minutes IS NULL OR (after_minutes BETWEEN 1 AND 1440 AND trigger_mode = 'at_start'));

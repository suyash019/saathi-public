-- Resolve the ordering of an event and a count recorded in the same millisecond.
ALTER TABLE medication_inventory_counts ADD COLUMN last_event_rowid INTEGER;

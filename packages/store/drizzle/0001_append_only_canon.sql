-- Canon is append-only in Postgres too: only the next sequence per game, never an update, delete or truncate.
CREATE FUNCTION astarion_canon_only_next() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.seq <> (SELECT COALESCE(MAX(seq), 0) + 1 FROM canon_events WHERE game_id = NEW.game_id) THEN
    RAISE EXCEPTION 'Canon only appends the next sequence';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE FUNCTION astarion_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;
--> statement-breakpoint
CREATE TRIGGER canon_only_next BEFORE INSERT ON canon_events FOR EACH ROW EXECUTE FUNCTION astarion_canon_only_next();
--> statement-breakpoint
CREATE TRIGGER canon_no_change BEFORE UPDATE OR DELETE ON canon_events FOR EACH ROW EXECUTE FUNCTION astarion_append_only();
--> statement-breakpoint
CREATE TRIGGER canon_no_truncate BEFORE TRUNCATE ON canon_events FOR EACH STATEMENT EXECUTE FUNCTION astarion_append_only();
--> statement-breakpoint
CREATE TRIGGER command_receipts_no_change BEFORE UPDATE OR DELETE ON command_receipts FOR EACH ROW EXECUTE FUNCTION astarion_append_only();
--> statement-breakpoint
CREATE TRIGGER command_receipts_no_truncate BEFORE TRUNCATE ON command_receipts FOR EACH STATEMENT EXECUTE FUNCTION astarion_append_only();

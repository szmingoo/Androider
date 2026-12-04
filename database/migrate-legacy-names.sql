-- One-time namespace upgrade. Renaming tables preserves rows, attachments and FKs.
BEGIN;
SELECT pg_advisory_xact_lock(76123581);
DO $$
DECLARE schema_name text := current_schema(); suffix text; old_name text; new_name text; item record;
BEGIN
  FOREACH suffix IN ARRAY ARRAY['workspace','test_cases','runs','results','latest_case','latest_batch'] LOOP
    old_name := 'appauto_' || suffix;
    new_name := 'androider_' || suffix;
    IF to_regclass(format('%I.%I', schema_name, old_name)) IS NOT NULL THEN
      IF to_regclass(format('%I.%I', schema_name, new_name)) IS NOT NULL THEN
        RAISE EXCEPTION 'Both legacy and new tables exist: %, %. Resolve the duplicate schema before connecting.', old_name, new_name;
      END IF;
      EXECUTE format('ALTER TABLE %I.%I RENAME TO %I', schema_name, old_name, new_name);
    END IF;
  END LOOP;
  FOR item IN SELECT c.relname AS table_name, p.conname FROM pg_constraint p JOIN pg_class c ON c.oid = p.conrelid
    WHERE c.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = schema_name) AND p.conname LIKE 'appauto\_%'
      AND c.relname LIKE 'androider\_%' LOOP
    EXECUTE format('ALTER TABLE %I.%I RENAME CONSTRAINT %I TO %I', schema_name, item.table_name, item.conname, replace(item.conname, 'appauto_', 'androider_'));
  END LOOP;
  IF to_regclass(format('%I.appauto_results_case_idx', schema_name)) IS NOT NULL THEN
    EXECUTE format('ALTER INDEX %I.appauto_results_case_idx RENAME TO androider_results_case_idx', schema_name);
  END IF;
END $$;
COMMIT;

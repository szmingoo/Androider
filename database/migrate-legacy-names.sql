-- One-time namespace upgrade. Renaming tables preserves rows, attachments and FKs.
BEGIN;
SELECT pg_advisory_xact_lock(76123581);
DO $$
DECLARE suffix text; old_name text; new_name text; item record;
BEGIN
  FOREACH suffix IN ARRAY ARRAY['workspace','test_cases','runs','results','latest_case','latest_batch'] LOOP
    old_name := 'appauto_' || suffix;
    new_name := 'androider_' || suffix;
    IF to_regclass('public.' || old_name) IS NOT NULL THEN
      IF to_regclass('public.' || new_name) IS NOT NULL THEN
        RAISE EXCEPTION 'Both legacy and new tables exist: %, %. Resolve the duplicate schema before connecting.', old_name, new_name;
      END IF;
      EXECUTE format('ALTER TABLE public.%I RENAME TO %I', old_name, new_name);
    END IF;
  END LOOP;
  FOR item IN SELECT conrelid::regclass AS table_name, conname FROM pg_constraint
    WHERE connamespace = 'public'::regnamespace AND conname LIKE 'appauto\_%'
      AND (SELECT relname FROM pg_class WHERE oid=conrelid) LIKE 'androider\_%' LOOP
    EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT %I TO %I', item.table_name, item.conname, replace(item.conname, 'appauto_', 'androider_'));
  END LOOP;
  IF to_regclass('public.appauto_results_case_idx') IS NOT NULL THEN
    ALTER INDEX public.appauto_results_case_idx RENAME TO androider_results_case_idx;
  END IF;
END $$;
COMMIT;

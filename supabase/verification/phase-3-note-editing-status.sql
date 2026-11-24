SELECT jsonb_build_object(
  'migrationCount', (SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version = '20261104001000'),
  'functionCount', (SELECT count(*) FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('phase_3_edit_note','phase_3_retry_operation'))
) AS editing_status;

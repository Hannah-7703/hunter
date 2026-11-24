-- Read-only diagnostics. Do not return SQL text, notes, credentials or session tokens.
BEGIN READ ONLY;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SELECT jsonb_build_object(
  'checked_at', clock_timestamp(),
  'migration_versions', (SELECT jsonb_agg(version ORDER BY version) FROM supabase_migrations.schema_migrations),
  'notes_phase3_columns', (SELECT jsonb_agg(column_name ORDER BY column_name) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'notes' AND column_name IN ('cleaned_original', 'content_version')),
  'phase3_tables', (SELECT jsonb_agg(tablename ORDER BY tablename) FROM pg_catalog.pg_tables
    WHERE schemaname = 'public' AND tablename IN ('note_operations', 'scatter_cluster_checkpoints', 'scatter_cluster_attempts')),
  'phase3_functions', (SELECT jsonb_agg(p.proname ORDER BY p.proname) FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname LIKE 'phase_3_%'),
  'waiting_locks', (SELECT jsonb_agg(jsonb_build_object(
    'pid', a.pid, 'role', a.usename, 'application', a.application_name, 'state', a.state,
    'wait_type', a.wait_event_type, 'wait_event', a.wait_event,
    'transaction_age_seconds', extract(epoch FROM clock_timestamp() - a.xact_start)::integer,
    'blockers', pg_blocking_pids(a.pid), 'lock_type', l.locktype, 'lock_mode', l.mode,
    'relation', l.relation::regclass::text))
    FROM pg_catalog.pg_locks l JOIN pg_catalog.pg_stat_activity a ON a.pid = l.pid
    WHERE NOT l.granted AND a.datname = current_database()),
  'open_transactions', (SELECT jsonb_agg(jsonb_build_object(
    'pid', a.pid, 'role', a.usename, 'application', a.application_name, 'state', a.state,
    'wait_type', a.wait_event_type, 'wait_event', a.wait_event,
    'transaction_age_seconds', extract(epoch FROM clock_timestamp() - a.xact_start)::integer,
    'blockers', pg_blocking_pids(a.pid)))
    FROM pg_catalog.pg_stat_activity a
    WHERE a.datname = current_database() AND a.pid <> pg_backend_pid() AND a.xact_start IS NOT NULL),
  'migration_relation_locks', (SELECT jsonb_agg(jsonb_build_object(
    'pid', l.pid, 'role', a.usename, 'application', a.application_name, 'state', a.state,
    'type', l.locktype, 'mode', l.mode, 'granted', l.granted, 'relation', l.relation::regclass::text))
    FROM pg_catalog.pg_locks l LEFT JOIN pg_catalog.pg_stat_activity a ON a.pid = l.pid
    WHERE l.relation = 'supabase_migrations.schema_migrations'::regclass OR l.locktype = 'advisory')
) AS diagnostics;
COMMIT;

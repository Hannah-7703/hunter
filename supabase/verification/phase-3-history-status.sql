-- Read-only summary. Never returns note text or user identifiers.
SELECT jsonb_build_object(
  'migration_count', (SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version='20261105000000'),
  'backfill_rpc_present', to_regprocedure('public.phase_3_backfill_history(text,jsonb,jsonb,bigint)') IS NOT NULL,
  'historical_notes', (SELECT count(*) FROM public.notes WHERE created_at<'2026-11-03T00:00:00+08:00'::timestamptz),
  'cleaned_matches_legacy', (SELECT count(*) FROM public.notes WHERE created_at<'2026-11-03T00:00:00+08:00'::timestamptz AND cleaned_original=original AND btrim(cleaned_original)<>''),
  'historical_nodes', (SELECT count(*) FROM public.mind_nodes m JOIN public.notes n ON n.user_id=m.user_id AND n.id=m.note_id WHERE n.created_at<'2026-11-03T00:00:00+08:00'::timestamptz AND m.source_type='note_key_point'),
  'historical_operations', (SELECT count(*) FROM public.note_operations o JOIN public.notes n ON n.user_id=o.user_id AND n.id=o.note_id WHERE n.created_at<'2026-11-03T00:00:00+08:00'::timestamptz),
  'theme_count', (SELECT count(*) FROM public.themes)
) AS history_status;

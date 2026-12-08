-- Read-only post-migration audit; no business content or credentials returned.
BEGIN READ ONLY;
SELECT
  (SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version='20261125000000') AS migration_count,
  to_regclass('public.node_deletion_receipts') IS NOT NULL AS receipt_table_exists,
  (SELECT relrowsecurity FROM pg_class WHERE oid=to_regclass('public.node_deletion_receipts')) AS receipts_rls_enabled,
  to_regprocedure('public.phase_4_edit_theme(text,text,jsonb)') IS NOT NULL AS theme_rpc_exists,
  to_regprocedure('public.phase_4_mutate_node(text,text,jsonb,jsonb,uuid)') IS NOT NULL AS node_rpc_exists,
  NOT has_function_privilege('authenticated','public.phase_4_edit_theme(text,text,jsonb)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.phase_4_mutate_node(text,text,jsonb,jsonb,uuid)','EXECUTE') AS browser_rpc_denied,
  NOT has_table_privilege('authenticated','public.node_deletion_receipts','SELECT') AS browser_receipts_denied,
  has_function_privilege('service_role','public.phase_4_edit_theme(text,text,jsonb)','EXECUTE')
    AND has_function_privilege('service_role','public.phase_4_mutate_node(text,text,jsonb,jsonb,uuid)','EXECUTE') AS service_rpc_allowed,
  EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('public.mind_nodes') AND tgname='phase_4_deleted_source' AND tgenabled='O') AS deletion_guard_enabled;
ROLLBACK;

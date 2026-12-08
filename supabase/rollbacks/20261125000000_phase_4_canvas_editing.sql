BEGIN;
-- Compatibility rollback only. Keep receipts and the guard so a previous
-- application cannot resurrect nodes intentionally removed by the user.
REVOKE EXECUTE ON FUNCTION public.phase_4_edit_theme(text,text,jsonb),
  public.phase_4_mutate_node(text,text,jsonb,jsonb,uuid) FROM service_role;
COMMIT;

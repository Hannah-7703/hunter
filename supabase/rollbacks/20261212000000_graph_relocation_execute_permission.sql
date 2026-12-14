-- Reinstates the previous ACL; it also reinstates the graph commit failure.
BEGIN;
REVOKE EXECUTE ON FUNCTION public.phase_3_relocations_current(text, jsonb, jsonb) FROM service_role;
COMMIT;

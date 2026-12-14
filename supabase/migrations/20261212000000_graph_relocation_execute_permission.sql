-- Graph commit entry points are SECURITY INVOKER and call this internal helper.
-- Keep it server-only; the original migration omitted this explicit grant.
BEGIN;
GRANT EXECUTE ON FUNCTION public.phase_3_relocations_current(text, jsonb, jsonb) TO service_role;
COMMIT;

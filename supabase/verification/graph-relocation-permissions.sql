BEGIN;
DO $$
DECLARE target oid := 'public.phase_3_relocations_current(text,jsonb,jsonb)'::regprocedure;
BEGIN
  IF NOT has_function_privilege('service_role',target,'EXECUTE') THEN
    RAISE EXCEPTION 'SERVICE_HELPER_EXECUTE_MISSING';
  END IF;
  IF has_function_privilege('anon',target,'EXECUTE') OR has_function_privilege('authenticated',target,'EXECUTE') THEN
    RAISE EXCEPTION 'HELPER_EXPOSED_TO_BROWSER';
  END IF;
  IF EXISTS(SELECT 1 FROM pg_proc WHERE oid=target AND prosecdef) THEN
    RAISE EXCEPTION 'HELPER_MUST_REMAIN_INVOKER';
  END IF;
  IF EXISTS(SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    WHERE p.oid=target AND a.grantee=0 AND a.privilege_type='EXECUTE') THEN
    RAISE EXCEPTION 'HELPER_EXPOSED_TO_PUBLIC';
  END IF;
END $$;
SET LOCAL ROLE service_role;
DO $$
BEGIN
  IF NOT public.phase_3_relocations_current('00000000-0000-4000-8000-000000000001',
    '{"themes":[]}'::jsonb,'{"relocations":[]}'::jsonb) THEN
    RAISE EXCEPTION 'SERVICE_HELPER_CALL_FAILED';
  END IF;
  IF public.phase_3_commit_graph_detailed('00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000002'::uuid,
    '00000000-0000-4000-8000-000000000003'::uuid,0) IS DISTINCT FROM 'OPERATION_MISSING' THEN
    RAISE EXCEPTION 'SERVICE_GRAPH_ENTRY_CALL_FAILED';
  END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE anon;
DO $$ BEGIN
  BEGIN
    PERFORM public.phase_3_relocations_current('00000000-0000-4000-8000-000000000001','{}','{}');
    RAISE EXCEPTION 'ANON_HELPER_CALL_ACCEPTED';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  BEGIN
    PERFORM public.phase_3_relocations_current('00000000-0000-4000-8000-000000000001','{}','{}');
    RAISE EXCEPTION 'AUTHENTICATED_HELPER_CALL_ACCEPTED';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
SELECT 'GRAPH_RELOCATION_PERMISSION_CHECKS_PASSED' AS result;
ROLLBACK;

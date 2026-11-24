BEGIN;

-- Keep the boolean commit RPC available during a rolling deployment. This
-- entry point reports the guard that rejected a commit before graph writes.
CREATE FUNCTION public.phase_3_commit_graph_detailed(
  p_user_id text, p_operation_id uuid, p_token uuid, p_version bigint
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  op public.note_operations;
  cp public.scatter_cluster_checkpoints;
  phase text;
BEGIN
  SELECT * INTO op FROM public.note_operations
    WHERE user_id = p_user_id AND operation_id = p_operation_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'OPERATION_MISSING'; END IF;
  IF op.stage NOT IN ('organized', 'classified', 'nodes_saved') THEN RETURN 'STAGE_CHANGED'; END IF;
  IF op.version IS DISTINCT FROM p_version THEN RETURN 'TASK_VERSION_CHANGED'; END IF;
  SELECT * INTO cp FROM public.scatter_cluster_checkpoints WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND OR op.lease_token IS DISTINCT FROM p_token
    OR cp.graph_lease_token IS DISTINCT FROM p_token OR cp.graph_operation_id IS DISTINCT FROM p_operation_id
    THEN RETURN 'LEASE_CHANGED'; END IF;
  IF op.lease_until IS NULL OR op.lease_until <= clock_timestamp()
    OR cp.graph_lease_until IS NULL OR cp.graph_lease_until <= clock_timestamp()
    THEN RETURN 'LEASE_EXPIRED'; END IF;
  IF op.graph_plan IS NULL THEN RETURN 'PLAN_MISSING'; END IF;
  phase := CASE WHEN op.stage = 'nodes_saved' THEN 'cluster' ELSE 'initial' END;
  IF op.graph_plan ->> 'phase' IS DISTINCT FROM phase THEN RETURN 'PLAN_PHASE_CHANGED'; END IF;
  IF (op.graph_plan ->> 'graphVersion')::bigint IS DISTINCT FROM cp.version THEN RETURN 'GRAPH_VERSION_CHANGED'; END IF;
  IF NOT public.phase_3_relocations_current(p_user_id, op.graph_snapshot, op.graph_plan -> 'plan') THEN
    -- Keep the current lease and retry count. Clear the stale plan before a
    -- fresh snapshot can be saved, so a later worker cannot reuse that plan.
    UPDATE public.note_operations SET graph_plan = NULL, updated_at = clock_timestamp()
      WHERE user_id = p_user_id AND operation_id = p_operation_id;
    RETURN 'RELOCATION_CHANGED';
  END IF;
  -- The locks above are held through the existing atomic commit.
  IF public.phase_3_commit_graph(p_user_id, p_operation_id, p_token, p_version) THEN RETURN 'COMMITTED'; END IF;
  IF op.lease_until <= clock_timestamp() OR cp.graph_lease_until <= clock_timestamp() THEN RETURN 'LEASE_EXPIRED'; END IF;
  RETURN 'COMMIT_REJECTED';
END;
$$;

REVOKE ALL ON FUNCTION public.phase_3_commit_graph_detailed(text, uuid, uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.phase_3_commit_graph_detailed(text, uuid, uuid, bigint) TO service_role;

COMMIT;

BEGIN;

-- Return the previous failure for the same attempt alongside its captured inputs.
CREATE OR REPLACE FUNCTION public.phase_3_claim_graph(p_user_id text, p_operation_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  op public.note_operations; cp public.scatter_cluster_checkpoints;
  attempt public.scatter_cluster_attempts; snapshot jsonb; phase text; token uuid; needs_cluster boolean;
  has_valid_cached_plan boolean;
BEGIN
  SELECT * INTO op FROM public.note_operations WHERE user_id = p_user_id AND operation_id = p_operation_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF op.stage NOT IN ('organized', 'classified', 'nodes_saved') OR op.lease_until > clock_timestamp()
    OR op.next_retry_at > clock_timestamp()
    OR (op.retry_count >= 3 AND (op.error_code IS NOT NULL OR op.lease_token IS NOT NULL)) THEN RETURN jsonb_build_object('claimed', false); END IF;
  INSERT INTO public.scatter_cluster_checkpoints(user_id) VALUES (p_user_id) ON CONFLICT DO NOTHING;
  SELECT * INTO cp FROM public.scatter_cluster_checkpoints WHERE user_id = p_user_id FOR UPDATE;
  IF cp.graph_lease_until > clock_timestamp() THEN RETURN jsonb_build_object('claimed', false); END IF;
  snapshot := public.phase_3_graph_snapshot(p_user_id, op.note_id, p_operation_id);
  phase := CASE WHEN op.stage = 'nodes_saved' THEN 'cluster' ELSE 'initial' END;
  has_valid_cached_plan := op.graph_plan ->> 'phase' = phase
    AND (op.graph_plan ->> 'graphVersion')::bigint = cp.version
    AND COALESCE(op.graph_snapshot -> 'themes', '[]'::jsonb) = COALESCE(snapshot -> 'themes', '[]'::jsonb)
    AND COALESCE(op.graph_snapshot -> 'nodes', '[]'::jsonb) = COALESCE(snapshot -> 'nodes', '[]'::jsonb);
  needs_cluster := phase = 'cluster' OR jsonb_array_length(snapshot -> 'themes') = 0;
  IF NOT needs_cluster AND op.cluster_attempt_id IS NOT NULL THEN
    UPDATE public.scatter_cluster_attempts SET status = 'superseded', lease_token = NULL, lease_until = NULL
      WHERE user_id = p_user_id AND attempt_id = op.cluster_attempt_id;
    op.cluster_attempt_id := NULL;
  END IF;
  IF needs_cluster THEN
    IF op.cluster_attempt_id IS NOT NULL THEN
      SELECT * INTO attempt FROM public.scatter_cluster_attempts WHERE user_id = p_user_id AND attempt_id = op.cluster_attempt_id;
    END IF;
    IF phase = 'cluster' AND op.cluster_attempt_id IS NULL AND
      (SELECT count(*) FROM jsonb_array_elements(snapshot -> 'nodes') m WHERE m ->> 'theme_id' IS NULL) < 5 THEN
      UPDATE public.note_operations SET stage = 'completed', cluster_outcome = 'not_needed',
        lease_token = NULL, lease_until = NULL, version = version + 1, updated_at = clock_timestamp()
        WHERE user_id = p_user_id AND operation_id = p_operation_id;
      RETURN jsonb_build_object('claimed', false);
    END IF;
    IF op.cluster_input_version IS NULL THEN
      UPDATE public.scatter_cluster_checkpoints SET eligible_input_version = eligible_input_version + 1
        WHERE user_id = p_user_id RETURNING eligible_input_version INTO op.cluster_input_version;
    END IF;
    IF op.cluster_attempt_id IS NULL THEN
      op.cluster_attempt_id := gen_random_uuid();
      INSERT INTO public.scatter_cluster_attempts(user_id, attempt_id, operation_id, input_version, candidate_snapshot)
        VALUES (p_user_id, op.cluster_attempt_id, p_operation_id, op.cluster_input_version,
          jsonb_build_object('phase', phase, 'snapshot', snapshot)) RETURNING * INTO attempt;
    END IF;
  END IF;
  token := gen_random_uuid();
  UPDATE public.note_operations SET graph_snapshot = snapshot,
    graph_plan = CASE WHEN has_valid_cached_plan THEN graph_plan ELSE NULL END,
    cluster_attempt_id = op.cluster_attempt_id, cluster_input_version = op.cluster_input_version,
    retry_count = retry_count + CASE WHEN error_code IS NOT NULL OR lease_token IS NOT NULL THEN 1 ELSE 0 END,
    lease_token = token, lease_until = clock_timestamp() + interval '90 seconds', next_retry_at = NULL,
    version = version + 1, updated_at = clock_timestamp()
    WHERE user_id = p_user_id AND operation_id = p_operation_id RETURNING * INTO op;
  UPDATE public.scatter_cluster_checkpoints SET graph_operation_id = p_operation_id, graph_lease_token = token,
    graph_lease_until = op.lease_until, attempt_id = CASE WHEN needs_cluster THEN op.cluster_attempt_id ELSE NULL END,
    lease_until = CASE WHEN needs_cluster THEN op.lease_until ELSE NULL END WHERE user_id = p_user_id;
  IF needs_cluster THEN
    UPDATE public.scatter_cluster_attempts SET lease_token = token, lease_until = op.lease_until,
      version = version + 1, updated_at = clock_timestamp() WHERE user_id = p_user_id AND attempt_id = op.cluster_attempt_id;
  END IF;
  RETURN jsonb_build_object('claimed', true, 'leaseToken', token, 'version', op.version, 'graphVersion', cp.version,
    'phase', phase, 'snapshot', snapshot, 'cachedMatches', op.classification_result,
    'cachedPlan', CASE WHEN has_valid_cached_plan THEN op.graph_plan -> 'plan' ELSE NULL END,
    'attempt', CASE WHEN needs_cluster THEN jsonb_build_object('id', op.cluster_attempt_id,
      'captured', attempt.candidate_snapshot, 'result', attempt.valid_result, 'previousErrorCode', attempt.error_code) ELSE NULL END);
END;
$$;

CREATE OR REPLACE FUNCTION public.phase_3_fail_graph(p_user_id text, p_operation_id uuid, p_token uuid, p_version bigint, p_code text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE op public.note_operations; public_code text;
BEGIN
  -- Only the attempt stores the detailed rule. Keep the operation error public and generic.
  public_code := CASE WHEN p_code IN (
    'GRAPH_CLUSTER_VALIDATION:invalid_output_shape', 'GRAPH_CLUSTER_VALIDATION:invalid_group_shape',
    'GRAPH_CLUSTER_VALIDATION:invalid_candidate_id', 'GRAPH_CLUSTER_VALIDATION:unknown_candidate_id',
    'GRAPH_CLUSTER_VALIDATION:duplicate_candidate_id', 'GRAPH_CLUSTER_VALIDATION:missing_candidate_ids',
    'GRAPH_CLUSTER_VALIDATION:group_too_small', 'GRAPH_CLUSTER_VALIDATION:invalid_title',
    'GRAPH_CLUSTER_VALIDATION:invalid_semantic_summary'
  ) THEN 'GRAPH_INVALID_RESPONSE' ELSE p_code END;
  IF public_code NOT IN ('AI_CONFIG_MISSING', 'AI_UPSTREAM_HTTP', 'AI_TIMEOUT', 'AI_NETWORK', 'AI_EMPTY_RESPONSE', 'AI_INVALID_RESPONSE',
    'AI_UNKNOWN', 'GRAPH_INVALID_RESPONSE', 'GRAPH_CONTEXT_CHANGED', 'RESULT_SAVE_FAILED') OR public_code IS NULL THEN RAISE EXCEPTION 'INVALID_ERROR_CODE'; END IF;
  SELECT * INTO op FROM public.note_operations WHERE user_id = p_user_id AND operation_id = p_operation_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF op.stage NOT IN ('organized', 'classified', 'nodes_saved') OR op.lease_token IS DISTINCT FROM p_token
    OR op.version <> p_version OR op.lease_until IS NULL OR op.lease_until <= clock_timestamp() THEN RETURN false; END IF;
  UPDATE public.note_operations SET failed_stage = stage, error_code = public_code,
    next_retry_at = CASE WHEN retry_count < 3 THEN clock_timestamp() + make_interval(secs => 5 * power(2, retry_count)::integer) ELSE NULL END,
    lease_token = NULL, lease_until = NULL, version = version + 1, updated_at = clock_timestamp()
    WHERE user_id = p_user_id AND operation_id = p_operation_id;
  UPDATE public.scatter_cluster_checkpoints SET graph_operation_id = NULL, graph_lease_token = NULL, graph_lease_until = NULL,
    attempt_id = NULL, lease_until = NULL WHERE user_id = p_user_id AND graph_lease_token = p_token;
  UPDATE public.scatter_cluster_attempts SET status = 'failed', error_code = p_code, lease_token = NULL, lease_until = NULL,
    updated_at = clock_timestamp() WHERE user_id = p_user_id AND attempt_id = op.cluster_attempt_id AND lease_token = p_token;
  RETURN true;
END;
$$;

COMMIT;

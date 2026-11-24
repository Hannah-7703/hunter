-- Additive graph processing. Previous applied migrations remain immutable.
BEGIN;
ALTER TABLE public.note_operations
  ADD COLUMN classification_result jsonb,
  ADD COLUMN graph_snapshot jsonb,
  ADD COLUMN graph_plan jsonb,
  ADD COLUMN cluster_attempt_id uuid,
  ADD COLUMN cluster_input_version bigint,
  ADD COLUMN new_scatter_count integer NOT NULL DEFAULT 0 CHECK (new_scatter_count >= 0),
  ADD COLUMN cluster_outcome text CHECK (cluster_outcome IN ('grouped', 'ungrouped', 'not_needed'));
ALTER TABLE public.scatter_cluster_checkpoints
  ADD COLUMN graph_operation_id uuid,
  ADD COLUMN graph_lease_token uuid,
  ADD COLUMN graph_lease_until timestamptz,
  ADD CONSTRAINT graph_lease_complete CHECK (
    (graph_operation_id IS NULL AND graph_lease_token IS NULL AND graph_lease_until IS NULL)
    OR (graph_operation_id IS NOT NULL AND graph_lease_token IS NOT NULL AND graph_lease_until IS NOT NULL));

CREATE FUNCTION public.phase_3_graph_snapshot(p_user_id text, p_note_id text, p_operation_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT jsonb_build_object('operationId', p_operation_id, 'noteId', n.id, 'keyPoints', n.key_points,
    'themes', COALESCE((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM public.themes t WHERE t.user_id = p_user_id), '[]'::jsonb),
    'nodes', COALESCE((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM public.mind_nodes m WHERE m.user_id = p_user_id
      AND m.source_type = 'note_key_point' AND m.source_item_id IS NOT NULL AND m.note_id IS NOT NULL), '[]'::jsonb))
  FROM public.notes n WHERE n.user_id = p_user_id AND n.id = p_note_id;
$$;

CREATE FUNCTION public.phase_3_claim_graph(p_user_id text, p_operation_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  op public.note_operations; cp public.scatter_cluster_checkpoints;
  attempt public.scatter_cluster_attempts; snapshot jsonb; phase text; token uuid; needs_cluster boolean;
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
  needs_cluster := phase = 'cluster' OR jsonb_array_length(snapshot -> 'themes') = 0;
  -- An expired initial no-theme analysis may resume after another operation created themes.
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
    'cachedPlan', CASE WHEN op.graph_plan ->> 'phase' = phase AND (op.graph_plan ->> 'graphVersion')::bigint = cp.version THEN op.graph_plan -> 'plan' ELSE NULL END,
    'attempt', CASE WHEN needs_cluster THEN jsonb_build_object('id', op.cluster_attempt_id,
      'captured', attempt.candidate_snapshot, 'result', attempt.valid_result) ELSE NULL END);
END;
$$;

CREATE FUNCTION public.phase_3_cache_graph(p_user_id text, p_operation_id uuid, p_token uuid, p_version bigint, p_kind text, p_result jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE op public.note_operations;
BEGIN
  SELECT * INTO op FROM public.note_operations WHERE user_id = p_user_id AND operation_id = p_operation_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF op.stage NOT IN ('organized', 'classified', 'nodes_saved') OR op.lease_token IS DISTINCT FROM p_token
    OR op.version <> p_version OR op.lease_until IS NULL OR op.lease_until <= clock_timestamp() THEN RETURN false; END IF;
  IF p_result IS NULL OR jsonb_typeof(p_result) <> 'object' THEN RAISE EXCEPTION 'INVALID_GRAPH_RESULT'; END IF;
  IF p_kind = 'matches' AND op.stage IN ('organized', 'classified') THEN
    UPDATE public.note_operations SET classification_result = p_result, stage = 'classified' WHERE user_id = p_user_id AND operation_id = p_operation_id;
  ELSIF p_kind = 'cluster' AND op.cluster_attempt_id IS NOT NULL THEN
    UPDATE public.scatter_cluster_attempts SET valid_result = p_result, status = 'analyzed', updated_at = clock_timestamp()
      WHERE user_id = p_user_id AND attempt_id = op.cluster_attempt_id AND lease_token = p_token AND lease_until > clock_timestamp();
    RETURN FOUND;
  ELSIF p_kind = 'plan' THEN
    UPDATE public.note_operations SET graph_plan = p_result WHERE user_id = p_user_id AND operation_id = p_operation_id;
  ELSE RAISE EXCEPTION 'INVALID_GRAPH_RESULT_KIND'; END IF;
  RETURN true;
END;
$$;

CREATE FUNCTION public.phase_3_graph_node_valid(p_user_id text, p_note_id text, p_snapshot jsonb, p_node jsonb, p_allow_new boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT CASE WHEN p_node ->> 'isNew' = 'true' THEN p_allow_new AND p_node ->> 'noteId' = p_note_id AND EXISTS (
    SELECT 1 FROM public.notes n CROSS JOIN LATERAL jsonb_array_elements(n.key_points) k
    WHERE n.user_id = p_user_id AND n.id = p_note_id AND k ->> 'id' = p_node ->> 'sourceItemId'
      AND k ->> 'summary' = p_node ->> 'label' AND k ->> 'detail' = p_node ->> 'detail')
  ELSE EXISTS (
    SELECT 1 FROM public.mind_nodes m CROSS JOIN LATERAL jsonb_array_elements(p_snapshot -> 'nodes') captured
    WHERE m.user_id = p_user_id AND m.id = p_node ->> 'id' AND m.id = captured ->> 'id'
      AND m.theme_id IS NULL AND captured ->> 'theme_id' IS NULL AND m.source_type = 'note_key_point'
      AND m.note_id = p_node ->> 'noteId' AND m.source_item_id = p_node ->> 'sourceItemId'
      AND m.label = p_node ->> 'label' AND m.detail = p_node ->> 'detail'
      AND m.label = captured ->> 'label' AND m.detail = captured ->> 'detail') END;
$$;

CREATE FUNCTION public.phase_3_commit_graph(p_user_id text, p_operation_id uuid, p_token uuid, p_version bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  op public.note_operations; cp public.scatter_cluster_checkpoints; plan jsonb; phase text;
  theme jsonb; node jsonb; target_theme text; valid_themes text[] := ARRAY[]::text[];
  group_count integer := 0; member_count integer; new_scatters integer := 0; total_scatters integer;
  has_cluster boolean; outcome text; next_stage text;
BEGIN
  SELECT * INTO op FROM public.note_operations WHERE user_id = p_user_id AND operation_id = p_operation_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO cp FROM public.scatter_cluster_checkpoints WHERE user_id = p_user_id FOR UPDATE;
  IF op.stage NOT IN ('organized', 'classified', 'nodes_saved') OR op.lease_token IS DISTINCT FROM p_token
    OR op.version <> p_version OR op.lease_until IS NULL OR op.lease_until <= clock_timestamp()
    OR cp.graph_lease_token IS DISTINCT FROM p_token OR cp.graph_operation_id IS DISTINCT FROM p_operation_id
    OR cp.graph_lease_until <= clock_timestamp() OR op.graph_plan IS NULL THEN RETURN false; END IF;
  phase := CASE WHEN op.stage = 'nodes_saved' THEN 'cluster' ELSE 'initial' END;
  IF op.graph_plan ->> 'phase' <> phase OR (op.graph_plan ->> 'graphVersion')::bigint <> cp.version THEN RETURN false; END IF;
  plan := op.graph_plan -> 'plan';
  IF jsonb_typeof(plan -> 'nodes') IS DISTINCT FROM 'array' OR jsonb_typeof(plan -> 'themes') IS DISTINCT FROM 'array'
    OR jsonb_typeof(plan -> 'hasCluster') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'INVALID_GRAPH_PLAN'; END IF;
  has_cluster := (plan ->> 'hasCluster')::boolean;
  IF has_cluster IS DISTINCT FROM (op.cluster_attempt_id IS NOT NULL) THEN RAISE EXCEPTION 'INVALID_CLUSTER_SOURCE'; END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(plan -> 'nodes')) <>
    (SELECT count(DISTINCT n ->> 'id') FROM jsonb_array_elements(plan -> 'nodes') n) THEN RAISE EXCEPTION 'DUPLICATE_NODE'; END IF;
  IF phase = 'initial' THEN
    IF (SELECT count(*) FROM jsonb_array_elements(plan -> 'nodes') n WHERE n ->> 'isNew' = 'true') <>
      jsonb_array_length(op.graph_snapshot -> 'keyPoints') OR
      (SELECT count(DISTINCT n ->> 'sourceItemId') FROM jsonb_array_elements(plan -> 'nodes') n WHERE n ->> 'isNew' = 'true') <>
      jsonb_array_length(op.graph_snapshot -> 'keyPoints') THEN RAISE EXCEPTION 'MISSING_POINT_ASSIGNMENT'; END IF;
  ELSIF EXISTS (SELECT 1 FROM jsonb_array_elements(plan -> 'nodes') n WHERE n ->> 'isNew' = 'true') THEN RAISE EXCEPTION 'UNEXPECTED_NEW_NODE'; END IF;
  FOR theme IN SELECT value FROM jsonb_array_elements(plan -> 'themes') LOOP
    IF theme ->> 'id' NOT LIKE COALESCE(op.cluster_attempt_id::text, p_operation_id::text) || ':theme:%' THEN RAISE EXCEPTION 'INVALID_THEME_ID'; END IF;
    SELECT count(*) INTO member_count FROM jsonb_array_elements(plan -> 'nodes') n WHERE n ->> 'themeId' = theme ->> 'id'
      AND public.phase_3_graph_node_valid(p_user_id, op.note_id, op.graph_snapshot, n, phase = 'initial');
    IF member_count < 2 THEN CONTINUE; END IF;
    INSERT INTO public.themes(id, user_id, title, semantic_summary, title_source, color_key, canvas_x, canvas_y)
      VALUES (theme ->> 'id', p_user_id, theme ->> 'title', theme ->> 'semanticSummary', 'ai', theme ->> 'colorKey',
        (theme ->> 'x')::double precision, (theme ->> 'y')::double precision);
    valid_themes := array_append(valid_themes, theme ->> 'id'); group_count := group_count + 1;
  END LOOP;
  FOR node IN SELECT value FROM jsonb_array_elements(plan -> 'nodes') LOOP
    IF NOT public.phase_3_graph_node_valid(p_user_id, op.note_id, op.graph_snapshot, node, phase = 'initial') THEN
      IF node ->> 'isNew' = 'true' THEN RAISE EXCEPTION 'INVALID_NODE_SOURCE'; END IF;
      CONTINUE;
    END IF;
    IF abs((node ->> 'x')::double precision) >= 1e12 OR abs((node ->> 'y')::double precision) >= 1e12 THEN RAISE EXCEPTION 'INVALID_POSITION'; END IF;
    target_theme := node ->> 'themeId';
    IF target_theme IS NOT NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements(plan -> 'themes') t WHERE t ->> 'id' = target_theme)
      AND NOT target_theme = ANY(valid_themes) THEN
      IF node ->> 'isNew' <> 'true' THEN CONTINUE; END IF;
      target_theme := NULL;
    END IF;
    IF target_theme IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.themes WHERE user_id = p_user_id AND id = target_theme) THEN RAISE EXCEPTION 'UNKNOWN_THEME'; END IF;
    IF node ->> 'isNew' = 'true' THEN
      IF node ->> 'id' NOT LIKE p_operation_id::text || ':node:%' THEN RAISE EXCEPTION 'INVALID_NODE_ID'; END IF;
      INSERT INTO public.mind_nodes(id, user_id, note_id, item_id, source_item_id, source_type, label, detail, theme_id, canvas_x, canvas_y)
        VALUES (node ->> 'id', p_user_id, op.note_id, node ->> 'sourceItemId', node ->> 'sourceItemId', 'note_key_point',
          node ->> 'label', node ->> 'detail', target_theme, (node ->> 'x')::double precision, (node ->> 'y')::double precision);
      INSERT INTO public.activity_events(user_id, event_name, properties) VALUES (p_user_id, 'mindmap_node_auto_added',
        jsonb_build_object('platform', 'desktop', 'node_id', node ->> 'id', 'theme_id', target_theme,
          'initial_state', CASE WHEN target_theme IS NULL THEN 'scatter' ELSE 'themed' END));
      IF target_theme IS NULL THEN new_scatters := new_scatters + 1; END IF;
    ELSE
      UPDATE public.mind_nodes SET theme_id = target_theme, canvas_x = (node ->> 'x')::double precision, canvas_y = (node ->> 'y')::double precision
        WHERE user_id = p_user_id AND id = node ->> 'id' AND theme_id IS NULL;
    END IF;
  END LOOP;
  FOREACH target_theme IN ARRAY valid_themes LOOP
    SELECT count(*) INTO member_count FROM public.mind_nodes WHERE user_id = p_user_id AND theme_id = target_theme;
    IF member_count < 2 THEN RAISE EXCEPTION 'EMPTY_OR_SINGLETON_THEME'; END IF;
    INSERT INTO public.activity_events(user_id, event_name, properties) VALUES (p_user_id, 'theme_auto_created',
      jsonb_build_object('platform', 'desktop', 'theme_id', target_theme, 'source', 'scatter_cluster', 'node_count', member_count));
  END LOOP;
  outcome := CASE WHEN has_cluster THEN CASE WHEN group_count > 0 THEN 'grouped' ELSE 'ungrouped' END ELSE 'not_needed' END;
  SELECT count(*) INTO total_scatters FROM public.mind_nodes WHERE user_id = p_user_id AND source_type = 'note_key_point' AND theme_id IS NULL;
  IF phase = 'initial' AND NOT has_cluster AND new_scatters > 0 AND op.cluster_input_version IS NULL THEN
    UPDATE public.scatter_cluster_checkpoints SET eligible_input_version = eligible_input_version + 1
      WHERE user_id = p_user_id RETURNING eligible_input_version INTO op.cluster_input_version;
  END IF;
  next_stage := CASE WHEN phase = 'initial' AND NOT has_cluster AND new_scatters > 0 AND total_scatters >= 5 THEN 'nodes_saved' ELSE 'completed' END;
  IF has_cluster THEN
    UPDATE public.scatter_cluster_attempts SET status = 'completed', lease_token = NULL, lease_until = NULL,
      result_refs = jsonb_build_object('themeIds', to_jsonb(valid_themes)), updated_at = clock_timestamp()
      WHERE user_id = p_user_id AND attempt_id = op.cluster_attempt_id;
    UPDATE public.scatter_cluster_checkpoints SET last_completed_input_version = greatest(last_completed_input_version, op.cluster_input_version),
      last_result = outcome, last_attempt_at = clock_timestamp(), last_attempt_count =
        (SELECT count(*) FROM jsonb_array_elements(op.graph_snapshot -> 'nodes') n WHERE n ->> 'theme_id' IS NULL)
        + CASE WHEN phase = 'initial' THEN jsonb_array_length(op.graph_snapshot -> 'keyPoints') ELSE 0 END
      WHERE user_id = p_user_id;
  END IF;
  UPDATE public.note_operations SET stage = next_stage, cluster_outcome = outcome, cluster_input_version = op.cluster_input_version,
    new_scatter_count = CASE WHEN phase = 'initial' THEN new_scatters ELSE new_scatter_count END,
    failed_stage = NULL, error_code = NULL, retry_count = 0, next_retry_at = NULL,
    lease_token = NULL, lease_until = NULL, version = version + 1, updated_at = clock_timestamp()
    WHERE user_id = p_user_id AND operation_id = p_operation_id;
  UPDATE public.scatter_cluster_checkpoints SET graph_operation_id = NULL, graph_lease_token = NULL, graph_lease_until = NULL,
    attempt_id = NULL, lease_until = NULL, version = version + 1 WHERE user_id = p_user_id;
  RETURN true;
END;
$$;

CREATE FUNCTION public.phase_3_fail_graph(p_user_id text, p_operation_id uuid, p_token uuid, p_version bigint, p_code text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE op public.note_operations;
BEGIN
  IF p_code NOT IN ('AI_CONFIG_MISSING', 'AI_UPSTREAM_HTTP', 'AI_TIMEOUT', 'AI_NETWORK', 'AI_EMPTY_RESPONSE', 'AI_INVALID_RESPONSE',
    'AI_UNKNOWN', 'GRAPH_INVALID_RESPONSE', 'GRAPH_CONTEXT_CHANGED', 'RESULT_SAVE_FAILED') OR p_code IS NULL THEN RAISE EXCEPTION 'INVALID_ERROR_CODE'; END IF;
  SELECT * INTO op FROM public.note_operations WHERE user_id = p_user_id AND operation_id = p_operation_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF op.stage NOT IN ('organized', 'classified', 'nodes_saved') OR op.lease_token IS DISTINCT FROM p_token
    OR op.version <> p_version OR op.lease_until IS NULL OR op.lease_until <= clock_timestamp() THEN RETURN false; END IF;
  UPDATE public.note_operations SET failed_stage = stage, error_code = p_code,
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

CREATE FUNCTION public.phase_3_cleanup_graph(p_user_id text, p_operation_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.note_operations WHERE user_id = p_user_id AND operation_id = p_operation_id AND stage = 'completed') THEN RETURN; END IF;
  UPDATE public.note_operations SET classification_result = NULL, graph_snapshot = NULL, graph_plan = NULL
    WHERE user_id = p_user_id AND operation_id = p_operation_id AND stage = 'completed';
  UPDATE public.scatter_cluster_attempts SET candidate_snapshot = NULL, valid_result = NULL
    WHERE user_id = p_user_id AND operation_id = p_operation_id AND status IN ('completed', 'superseded') AND lease_token IS NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.phase_3_graph_snapshot(text, text, uuid), public.phase_3_claim_graph(text, uuid),
  public.phase_3_cache_graph(text, uuid, uuid, bigint, text, jsonb), public.phase_3_graph_node_valid(text, text, jsonb, jsonb, boolean),
  public.phase_3_commit_graph(text, uuid, uuid, bigint), public.phase_3_fail_graph(text, uuid, uuid, bigint, text),
  public.phase_3_cleanup_graph(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.phase_3_graph_snapshot(text, text, uuid), public.phase_3_claim_graph(text, uuid),
  public.phase_3_cache_graph(text, uuid, uuid, bigint, text, jsonb), public.phase_3_graph_node_valid(text, text, jsonb, jsonb, boolean),
  public.phase_3_commit_graph(text, uuid, uuid, bigint), public.phase_3_fail_graph(text, uuid, uuid, bigint, text),
  public.phase_3_cleanup_graph(text, uuid) TO service_role;
COMMIT;

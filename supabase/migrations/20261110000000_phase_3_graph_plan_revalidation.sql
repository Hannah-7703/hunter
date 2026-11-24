BEGIN;

-- A graph plan is spatially valid only for the exact canvas state from which it
-- was calculated. Reuse semantic analysis freely, but never reuse a layout
-- after themes or nodes have moved.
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
      'captured', attempt.candidate_snapshot, 'result', attempt.valid_result) ELSE NULL END);
END;
$$;

-- Called after AI work completes and before layout planning. It intentionally
-- leaves the lease version unchanged, so the existing executor can cache the
-- resulting plan without opening a second lease.
CREATE FUNCTION public.phase_3_refresh_graph_snapshot(p_user_id text, p_operation_id uuid, p_token uuid, p_version bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE op public.note_operations; snapshot jsonb;
BEGIN
  SELECT * INTO op FROM public.note_operations WHERE user_id = p_user_id AND operation_id = p_operation_id FOR UPDATE;
  IF NOT FOUND OR op.stage NOT IN ('organized', 'classified', 'nodes_saved') OR op.lease_token IS DISTINCT FROM p_token
    OR op.version <> p_version OR op.lease_until IS NULL OR op.lease_until <= clock_timestamp() THEN RETURN NULL; END IF;
  snapshot := public.phase_3_graph_snapshot(p_user_id, op.note_id, p_operation_id);
  UPDATE public.note_operations SET graph_snapshot = snapshot, updated_at = clock_timestamp()
    WHERE user_id = p_user_id AND operation_id = p_operation_id;
  RETURN snapshot;
END;
$$;

-- A failed pre-commit validation has not written any graph data. Release only
-- this lease and plan; semantic and cluster analysis stay cached for the next
-- pass.
CREATE FUNCTION public.phase_3_restart_graph_plan(p_user_id text, p_operation_id uuid, p_token uuid, p_version bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE op public.note_operations;
BEGIN
  SELECT * INTO op FROM public.note_operations WHERE user_id = p_user_id AND operation_id = p_operation_id FOR UPDATE;
  IF NOT FOUND OR op.stage NOT IN ('organized', 'classified', 'nodes_saved') OR op.lease_token IS DISTINCT FROM p_token
    OR op.version <> p_version OR op.lease_until IS NULL OR op.lease_until <= clock_timestamp() THEN RETURN false; END IF;
  UPDATE public.note_operations SET graph_snapshot = NULL, graph_plan = NULL, lease_token = NULL, lease_until = NULL,
    next_retry_at = NULL, updated_at = clock_timestamp() WHERE user_id = p_user_id AND operation_id = p_operation_id;
  UPDATE public.scatter_cluster_checkpoints SET graph_operation_id = NULL, graph_lease_token = NULL, graph_lease_until = NULL,
    attempt_id = NULL, lease_until = NULL WHERE user_id = p_user_id AND graph_lease_token = p_token;
  UPDATE public.scatter_cluster_attempts SET lease_token = NULL, lease_until = NULL, updated_at = clock_timestamp()
    WHERE user_id = p_user_id AND attempt_id = op.cluster_attempt_id AND lease_token = p_token;
  RETURN true;
END;
$$;

-- Validate and lock every relocation source before updating the first row. This
-- makes a concurrent canvas movement a clean false return rather than a
-- partial move followed by an exception.
CREATE FUNCTION public.phase_3_relocations_current(p_user_id text, p_snapshot jsonb, p_plan jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE relocation jsonb; captured jsonb; current_theme public.themes;
BEGIN
  FOR relocation IN SELECT value FROM jsonb_array_elements(coalesce(p_plan -> 'relocations', '[]'::jsonb)) LOOP
    SELECT value INTO captured FROM jsonb_array_elements(p_snapshot -> 'themes') value WHERE value ->> 'id' = relocation ->> 'id';
    IF captured IS NULL THEN RAISE EXCEPTION 'UNKNOWN_RELOCATION_THEME'; END IF;
    SELECT * INTO current_theme FROM public.themes
      WHERE user_id = p_user_id AND id = relocation ->> 'id' FOR UPDATE;
    IF NOT FOUND OR current_theme.canvas_x IS DISTINCT FROM (captured ->> 'canvas_x')::double precision
      OR current_theme.canvas_y IS DISTINCT FROM (captured ->> 'canvas_y')::double precision THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.phase_3_commit_graph(p_user_id text, p_operation_id uuid, p_token uuid, p_version bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  op public.note_operations; cp public.scatter_cluster_checkpoints; plan jsonb; phase text;
  theme jsonb; node jsonb; target_theme text; valid_themes text[] := ARRAY[]::text[];
  group_count integer := 0; member_count integer; new_scatters integer := 0; total_scatters integer;
  has_cluster boolean; outcome text; next_stage text; shift_x double precision; shift_y double precision; old_theme jsonb;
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
  IF NOT public.phase_3_relocations_current(p_user_id, op.graph_snapshot, plan) THEN RETURN false; END IF;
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
  FOR theme IN SELECT value FROM jsonb_array_elements(coalesce(plan -> 'relocations','[]'::jsonb)) LOOP
    SELECT value INTO old_theme FROM jsonb_array_elements(op.graph_snapshot -> 'themes') captured WHERE captured ->> 'id'=theme ->> 'id';
    IF NOT coalesce(abs((theme ->> 'x')::double precision)<1e12 AND abs((theme ->> 'y')::double precision)<1e12,false) THEN RAISE EXCEPTION 'INVALID_RELOCATION_POSITION'; END IF;
    shift_x := (theme ->> 'x')::double precision-(old_theme ->> 'canvas_x')::double precision;
    shift_y := (theme ->> 'y')::double precision-(old_theme ->> 'canvas_y')::double precision;
    UPDATE public.themes SET canvas_x=(theme ->> 'x')::double precision, canvas_y=(theme ->> 'y')::double precision
      WHERE user_id=p_user_id AND id=theme ->> 'id';
    UPDATE public.mind_nodes SET canvas_x=canvas_x+shift_x, canvas_y=canvas_y+shift_y
      WHERE user_id=p_user_id AND theme_id=theme ->> 'id' AND source_type='note_key_point' AND source_item_id IS NOT NULL AND note_id IS NOT NULL;
  END LOOP;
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

REVOKE ALL ON FUNCTION public.phase_3_refresh_graph_snapshot(text, uuid, uuid, bigint),
  public.phase_3_restart_graph_plan(text, uuid, uuid, bigint), public.phase_3_relocations_current(text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.phase_3_refresh_graph_snapshot(text, uuid, uuid, bigint),
  public.phase_3_restart_graph_plan(text, uuid, uuid, bigint) TO service_role;

COMMIT;

BEGIN;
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
    IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(op.graph_snapshot -> 'themes') captured WHERE captured ->> 'id'=theme ->> 'id') THEN RAISE EXCEPTION 'UNKNOWN_RELOCATION_THEME'; END IF;
    SELECT value INTO old_theme FROM jsonb_array_elements(op.graph_snapshot -> 'themes') captured WHERE captured ->> 'id'=theme ->> 'id';
    IF NOT coalesce(abs((theme ->> 'x')::double precision)<1e12 AND abs((theme ->> 'y')::double precision)<1e12,false) THEN RAISE EXCEPTION 'INVALID_RELOCATION_POSITION'; END IF;
    shift_x := (theme ->> 'x')::double precision-(old_theme ->> 'canvas_x')::double precision;
    shift_y := (theme ->> 'y')::double precision-(old_theme ->> 'canvas_y')::double precision;
    UPDATE public.themes SET canvas_x=(theme ->> 'x')::double precision, canvas_y=(theme ->> 'y')::double precision
      WHERE user_id=p_user_id AND id=theme ->> 'id' AND canvas_x=(old_theme ->> 'canvas_x')::double precision AND canvas_y=(old_theme ->> 'canvas_y')::double precision;
    IF NOT FOUND THEN RAISE EXCEPTION 'RELOCATION_CONTEXT_CHANGED'; END IF;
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
COMMIT;

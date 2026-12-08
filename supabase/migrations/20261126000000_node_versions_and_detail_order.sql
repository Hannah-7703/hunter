BEGIN;

ALTER TABLE public.mind_nodes
  ADD COLUMN node_version bigint NOT NULL DEFAULT 1,
  ADD COLUMN list_order bigint NOT NULL DEFAULT 0;

CREATE FUNCTION public.phase_5_assign_node_order()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT coalesce(max(list_order), 0) + 1 INTO NEW.list_order
    FROM public.mind_nodes
    WHERE user_id = NEW.user_id AND theme_id IS NOT DISTINCT FROM NEW.theme_id AND id <> NEW.id;
  ELSIF NEW.theme_id IS DISTINCT FROM OLD.theme_id THEN
    SELECT coalesce(max(list_order), 0) + 1 INTO NEW.list_order
    FROM public.mind_nodes
    WHERE user_id = NEW.user_id AND theme_id IS NOT DISTINCT FROM NEW.theme_id AND id <> NEW.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER phase_5_assign_node_order BEFORE INSERT OR UPDATE OF theme_id
  ON public.mind_nodes FOR EACH ROW EXECUTE FUNCTION public.phase_5_assign_node_order();

CREATE FUNCTION public.phase_5_bump_node_version()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF (to_jsonb(NEW) - 'node_version' - 'list_order' - 'updated_at')
    IS DISTINCT FROM (to_jsonb(OLD) - 'node_version' - 'list_order' - 'updated_at') THEN
    NEW.node_version := OLD.node_version + 1;
  ELSE
    NEW.node_version := OLD.node_version;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER phase_5_bump_node_version BEFORE UPDATE
  ON public.mind_nodes FOR EACH ROW EXECUTE FUNCTION public.phase_5_bump_node_version();

CREATE OR REPLACE FUNCTION public.phase_4_mutate_node(p_user_id text, p_node_id text, p_expected jsonb, p_position jsonb, p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' SET extra_float_digits = 3 AS $$
DECLARE node public.mind_nodes; target_theme text; next_x double precision; next_y double precision; change_type text; graph_version bigint;
BEGIN
  IF p_expected IS NULL OR jsonb_typeof(p_expected) <> 'object'
    OR NOT p_expected ? 'version' OR (SELECT count(*) FROM jsonb_object_keys(p_expected)) <> 1
    OR jsonb_typeof(p_expected->'version') IS DISTINCT FROM 'string'
    OR (p_expected->>'version') !~ '^[1-9][0-9]{0,18}$'
    OR (p_expected->>'version')::numeric > 9223372036854775807 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_NODE_EXPECTATION';
  END IF;
  IF p_position IS NULL AND p_request_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'DELETE_IDENTITY_REQUIRED';
  END IF;
  INSERT INTO public.scatter_cluster_checkpoints(user_id) VALUES (p_user_id) ON CONFLICT DO NOTHING;
  PERFORM 1 FROM public.scatter_cluster_checkpoints WHERE user_id = p_user_id FOR UPDATE;
  SELECT * INTO node FROM public.mind_nodes WHERE user_id = p_user_id AND id = p_node_id
    AND source_type = 'note_key_point' AND source_item_id IS NOT NULL AND note_id IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN
    IF p_position IS NULL AND EXISTS (SELECT 1 FROM public.node_deletion_receipts
      WHERE user_id = p_user_id AND node_id = p_node_id AND request_id = p_request_id) THEN
      RETURN jsonb_build_object('status','saved','deleted',true);
    END IF;
    RETURN NULL;
  END IF;
  IF node.node_version <> (p_expected->>'version')::bigint THEN
    RETURN jsonb_build_object('status','conflict');
  END IF;
  IF p_position IS NULL THEN
    INSERT INTO public.node_deletion_receipts(user_id,node_id,source_item_id,request_id)
      VALUES (p_user_id,node.id,node.source_item_id,p_request_id);
    DELETE FROM public.mind_nodes WHERE user_id = p_user_id AND id = p_node_id;
    INSERT INTO public.activity_events(user_id,event_name,properties) VALUES (p_user_id,'mindmap_node_deleted',
      jsonb_build_object('platform','desktop','node_id',node.id,'theme_id',node.theme_id));
  ELSE
    IF jsonb_typeof(p_position) <> 'object' OR NOT p_position ?& ARRAY['themeId','canvasX','canvasY']
      OR (SELECT count(*) FROM jsonb_object_keys(p_position)) <> 3
      OR jsonb_typeof(p_position->'canvasX') IS DISTINCT FROM 'number' OR jsonb_typeof(p_position->'canvasY') IS DISTINCT FROM 'number'
      OR jsonb_typeof(p_position->'themeId') NOT IN ('string','null') THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_NODE_POSITION';
    END IF;
    next_x := (p_position->>'canvasX')::double precision; next_y := (p_position->>'canvasY')::double precision;
    IF NOT (abs(next_x) < 1e12 AND abs(next_y) < 1e12) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_NODE_COORDINATE';
    END IF;
    target_theme := p_position->>'themeId';
    IF target_theme IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.themes WHERE user_id = p_user_id AND id = target_theme) THEN
      RETURN NULL;
    END IF;
    IF node.theme_id IS NOT DISTINCT FROM target_theme AND node.canvas_x = next_x AND node.canvas_y = next_y THEN
      RETURN jsonb_build_object('status','saved','node',to_jsonb(node));
    END IF;
    UPDATE public.mind_nodes SET theme_id = target_theme, canvas_x = next_x, canvas_y = next_y, updated_at = clock_timestamp()
      WHERE user_id = p_user_id AND id = p_node_id;
    IF node.theme_id IS DISTINCT FROM target_theme THEN
      change_type := CASE WHEN target_theme IS NULL THEN 'to_scatter' WHEN node.theme_id IS NULL THEN 'scatter_to_theme' ELSE 'theme_to_theme' END;
      INSERT INTO public.activity_events(user_id,event_name,properties) VALUES (p_user_id,'mindmap_node_theme_changed',
        jsonb_build_object('platform','desktop','node_id',node.id,'from_theme_id',node.theme_id,'to_theme_id',target_theme,'change_type',change_type));
    END IF;
  END IF;
  UPDATE public.scatter_cluster_checkpoints SET version = version + 1 WHERE user_id = p_user_id RETURNING version INTO graph_version;
  SELECT * INTO node FROM public.mind_nodes WHERE user_id = p_user_id AND id = p_node_id;
  RETURN jsonb_build_object('status','saved','deleted',p_position IS NULL,'node',CASE WHEN p_position IS NULL THEN NULL ELSE to_jsonb(node) END,'graphVersion',graph_version);
END;
$$;

CREATE FUNCTION public.phase_5_reorder_nodes(p_user_id text, p_theme_id text, p_expected_ids text[], p_ordered_ids text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE current_ids text[];
BEGIN
  IF p_expected_ids IS NULL OR p_ordered_ids IS NULL OR cardinality(p_ordered_ids) > 5000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_NODE_ORDER';
  END IF;
  INSERT INTO public.scatter_cluster_checkpoints(user_id) VALUES (p_user_id) ON CONFLICT DO NOTHING;
  PERFORM 1 FROM public.scatter_cluster_checkpoints WHERE user_id = p_user_id FOR UPDATE;
  PERFORM 1 FROM public.mind_nodes WHERE user_id = p_user_id AND theme_id IS NOT DISTINCT FROM p_theme_id FOR UPDATE;
  SELECT coalesce(array_agg(id ORDER BY list_order, created_at DESC, id), ARRAY[]::text[]) INTO current_ids
    FROM public.mind_nodes WHERE user_id = p_user_id AND theme_id IS NOT DISTINCT FROM p_theme_id;
  IF current_ids IS DISTINCT FROM p_expected_ids OR cardinality(p_ordered_ids) <> cardinality(current_ids)
    OR (SELECT array_agg(id ORDER BY id) FROM unnest(p_ordered_ids) AS id)
      IS DISTINCT FROM (SELECT array_agg(id ORDER BY id) FROM unnest(current_ids) AS id) THEN
    RETURN jsonb_build_object('status','conflict');
  END IF;
  UPDATE public.mind_nodes AS node SET list_order = ordered.ordinality
    FROM unnest(p_ordered_ids) WITH ORDINALITY AS ordered(id, ordinality)
    WHERE node.user_id = p_user_id AND node.id = ordered.id;
  RETURN jsonb_build_object('status','saved');
END;
$$;

REVOKE ALL ON FUNCTION public.phase_5_assign_node_order(), public.phase_5_bump_node_version(),
  public.phase_5_reorder_nodes(text,text,text[],text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.phase_5_assign_node_order(), public.phase_5_bump_node_version(),
  public.phase_5_reorder_nodes(text,text,text[],text[]) TO service_role;
COMMIT;

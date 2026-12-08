BEGIN;

-- Minimal deletion receipts: no note text, labels, summaries or coordinates.
CREATE TABLE public.node_deletion_receipts (
  user_id text NOT NULL,
  node_id text NOT NULL,
  source_item_id text NOT NULL,
  request_id uuid NOT NULL,
  deleted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, node_id),
  UNIQUE (user_id, source_item_id)
);
ALTER TABLE public.node_deletion_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.node_deletion_receipts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.node_deletion_receipts TO service_role;

CREATE FUNCTION public.phase_4_guard_deleted_source()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF NEW.source_type = 'note_key_point' AND EXISTS (
    SELECT 1 FROM public.node_deletion_receipts WHERE user_id = NEW.user_id AND source_item_id = NEW.source_item_id
  ) THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'NODE_SOURCE_DELETED'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER phase_4_deleted_source BEFORE INSERT OR UPDATE OF user_id, source_item_id, source_type
  ON public.mind_nodes FOR EACH ROW EXECUTE FUNCTION public.phase_4_guard_deleted_source();

CREATE FUNCTION public.phase_4_edit_theme(p_user_id text, p_theme_id text, p_edit jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE theme public.themes; next_title text; next_summary text; title_changed boolean; summary_changed boolean;
BEGIN
  IF p_edit IS NULL OR jsonb_typeof(p_edit) <> 'object'
    OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_edit) k WHERE k NOT IN ('title','expectedTitle','semanticSummary','expectedSemanticSummary'))
    OR NOT (p_edit ? 'title' OR p_edit ? 'semanticSummary') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_THEME_INPUT';
  END IF;
  IF (p_edit ? 'title') IS DISTINCT FROM (p_edit ? 'expectedTitle')
    OR (p_edit ? 'semanticSummary') IS DISTINCT FROM (p_edit ? 'expectedSemanticSummary') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_THEME_EXPECTATION';
  END IF;
  IF p_edit ? 'title' AND (jsonb_typeof(p_edit->'title') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_edit->'expectedTitle') IS DISTINCT FROM 'string'
    OR char_length(btrim(p_edit->>'title')) NOT BETWEEN 1 AND 80 OR p_edit->>'title' ~ '[[:cntrl:]]') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_THEME_TITLE';
  END IF;
  IF p_edit ? 'semanticSummary' AND (jsonb_typeof(p_edit->'semanticSummary') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_edit->'expectedSemanticSummary') IS DISTINCT FROM 'string'
    OR char_length(btrim(p_edit->>'semanticSummary')) NOT BETWEEN 1 AND 2000) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_THEME_SUMMARY';
  END IF;
  -- Graph commit locks checkpoint before touching themes/nodes. Never acquire
  -- operation locks here: that would reverse the existing lock order.
  INSERT INTO public.scatter_cluster_checkpoints(user_id) VALUES (p_user_id) ON CONFLICT DO NOTHING;
  PERFORM 1 FROM public.scatter_cluster_checkpoints WHERE user_id = p_user_id FOR UPDATE;
  SELECT * INTO theme FROM public.themes WHERE user_id = p_user_id AND id = p_theme_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  next_title := CASE WHEN p_edit ? 'title' THEN btrim(p_edit->>'title') ELSE theme.title END;
  next_summary := CASE WHEN p_edit ? 'semanticSummary' THEN btrim(p_edit->>'semanticSummary') ELSE theme.semantic_summary END;
  IF (p_edit ? 'title' AND theme.title IS DISTINCT FROM p_edit->>'expectedTitle' AND theme.title IS DISTINCT FROM next_title)
    OR (p_edit ? 'semanticSummary' AND theme.semantic_summary IS DISTINCT FROM p_edit->>'expectedSemanticSummary' AND theme.semantic_summary IS DISTINCT FROM next_summary) THEN
    RETURN jsonb_build_object('status','conflict');
  END IF;
  title_changed := theme.title IS DISTINCT FROM next_title;
  summary_changed := theme.semantic_summary IS DISTINCT FROM next_summary;
  IF title_changed OR summary_changed THEN
    UPDATE public.themes SET title = next_title, semantic_summary = next_summary,
      title_source = CASE WHEN title_changed THEN 'user' ELSE title_source END, updated_at = clock_timestamp()
      WHERE user_id = p_user_id AND id = p_theme_id RETURNING * INTO theme;
    UPDATE public.scatter_cluster_checkpoints SET version = version + 1 WHERE user_id = p_user_id;
    IF title_changed THEN
      INSERT INTO public.activity_events(user_id,event_name,properties) VALUES (p_user_id,'theme_renamed',
        jsonb_build_object('platform','desktop','theme_id',p_theme_id));
    END IF;
  END IF;
  RETURN jsonb_build_object('status','saved','theme',jsonb_build_object('id',theme.id,'title',theme.title,
    'semanticSummary',theme.semantic_summary,'titleSource',theme.title_source));
END;
$$;

CREATE FUNCTION public.phase_4_mutate_node(p_user_id text, p_node_id text, p_expected jsonb, p_position jsonb, p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' SET extra_float_digits = 3 AS $$
DECLARE node public.mind_nodes; target_theme text; next_x double precision; next_y double precision; change_type text; graph_version bigint;
BEGIN
  IF p_expected IS NULL OR jsonb_typeof(p_expected) <> 'object'
    OR NOT p_expected ?& ARRAY['themeId','canvasX','canvasY','updatedAt']
    OR (SELECT count(*) FROM jsonb_object_keys(p_expected)) <> 4
    OR jsonb_typeof(p_expected->'canvasX') IS DISTINCT FROM 'number'
    OR jsonb_typeof(p_expected->'canvasY') IS DISTINCT FROM 'number'
    OR jsonb_typeof(p_expected->'updatedAt') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_expected->'themeId') NOT IN ('string','null') THEN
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
  IF node.updated_at IS DISTINCT FROM (p_expected->>'updatedAt')::timestamptz
    OR node.theme_id IS DISTINCT FROM p_expected->>'themeId'
    OR node.canvas_x IS DISTINCT FROM (p_expected->>'canvasX')::double precision
    OR node.canvas_y IS DISTINCT FROM (p_expected->>'canvasY')::double precision THEN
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

REVOKE ALL ON FUNCTION public.phase_4_guard_deleted_source(), public.phase_4_edit_theme(text,text,jsonb),
  public.phase_4_mutate_node(text,text,jsonb,jsonb,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.phase_4_guard_deleted_source(), public.phase_4_edit_theme(text,text,jsonb),
  public.phase_4_mutate_node(text,text,jsonb,jsonb,uuid) TO service_role;
COMMIT;

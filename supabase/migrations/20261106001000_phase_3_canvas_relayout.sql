BEGIN;
CREATE FUNCTION public.phase_3_relayout_canvas(p_user_id text,p_graph_version bigint,p_themes jsonb,p_nodes jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE checkpoint public.scatter_cluster_checkpoints; changed integer;
BEGIN
  IF jsonb_typeof(p_themes) IS DISTINCT FROM 'array' OR jsonb_typeof(p_nodes) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'INVALID_RELAYOUT_PLAN';
  END IF;
  PERFORM 1 FROM public.note_operations WHERE user_id=p_user_id ORDER BY operation_id FOR UPDATE;
  INSERT INTO public.scatter_cluster_checkpoints(user_id) VALUES(p_user_id) ON CONFLICT DO NOTHING;
  SELECT * INTO checkpoint FROM public.scatter_cluster_checkpoints WHERE user_id=p_user_id FOR UPDATE;
  IF checkpoint.version IS DISTINCT FROM p_graph_version OR checkpoint.graph_lease_until>clock_timestamp()
    OR EXISTS(SELECT 1 FROM public.note_operations WHERE user_id=p_user_id AND stage NOT IN ('completed','invalid')) THEN
    RAISE EXCEPTION 'RELAYOUT_CONTEXT_CHANGED';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p_themes||p_nodes) AS p(id text,x double precision,y double precision)
    WHERE p.id IS NULL OR NOT coalesce(abs(p.x)<1e12 AND abs(p.y)<1e12,false)) THEN RAISE EXCEPTION 'INVALID_RELAYOUT_POSITION'; END IF;
  IF jsonb_array_length(p_nodes)<>(SELECT count(*) FROM public.mind_nodes WHERE user_id=p_user_id AND source_type='note_key_point' AND source_item_id IS NOT NULL AND note_id IS NOT NULL)
    OR jsonb_array_length(p_themes)<>(SELECT count(DISTINCT theme_id) FROM public.mind_nodes WHERE user_id=p_user_id AND source_type='note_key_point' AND source_item_id IS NOT NULL AND note_id IS NOT NULL) THEN
    RAISE EXCEPTION 'RELAYOUT_SCOPE_CHANGED';
  END IF;
  UPDATE public.themes t SET canvas_x=p.x,canvas_y=p.y
    FROM jsonb_to_recordset(p_themes) AS p(id text,x double precision,y double precision)
    WHERE t.user_id=p_user_id AND t.id=p.id AND EXISTS(SELECT 1 FROM public.mind_nodes m WHERE m.user_id=p_user_id AND m.theme_id=t.id AND m.source_type='note_key_point' AND m.source_item_id IS NOT NULL AND m.note_id IS NOT NULL);
  GET DIAGNOSTICS changed=ROW_COUNT;
  IF changed<>jsonb_array_length(p_themes) THEN RAISE EXCEPTION 'RELAYOUT_THEME_MISMATCH'; END IF;
  UPDATE public.mind_nodes m SET canvas_x=p.x,canvas_y=p.y
    FROM jsonb_to_recordset(p_nodes) AS p(id text,x double precision,y double precision)
    WHERE m.user_id=p_user_id AND m.id=p.id AND m.source_type='note_key_point' AND m.source_item_id IS NOT NULL AND m.note_id IS NOT NULL;
  GET DIAGNOSTICS changed=ROW_COUNT;
  IF changed<>jsonb_array_length(p_nodes) THEN RAISE EXCEPTION 'RELAYOUT_NODE_MISMATCH'; END IF;
  UPDATE public.scatter_cluster_checkpoints SET version=version+1 WHERE user_id=p_user_id;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.phase_3_relayout_canvas(text,bigint,jsonb,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.phase_3_relayout_canvas(text,bigint,jsonb,jsonb) TO service_role;
COMMIT;

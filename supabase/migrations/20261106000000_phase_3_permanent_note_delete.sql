BEGIN;
CREATE TABLE public.deleted_note_operations (
  user_id text NOT NULL,
  operation_id uuid NOT NULL,
  PRIMARY KEY (user_id, operation_id)
);
ALTER TABLE public.deleted_note_operations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.deleted_note_operations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.deleted_note_operations TO service_role;

CREATE OR REPLACE FUNCTION public.phase_3_accept_note(p_user_id text, p_operation_id uuid, p_content text)
RETURNS public.note_operations
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE existing public.note_operations; new_note_id text;
BEGIN
  IF p_user_id IS NULL OR p_user_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR p_operation_id IS NULL OR p_content IS NULL OR char_length(p_content) > 12000 OR btrim(p_content) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_INPUT';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id || ':' || p_operation_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.deleted_note_operations WHERE user_id=p_user_id AND operation_id=p_operation_id) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'OPERATION_DELETED';
  END IF;
  SELECT * INTO existing FROM public.note_operations WHERE user_id=p_user_id AND operation_id=p_operation_id;
  IF FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM public.notes WHERE user_id=p_user_id AND id=existing.note_id AND original=p_content) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'OPERATION_CONFLICT';
    END IF;
    RETURN existing;
  END IF;
  new_note_id := pg_catalog.gen_random_uuid()::text;
  INSERT INTO public.notes(id,user_id,title,original,cleaned_original,from_voice)
    VALUES(new_note_id,p_user_id,'正在整理',p_content,NULL,false);
  INSERT INTO public.note_operations(user_id,operation_id,note_id)
    VALUES(p_user_id,p_operation_id,new_note_id) RETURNING * INTO existing;
  RETURN existing;
END;
$$;

CREATE FUNCTION public.phase_3_delete_note(p_user_id text, p_note_id text, p_expected_nodes integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  target_operation uuid;
  locked_operation uuid;
  affected uuid[];
  actual_nodes integer;
  node_reference jsonb := jsonb_build_array(jsonb_build_object('note_id',p_note_id));
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.notes WHERE user_id=p_user_id AND id=p_note_id) THEN RETURN NULL; END IF;
  SELECT operation_id INTO target_operation FROM public.note_operations WHERE user_id=p_user_id AND note_id=p_note_id;
  IF target_operation IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id || ':' || target_operation::text,0));
  END IF;
  -- Serialize graph/edit writers with the same operation -> checkpoint -> note order.
  PERFORM 1 FROM public.note_operations WHERE user_id=p_user_id ORDER BY operation_id FOR UPDATE;
  INSERT INTO public.scatter_cluster_checkpoints(user_id) VALUES(p_user_id) ON CONFLICT DO NOTHING;
  PERFORM 1 FROM public.scatter_cluster_checkpoints WHERE user_id=p_user_id FOR UPDATE;
  PERFORM 1 FROM public.notes WHERE user_id=p_user_id AND id=p_note_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT operation_id INTO locked_operation FROM public.note_operations WHERE user_id=p_user_id AND note_id=p_note_id;
  IF locked_operation IS DISTINCT FROM target_operation THEN RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='DELETE_CONTEXT_CHANGED'; END IF;
  SELECT count(*) INTO actual_nodes FROM public.mind_nodes
    WHERE user_id=p_user_id AND note_id=p_note_id AND source_type='note_key_point' AND source_item_id IS NOT NULL;
  IF actual_nodes IS DISTINCT FROM p_expected_nodes THEN RETURN jsonb_build_object('status','count_changed','nodeCount',actual_nodes); END IF;

  IF target_operation IS NOT NULL THEN
    INSERT INTO public.deleted_note_operations(user_id,operation_id) VALUES(p_user_id,target_operation) ON CONFLICT DO NOTHING;
  END IF;
  SELECT ARRAY(
    SELECT o.operation_id FROM public.note_operations o WHERE o.user_id=p_user_id AND
      (o.operation_id=target_operation OR o.graph_snapshot->'nodes' @> node_reference OR EXISTS (
        SELECT 1 FROM public.scatter_cluster_attempts a WHERE a.user_id=p_user_id AND a.operation_id=o.operation_id
          AND a.candidate_snapshot #> '{snapshot,nodes}' @> node_reference
      ))
  ) INTO affected;
  -- Clear retained graph copies of the deleted note and invalidate their writers.
  UPDATE public.note_operations SET graph_snapshot=NULL, graph_plan=NULL, classification_result=NULL,
    cluster_attempt_id=NULL, lease_token=NULL, lease_until=NULL, version=version+1
    WHERE user_id=p_user_id AND operation_id=ANY(affected) AND operation_id IS DISTINCT FROM target_operation;
  DELETE FROM public.scatter_cluster_attempts WHERE user_id=p_user_id AND
    (operation_id=target_operation OR candidate_snapshot #> '{snapshot,nodes}' @> node_reference);
  UPDATE public.scatter_cluster_checkpoints SET graph_operation_id=NULL, graph_lease_token=NULL, graph_lease_until=NULL,
    attempt_id=NULL, lease_until=NULL WHERE user_id=p_user_id AND graph_operation_id=ANY(affected);
  UPDATE public.scatter_cluster_checkpoints SET version=version+1 WHERE user_id=p_user_id;
  DELETE FROM public.mind_nodes WHERE user_id=p_user_id AND note_id=p_note_id;
  DELETE FROM public.note_operations WHERE user_id=p_user_id AND note_id=p_note_id;
  DELETE FROM public.notes WHERE user_id=p_user_id AND id=p_note_id;
  RETURN jsonb_build_object('status','deleted','operationId',target_operation);
END;
$$;
REVOKE ALL ON FUNCTION public.phase_3_delete_note(text,text,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.phase_3_delete_note(text,text,integer) TO service_role;

CREATE OR REPLACE FUNCTION public.phase_3_graph_snapshot(p_user_id text, p_note_id text, p_operation_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT jsonb_build_object('operationId',p_operation_id,'noteId',n.id,'keyPoints',n.key_points,
    'themes',COALESCE((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM public.themes t WHERE t.user_id=p_user_id
      AND EXISTS (SELECT 1 FROM public.mind_nodes m WHERE m.user_id=p_user_id AND m.theme_id=t.id
        AND m.source_type='note_key_point' AND m.source_item_id IS NOT NULL AND m.note_id IS NOT NULL)), '[]'::jsonb),
    'nodes',COALESCE((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM public.mind_nodes m WHERE m.user_id=p_user_id
      AND m.source_type='note_key_point' AND m.source_item_id IS NOT NULL AND m.note_id IS NOT NULL), '[]'::jsonb))
  FROM public.notes n WHERE n.user_id=p_user_id AND n.id=p_note_id;
$$;
COMMIT;

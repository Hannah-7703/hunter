-- Historical original contains the legacy Phase A cleaned text. New submissions
-- store raw input there and must never be included in this projection.
BEGIN;
UPDATE public.notes n SET cleaned_original = n.original, content_version = n.content_version + 1
WHERE n.cleaned_original IS NULL AND btrim(n.original) <> ''
  AND n.created_at < '2026-11-03T00:00:00+08:00'::timestamptz
  AND NOT EXISTS (SELECT 1 FROM public.note_operations o WHERE o.user_id=n.user_id AND o.note_id=n.id);

ALTER TABLE public.note_operations ADD COLUMN origin text NOT NULL DEFAULT 'input'
  CHECK (origin IN ('input','historical_backfill'));

-- Service-only, explicit administrative batch. No reads automatically create nodes.
CREATE FUNCTION public.phase_3_backfill_history(p_user_id text,p_notes jsonb,p_nodes jsonb,p_graph_version bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE cp public.scatter_cluster_checkpoints; item jsonb; node jsonb; note public.notes;
  existing public.mind_nodes; point jsonb; owner_id uuid; owner_note text; attempt_id_value uuid := gen_random_uuid();
  new_count integer := 0; retained_count integer := 0; total_points integer; input_version_value bigint;
BEGIN
  IF p_user_id IS NULL OR p_user_id !~* '^[0-9a-f-]{36}$' OR jsonb_typeof(p_notes) IS DISTINCT FROM 'array'
    OR jsonb_typeof(p_nodes) IS DISTINCT FROM 'array' OR jsonb_array_length(p_notes)=0 THEN RAISE EXCEPTION 'INVALID_HISTORY_BATCH'; END IF;
  -- Match graph/edit lock ordering: operation rows before user checkpoint.
  PERFORM 1 FROM public.note_operations WHERE user_id=p_user_id ORDER BY operation_id FOR UPDATE;
  INSERT INTO public.scatter_cluster_checkpoints(user_id) VALUES(p_user_id) ON CONFLICT DO NOTHING;
  SELECT * INTO cp FROM public.scatter_cluster_checkpoints WHERE user_id=p_user_id FOR UPDATE;
  IF cp.version<>p_graph_version OR cp.graph_lease_until>clock_timestamp()
    OR EXISTS(SELECT 1 FROM public.note_operations WHERE user_id=p_user_id AND stage NOT IN ('completed','invalid')) THEN RAISE EXCEPTION 'HISTORY_CONTEXT_CHANGED'; END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(p_notes)) <> (SELECT count(DISTINCT n->>'id') FROM jsonb_array_elements(p_notes)n)
    OR (SELECT count(*) FROM jsonb_array_elements(p_nodes)) <> (SELECT count(DISTINCT n->>'sourceItemId') FROM jsonb_array_elements(p_nodes)n)
    OR (SELECT count(*) FROM jsonb_array_elements(p_nodes)) <> (SELECT count(DISTINCT n->>'id') FROM jsonb_array_elements(p_nodes)n) THEN RAISE EXCEPTION 'DUPLICATE_HISTORY_SOURCE'; END IF;
  total_points := 0;
  FOR item IN SELECT value FROM jsonb_array_elements(p_notes) ORDER BY value->>'id' LOOP
    SELECT * INTO note FROM public.notes WHERE user_id=p_user_id AND id=item->>'id' FOR UPDATE;
    IF NOT FOUND OR note.created_at>='2026-11-03T00:00:00+08:00'::timestamptz OR note.cleaned_original IS NULL
      OR btrim(note.cleaned_original)='' OR note.content_version IS DISTINCT FROM (item->>'contentVersion')::bigint
      OR note.key_points IS DISTINCT FROM item->'keyPoints'
      OR EXISTS(SELECT 1 FROM public.note_operations WHERE user_id=p_user_id AND note_id=note.id)
      OR jsonb_typeof(note.key_points) IS DISTINCT FROM 'array' OR jsonb_array_length(note.key_points)=0 THEN RAISE EXCEPTION 'HISTORY_NOTE_CHANGED'; END IF;
    FOR point IN SELECT value FROM jsonb_array_elements(note.key_points) LOOP
      IF coalesce(point->>'id','')='' OR coalesce(btrim(point->>'summary'),'')='' OR coalesce(btrim(point->>'detail'),'')=''
        OR (SELECT count(*) FROM jsonb_array_elements(p_nodes)n WHERE n->>'noteId'=note.id AND n->>'sourceItemId'=point->>'id')<>1 THEN RAISE EXCEPTION 'MISSING_HISTORY_POINT'; END IF;
      total_points := total_points+1;
    END LOOP;
    owner_id := (item->>'operationId')::uuid; owner_note := note.id;
    INSERT INTO public.note_operations(user_id,operation_id,note_id,stage,origin,cluster_outcome)
      VALUES(p_user_id,owner_id,note.id,'completed','historical_backfill','not_needed');
  END LOOP;
  IF total_points<>jsonb_array_length(p_nodes) THEN RAISE EXCEPTION 'EXTRA_HISTORY_NODE'; END IF;
  FOR node IN SELECT value FROM jsonb_array_elements(p_nodes) LOOP
    SELECT * INTO note FROM public.notes WHERE user_id=p_user_id AND id=node->>'noteId';
    SELECT value INTO point FROM jsonb_array_elements(note.key_points) WHERE value->>'id'=node->>'sourceItemId';
    SELECT * INTO existing FROM public.mind_nodes WHERE user_id=p_user_id AND source_item_id=node->>'sourceItemId' AND source_type='note_key_point';
    IF abs((node->>'x')::double precision)>=1e12 OR abs((node->>'y')::double precision)>=1e12
      OR (node->>'x')::double precision IS NULL OR (node->>'y')::double precision IS NULL
      OR (node->>'x')::double precision='NaN'::double precision OR (node->>'y')::double precision='NaN'::double precision THEN RAISE EXCEPTION 'INVALID_HISTORY_POSITION'; END IF;
    IF existing.id IS NOT NULL THEN
      IF existing.id IS DISTINCT FROM node->>'id' OR existing.note_id IS DISTINCT FROM note.id OR existing.theme_id IS NOT NULL THEN RAISE EXCEPTION 'HISTORY_NODE_CHANGED'; END IF;
      UPDATE public.mind_nodes SET canvas_x=(node->>'x')::double precision,canvas_y=(node->>'y')::double precision
        WHERE user_id=p_user_id AND id=existing.id;
      retained_count := retained_count+1;
    ELSE
      IF NOT EXISTS(SELECT 1 FROM public.note_operations o WHERE o.user_id=p_user_id AND o.note_id=note.id AND node->>'id' LIKE o.operation_id::text||':node:%') THEN RAISE EXCEPTION 'INVALID_HISTORY_NODE_ID'; END IF;
      INSERT INTO public.mind_nodes(id,user_id,note_id,item_id,source_item_id,source_type,label,detail,canvas_x,canvas_y)
        VALUES(node->>'id',p_user_id,note.id,point->>'id',point->>'id','note_key_point',point->>'summary',point->>'detail',(node->>'x')::double precision,(node->>'y')::double precision);
      -- Import is not a fresh AI result or a user action: do not fabricate events.
      new_count := new_count+1;
    END IF;
  END LOOP;
  UPDATE public.scatter_cluster_checkpoints SET eligible_input_version=eligible_input_version+1,version=version+1
    WHERE user_id=p_user_id RETURNING eligible_input_version INTO input_version_value;
  UPDATE public.note_operations SET stage='nodes_saved',cluster_outcome=NULL,cluster_attempt_id=attempt_id_value,
    cluster_input_version=input_version_value,new_scatter_count=new_count WHERE user_id=p_user_id AND operation_id=owner_id;
  INSERT INTO public.scatter_cluster_attempts(user_id,attempt_id,operation_id,input_version,candidate_snapshot)
    VALUES(p_user_id,attempt_id_value,owner_id,input_version_value,jsonb_build_object('phase','cluster','snapshot',public.phase_3_graph_snapshot(p_user_id,owner_note,owner_id)));
  RETURN jsonb_build_object('created',new_count,'retained',retained_count,'clusterOperationId',owner_id);
END;
$$;
REVOKE ALL ON FUNCTION public.phase_3_backfill_history(text,jsonb,jsonb,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.phase_3_backfill_history(text,jsonb,jsonb,bigint) TO service_role;
COMMIT;

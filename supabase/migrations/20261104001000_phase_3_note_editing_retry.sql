BEGIN;
CREATE FUNCTION public.phase_3_edit_note(p_user_id text, p_note_id text, p_expected_version bigint, p_edit jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  op public.note_operations; note public.notes; point jsonb; old_point jsonb; changed_fields text;
  new_emotion jsonb; changed boolean; target_node record;
BEGIN
  -- Lock in the same operation -> checkpoint -> note order as graph transactions.
  SELECT * INTO op FROM public.note_operations WHERE user_id = p_user_id AND note_id = p_note_id FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM public.notes WHERE user_id = p_user_id AND id = p_note_id) THEN RETURN NULL; END IF;
  IF op.stage IS NULL OR op.stage NOT IN ('nodes_saved', 'completed') THEN RETURN jsonb_build_object('status', 'not_ready'); END IF;
  INSERT INTO public.scatter_cluster_checkpoints(user_id) VALUES (p_user_id) ON CONFLICT DO NOTHING;
  PERFORM 1 FROM public.scatter_cluster_checkpoints WHERE user_id = p_user_id FOR UPDATE;
  SELECT * INTO note FROM public.notes WHERE user_id = p_user_id AND id = p_note_id FOR UPDATE;
  IF p_expected_version IS NULL OR note.content_version <> p_expected_version THEN RETURN jsonb_build_object('status', 'version_conflict'); END IF;
  IF p_edit IS NULL OR jsonb_typeof(p_edit) <> 'object' OR NOT p_edit ?& ARRAY['title','keyPoints','emotionInsight']
    OR (SELECT count(*) FROM jsonb_object_keys(p_edit)) <> 3
    OR jsonb_typeof(p_edit -> 'title') IS DISTINCT FROM 'string' OR btrim(p_edit ->> 'title') = '' OR char_length(p_edit ->> 'title') > 80
    OR jsonb_typeof(p_edit -> 'keyPoints') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_EDIT_INPUT';
  END IF;
  IF jsonb_array_length(p_edit -> 'keyPoints') <> jsonb_array_length(note.key_points)
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_edit -> 'keyPoints') WITH ORDINALITY points(p, i)
      WHERE jsonb_typeof(p) <> 'object' OR p ->> 'id' IS DISTINCT FROM note.key_points -> (i::integer - 1) ->> 'id'
        OR (SELECT count(*) FROM jsonb_object_keys(p)) <> 3 OR NOT p ?& ARRAY['id','summary','detail']
        OR jsonb_typeof(p -> 'summary') IS DISTINCT FROM 'string' OR jsonb_typeof(p -> 'detail') IS DISTINCT FROM 'string'
        OR btrim(p ->> 'summary') = '' OR btrim(p ->> 'detail') = '' OR char_length(p ->> 'summary') > 120 OR char_length(p ->> 'detail') > 4000) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'IMMUTABLE_POINT_IDS';
  END IF;
  new_emotion := note.emotion_insight;
  IF note.emotion_insight ->> 'present' = 'true' THEN
    IF jsonb_typeof(p_edit -> 'emotionInsight') IS DISTINCT FROM 'object'
      OR NOT (p_edit -> 'emotionInsight') ?& ARRAY['summary','detail']
      OR (SELECT count(*) FROM jsonb_object_keys(p_edit -> 'emotionInsight')) <> 2
      OR jsonb_typeof(p_edit -> 'emotionInsight' -> 'summary') IS DISTINCT FROM 'string'
      OR jsonb_typeof(p_edit -> 'emotionInsight' -> 'detail') IS DISTINCT FROM 'string'
      OR btrim(p_edit -> 'emotionInsight' ->> 'summary') = '' OR btrim(p_edit -> 'emotionInsight' ->> 'detail') = ''
      OR char_length(p_edit -> 'emotionInsight' ->> 'summary') > 120 OR char_length(p_edit -> 'emotionInsight' ->> 'detail') > 4000 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_EMOTION_EDIT';
    END IF;
    new_emotion := note.emotion_insight || (p_edit -> 'emotionInsight');
  ELSIF p_edit -> 'emotionInsight' IS DISTINCT FROM 'null'::jsonb THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'CANNOT_CREATE_EMOTION';
  END IF;
  changed := note.title IS DISTINCT FROM p_edit ->> 'title' OR note.key_points IS DISTINCT FROM p_edit -> 'keyPoints'
    OR note.emotion_insight IS DISTINCT FROM new_emotion;
  IF NOT changed THEN RETURN jsonb_build_object('status', 'saved', 'contentVersion', note.content_version); END IF;
  FOR point IN SELECT value FROM jsonb_array_elements(p_edit -> 'keyPoints') LOOP
    SELECT value INTO old_point FROM jsonb_array_elements(note.key_points) WHERE value ->> 'id' = point ->> 'id';
    IF old_point ->> 'summary' IS NOT DISTINCT FROM point ->> 'summary' AND old_point ->> 'detail' IS NOT DISTINCT FROM point ->> 'detail' THEN CONTINUE; END IF;
    changed_fields := CASE WHEN old_point ->> 'summary' IS DISTINCT FROM point ->> 'summary' AND old_point ->> 'detail' IS DISTINCT FROM point ->> 'detail'
      THEN 'both' WHEN old_point ->> 'summary' IS DISTINCT FROM point ->> 'summary' THEN 'summary' ELSE 'detail' END;
    FOR target_node IN UPDATE public.mind_nodes SET label = point ->> 'summary', detail = point ->> 'detail'
      WHERE user_id = p_user_id AND note_id = p_note_id AND source_type = 'note_key_point' AND source_item_id = point ->> 'id'
      RETURNING id, theme_id LOOP
      INSERT INTO public.activity_events(user_id, event_name, properties) VALUES (p_user_id, 'mindmap_node_content_edited',
        jsonb_build_object('platform','desktop','node_id',target_node.id,'theme_id',target_node.theme_id,'edited_fields',changed_fields));
    END LOOP;
  END LOOP;
  UPDATE public.notes SET title = p_edit ->> 'title', key_points = p_edit -> 'keyPoints', emotion_insight = new_emotion,
    content_version = content_version + 1, updated_at = clock_timestamp()
    WHERE user_id = p_user_id AND id = p_note_id RETURNING content_version INTO note.content_version;
  -- Editing does not advance eligible_input_version or trigger clustering. It only
  -- invalidates a pending layout plan so stale analysis cannot overwrite user edits.
  UPDATE public.scatter_cluster_checkpoints SET version = version + 1 WHERE user_id = p_user_id;
  RETURN jsonb_build_object('status','saved','contentVersion',note.content_version);
END;
$$;

CREATE FUNCTION public.phase_3_retry_operation(p_user_id text, p_operation_id uuid, p_expected_version bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE op public.note_operations;
BEGIN
  SELECT * INTO op FROM public.note_operations WHERE user_id = p_user_id AND operation_id = p_operation_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF op.version IS DISTINCT FROM p_expected_version THEN RETURN jsonb_build_object('status','version_conflict'); END IF;
  IF op.stage NOT IN ('pending','organized','classified','nodes_saved') THEN RETURN jsonb_build_object('status','not_retryable'); END IF;
  IF op.lease_until > clock_timestamp() THEN RETURN jsonb_build_object('status','busy'); END IF;
  IF op.error_code IS NULL AND op.lease_token IS NULL THEN RETURN jsonb_build_object('status','not_retryable'); END IF;
  UPDATE public.scatter_cluster_checkpoints SET graph_operation_id = NULL, graph_lease_token = NULL, graph_lease_until = NULL,
    attempt_id = NULL, lease_until = NULL WHERE user_id = p_user_id AND graph_operation_id = p_operation_id AND graph_lease_until <= clock_timestamp();
  UPDATE public.scatter_cluster_attempts SET lease_token = NULL, lease_until = NULL
    WHERE user_id = p_user_id AND attempt_id = op.cluster_attempt_id AND lease_until <= clock_timestamp();
  UPDATE public.note_operations SET failed_stage = NULL, error_code = NULL, retry_count = 0, next_retry_at = NULL,
    lease_token = NULL, lease_until = NULL, version = version + 1, updated_at = clock_timestamp()
    WHERE user_id = p_user_id AND operation_id = p_operation_id;
  -- Keep the stable identity, successful stages, candidates and valid cached responses.
  RETURN jsonb_build_object('status','ready');
END;
$$;
REVOKE ALL ON FUNCTION public.phase_3_edit_note(text,text,bigint,jsonb), public.phase_3_retry_operation(text,uuid,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.phase_3_edit_note(text,text,bigint,jsonb), public.phase_3_retry_operation(text,uuid,bigint) TO service_role;
COMMIT;

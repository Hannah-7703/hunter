-- Synthetic records only. All changes are rolled back.
BEGIN;
DO $$
DECLARE uid text := gen_random_uuid()::text; oid uuid := gen_random_uuid();
  op public.note_operations; edit jsonb; result jsonb; saved_version bigint; graph_version bigint;
BEGIN
  op := public.phase_3_accept_note(uid, oid, 'immutable raw input');
  edit := jsonb_build_object('title','edited title','keyPoints',jsonb_build_array(
    jsonb_build_object('id','point','summary','edited summary','detail','edited detail')), 'emotionInsight',null);
  IF public.phase_3_edit_note(uid, op.note_id, 0, edit) ->> 'status' <> 'not_ready' THEN RAISE EXCEPTION 'EARLY_EDIT_ALLOWED'; END IF;
  UPDATE public.notes SET cleaned_original = 'immutable cleaned text', key_points = '[{"id":"point","summary":"old","detail":"old detail","type":"工作总结/复盘"}]'::jsonb
    WHERE user_id = uid AND id = op.note_id;
  UPDATE public.note_operations SET stage = 'completed' WHERE user_id = uid AND operation_id = oid;
  INSERT INTO public.mind_nodes(id,user_id,note_id,item_id,source_item_id,source_type,label,detail,canvas_x,canvas_y)
    VALUES (oid::text || ':node:0',uid,op.note_id,'point','point','note_key_point','old','old detail',123,456);
  IF public.phase_3_edit_note(gen_random_uuid()::text, op.note_id, 0, edit) IS NOT NULL THEN RAISE EXCEPTION 'FOREIGN_EDIT'; END IF;
  result := public.phase_3_edit_note(uid,op.note_id,0,edit);
  IF result ->> 'status' <> 'saved' OR (result ->> 'contentVersion')::bigint <> 1 THEN RAISE EXCEPTION 'EDIT_NOT_SAVED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.notes WHERE user_id=uid AND id=op.note_id AND original='immutable raw input' AND cleaned_original='immutable cleaned text') THEN RAISE EXCEPTION 'SOURCE_CHANGED'; END IF;
  IF (SELECT key_points->0->>'type' FROM public.notes WHERE user_id=uid AND id=op.note_id) IS DISTINCT FROM '工作总结/复盘' THEN RAISE EXCEPTION 'POINT_TYPE_LOST'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.mind_nodes WHERE user_id=uid AND label='edited summary' AND detail='edited detail' AND canvas_x=123 AND canvas_y=456 AND theme_id IS NULL) THEN RAISE EXCEPTION 'NODE_SYNC_FAILED'; END IF;
  IF public.phase_3_edit_note(uid,op.note_id,0,edit) ->> 'status' <> 'version_conflict' THEN RAISE EXCEPTION 'STALE_EDIT_ACCEPTED'; END IF;
  IF (public.phase_3_edit_note(uid,op.note_id,1,edit)->>'contentVersion') IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'NOOP_EDIT_ADVANCED_VERSION'; END IF;
  IF (SELECT count(*) FROM public.activity_events WHERE user_id=uid AND event_name='mindmap_node_content_edited') <> 1 THEN RAISE EXCEPTION 'EDIT_EVENT_DUPLICATED'; END IF;
  BEGIN
    PERFORM public.phase_3_edit_note(uid,op.note_id,1,edit || '{"keyPoints":[]}'::jsonb);
    RAISE EXCEPTION 'POINT_REMOVAL_ACCEPTED';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  IF public.phase_3_retry_operation(uid,oid,op.version) ->> 'status' <> 'not_retryable' THEN RAISE EXCEPTION 'COMPLETED_RETRIED'; END IF;
  oid := gen_random_uuid(); op := public.phase_3_accept_note(uid,oid,'retry original');
  UPDATE public.note_operations SET error_code='AI_TIMEOUT',failed_stage='pending',retry_count=3,stage_result='{"cached":true}'::jsonb WHERE user_id=uid AND operation_id=oid;
  IF public.phase_3_retry_operation(gen_random_uuid()::text,oid,op.version) IS NOT NULL THEN RAISE EXCEPTION 'FOREIGN_RETRY'; END IF;
  IF public.phase_3_retry_operation(uid,oid,op.version+1) ->> 'status' <> 'version_conflict' THEN RAISE EXCEPTION 'STALE_RETRY'; END IF;
  IF public.phase_3_retry_operation(uid,oid,op.version) ->> 'status' <> 'ready' THEN RAISE EXCEPTION 'RETRY_NOT_READY'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.note_operations WHERE user_id=uid AND operation_id=oid AND note_id=op.note_id AND retry_count=0 AND error_code IS NULL AND stage_result='{"cached":true}'::jsonb) THEN RAISE EXCEPTION 'RETRY_LOST_DATA'; END IF;
  result := public.phase_3_claim_organization(uid,oid);
  SELECT version INTO saved_version FROM public.note_operations WHERE user_id=uid AND operation_id=oid;
  IF public.phase_3_retry_operation(uid,oid,saved_version) ->> 'status' <> 'busy' THEN RAISE EXCEPTION 'ACTIVE_LEASE_CANCELLED'; END IF;
END;
$$;
ROLLBACK;

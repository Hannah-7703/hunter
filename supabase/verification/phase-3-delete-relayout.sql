BEGIN;
DO $$
DECLARE uid text:=gen_random_uuid()::text; a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid();
  first_note public.note_operations; second_note public.note_operations; claim jsonb; theme_id_value text; node_id_value text;
BEGIN
  first_note:=public.phase_3_accept_note(uid,a,'first raw');
  second_note:=public.phase_3_accept_note(uid,b,'second raw');
  UPDATE public.notes SET key_points='[{"id":"point","summary":"summary","detail":"detail"}]'
    WHERE user_id=uid AND id=first_note.note_id;
  UPDATE public.note_operations SET stage='completed' WHERE user_id=uid;
  theme_id_value:='theme:'||uid; node_id_value:='node:'||uid;
  INSERT INTO public.themes(id,user_id,title,semantic_summary,title_source,color_key,canvas_x,canvas_y)
    VALUES(theme_id_value,uid,'theme','theme','ai','sprout',0,0);
  INSERT INTO public.mind_nodes(id,user_id,note_id,item_id,source_item_id,source_type,label,detail,theme_id,canvas_x,canvas_y)
    VALUES(node_id_value,uid,first_note.note_id,'point','point','note_key_point','summary','detail',theme_id_value,0,0);
  IF NOT public.phase_3_relayout_canvas(uid,0,jsonb_build_array(jsonb_build_object('id',theme_id_value,'x',30,'y',40)),
    jsonb_build_array(jsonb_build_object('id',node_id_value,'x',230,'y',240))) THEN RAISE EXCEPTION 'RELAYOUT_FAILED'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.mind_nodes WHERE id=node_id_value AND theme_id=theme_id_value AND label='summary' AND canvas_x=230 AND canvas_y=240) THEN RAISE EXCEPTION 'RELAYOUT_IDENTITY_CHANGED'; END IF;
  UPDATE public.note_operations SET stage='organized' WHERE user_id=uid AND operation_id=b;
  claim:=public.phase_3_claim_graph(uid,b);
  IF claim->>'claimed' IS DISTINCT FROM 'true' OR jsonb_array_length(claim->'snapshot'->'nodes')<>1 THEN RAISE EXCEPTION 'DELETE_FIXTURE_NOT_CLAIMED'; END IF;
  IF public.phase_3_delete_note(gen_random_uuid()::text,first_note.note_id,1) IS NOT NULL THEN RAISE EXCEPTION 'FOREIGN_DELETE'; END IF;
  IF public.phase_3_delete_note(uid,first_note.note_id,0)->>'status' IS DISTINCT FROM 'count_changed' THEN RAISE EXCEPTION 'STALE_CONFIRMATION_ACCEPTED'; END IF;
  IF public.phase_3_delete_note(uid,first_note.note_id,1)->>'status' IS DISTINCT FROM 'deleted' THEN RAISE EXCEPTION 'DELETE_FAILED'; END IF;
  IF EXISTS(SELECT 1 FROM public.notes WHERE id=first_note.note_id) OR EXISTS(SELECT 1 FROM public.mind_nodes WHERE id=node_id_value)
    OR EXISTS(SELECT 1 FROM public.note_operations WHERE user_id=uid AND operation_id=a) THEN RAISE EXCEPTION 'DELETED_DATA_RETAINED'; END IF;
  IF public.phase_3_commit_graph(uid,b,(claim->>'leaseToken')::uuid,(claim->>'version')::bigint) THEN RAISE EXCEPTION 'STALE_GRAPH_COMMITTED'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.notes WHERE user_id=uid AND id=second_note.note_id AND original='second raw') THEN RAISE EXCEPTION 'OTHER_NOTE_CHANGED'; END IF;
  IF jsonb_array_length(public.phase_3_graph_snapshot(uid,second_note.note_id,b)->'themes')<>0 THEN RAISE EXCEPTION 'EMPTY_THEME_VISIBLE'; END IF;
  BEGIN
    PERFORM public.phase_3_accept_note(uid,a,'first raw');
    RAISE EXCEPTION 'DELETED_OPERATION_REPLAYED';
  EXCEPTION WHEN invalid_parameter_value THEN IF SQLERRM<>'OPERATION_DELETED' THEN RAISE; END IF; END;
END;
$$;
ROLLBACK;

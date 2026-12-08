-- Synthetic data only; never commit verification fixtures.
BEGIN;
SET LOCAL ROLE service_role;
DO $$
DECLARE uid text := gen_random_uuid()::text; oid uuid := gen_random_uuid(); op public.note_operations;
  nid text; theme_id text := gen_random_uuid()::text; other_theme text := gen_random_uuid()::text;
  result jsonb; expected jsonb; request_id uuid := gen_random_uuid(); version_before bigint; lease jsonb;
BEGIN
  op := public.phase_3_accept_note(uid,oid,'synthetic raw input');
  nid := oid::text || ':node:0';
  UPDATE public.notes SET key_points = jsonb_build_array(jsonb_build_object('id','p1','summary','point','detail','detail')) WHERE id=op.note_id AND user_id=uid;
  INSERT INTO public.themes(id,user_id,title,semantic_summary,title_source,color_key,canvas_x,canvas_y)
    VALUES(theme_id,uid,'title','semantic','ai','sprout',0,0),(other_theme,uid,'other','other semantic','ai','tide',1000,0);
  INSERT INTO public.mind_nodes(id,user_id,note_id,item_id,source_item_id,source_type,label,detail,theme_id,canvas_x,canvas_y)
    VALUES(nid,uid,op.note_id,'p1','p1','note_key_point','point','detail',theme_id,10,20);
  UPDATE public.note_operations SET stage='completed' WHERE user_id=uid AND operation_id=oid;
  INSERT INTO public.scatter_cluster_checkpoints(user_id) VALUES(uid) ON CONFLICT DO NOTHING;
  SELECT version INTO version_before FROM public.scatter_cluster_checkpoints WHERE user_id=uid;
  result := public.phase_4_edit_theme(uid,theme_id,'{"semanticSummary":"edited semantic","expectedSemanticSummary":"semantic"}');
  IF result->>'status' IS DISTINCT FROM 'saved' OR result#>>'{theme,titleSource}' <> 'ai' THEN RAISE EXCEPTION 'SUMMARY_CHANGED_TITLE_SOURCE'; END IF;
  IF (SELECT version FROM public.scatter_cluster_checkpoints WHERE user_id=uid) <> version_before+1 THEN RAISE EXCEPTION 'SEMANTIC_PLAN_NOT_INVALIDATED'; END IF;
  IF EXISTS(SELECT 1 FROM public.activity_events WHERE user_id=uid) THEN RAISE EXCEPTION 'SUMMARY_RENAME_EVENT'; END IF;
  IF public.phase_4_edit_theme(uid,theme_id,'{"title":"new title","expectedTitle":"title"}')->>'status' <> 'saved' THEN RAISE EXCEPTION 'RENAME_FAILED'; END IF;
  PERFORM public.phase_4_edit_theme(uid,theme_id,'{"title":"new title","expectedTitle":"title"}');
  IF (SELECT count(*) FROM public.activity_events WHERE user_id=uid AND event_name='theme_renamed') <> 1 THEN RAISE EXCEPTION 'RENAME_DUPLICATED'; END IF;
  IF public.phase_4_edit_theme(uid,theme_id,'{"title":"stale title","expectedTitle":"title"}')->>'status' <> 'conflict' THEN RAISE EXCEPTION 'STALE_RENAME'; END IF;
  IF public.phase_4_edit_theme(gen_random_uuid()::text,theme_id,'{"title":"foreign","expectedTitle":"new title"}') IS NOT NULL THEN RAISE EXCEPTION 'FOREIGN_THEME'; END IF;
  BEGIN
    PERFORM public.phase_4_edit_theme(uid,theme_id,'{"semanticSummary":"","expectedSemanticSummary":"edited semantic"}');
    RAISE EXCEPTION 'EMPTY_SUMMARY';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  SELECT jsonb_build_object('version',m.node_version::text) INTO expected FROM public.mind_nodes m WHERE m.user_id=uid AND m.id=nid;
  result := public.phase_4_mutate_node(uid,nid,expected,jsonb_build_object('themeId',other_theme,'canvasX',1001,'canvasY',20),NULL);
  IF result->>'status' <> 'saved' THEN RAISE EXCEPTION 'MOVE_FAILED'; END IF;
  IF public.phase_4_mutate_node(uid,nid,expected,'{"themeId":null,"canvasX":1,"canvasY":2}',NULL)->>'status' <> 'conflict' THEN RAISE EXCEPTION 'STALE_MOVE'; END IF;
  IF public.phase_4_mutate_node(gen_random_uuid()::text,nid,expected,NULL,request_id) IS NOT NULL THEN RAISE EXCEPTION 'FOREIGN_NODE'; END IF;
  SELECT jsonb_build_object('version',m.node_version::text) INTO expected FROM public.mind_nodes m WHERE m.user_id=uid AND m.id=nid;
  result := public.phase_4_mutate_node(uid,nid,expected,'{"themeId":null,"canvasX":1600,"canvasY":20}',NULL);
  IF result->>'status' <> 'saved' THEN RAISE EXCEPTION 'DETACH_FAILED'; END IF;
  SELECT jsonb_build_object('version',m.node_version::text) INTO expected FROM public.mind_nodes m WHERE m.user_id=uid AND m.id=nid;
  result := public.phase_4_mutate_node(uid,nid,expected,jsonb_build_object('themeId',other_theme,'canvasX',1001,'canvasY',20),NULL);
  IF result->>'status' <> 'saved' THEN RAISE EXCEPTION 'ATTACH_FAILED'; END IF;
  IF (SELECT count(*) FROM public.activity_events WHERE user_id=uid AND event_name='mindmap_node_theme_changed') <> 3 THEN RAISE EXCEPTION 'THEME_CHANGE_EVENTS'; END IF;
  -- A real graph lease and cached plan must be rejected after a manual edit.
  oid := gen_random_uuid(); op := public.phase_3_accept_note(uid,oid,'second synthetic input');
  UPDATE public.notes SET key_points='[{"id":"p2","summary":"second","detail":"second detail"}]' WHERE id=op.note_id AND user_id=uid;
  UPDATE public.note_operations SET stage='organized' WHERE user_id=uid AND operation_id=oid;
  lease := public.phase_3_claim_graph(uid,oid);
  IF lease->>'claimed' <> 'true' THEN RAISE EXCEPTION 'GRAPH_LEASE_MISSING'; END IF;
  PERFORM public.phase_3_cache_graph(uid,oid,(lease->>'leaseToken')::uuid,(lease->>'version')::bigint,'plan',
    jsonb_build_object('phase','initial','graphVersion',lease->'graphVersion','plan',jsonb_build_object('hasCluster',false,'themes','[]'::jsonb,'nodes','[]'::jsonb)));
  PERFORM public.phase_4_edit_theme(uid,theme_id,'{"semanticSummary":"new semantic boundary","expectedSemanticSummary":"edited semantic"}');
  IF public.phase_3_commit_graph_detailed(uid,oid,(lease->>'leaseToken')::uuid,(lease->>'version')::bigint) <> 'GRAPH_VERSION_CHANGED' THEN RAISE EXCEPTION 'STALE_AI_ACCEPTED'; END IF;
  SELECT jsonb_build_object('version',m.node_version::text) INTO expected FROM public.mind_nodes m WHERE m.user_id=uid AND m.id=nid;
  result := public.phase_4_mutate_node(uid,nid,expected,NULL,request_id);
  IF result->>'deleted' <> 'true' THEN RAISE EXCEPTION 'DELETE_FAILED'; END IF;
  PERFORM public.phase_4_mutate_node(uid,nid,expected,NULL,request_id);
  IF (SELECT count(*) FROM public.activity_events WHERE user_id=uid AND event_name='mindmap_node_deleted') <> 1 THEN RAISE EXCEPTION 'DELETE_DUPLICATED'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.notes WHERE user_id=uid AND key_points->0->>'id'='p1') THEN RAISE EXCEPTION 'NOTE_LOST'; END IF;
  BEGIN
    INSERT INTO public.mind_nodes(id,user_id,note_id,item_id,source_item_id,source_type,label,detail)
      SELECT nid,uid,n.id,'p1','p1','note_key_point','point','detail' FROM public.notes n WHERE n.user_id=uid AND n.key_points->0->>'id'='p1';
    RAISE EXCEPTION 'DELETED_SOURCE_RECREATED';
  EXCEPTION WHEN check_violation THEN NULL; END;
  IF has_table_privilege('authenticated','public.node_deletion_receipts','SELECT')
    OR has_function_privilege('authenticated','public.phase_4_mutate_node(text,text,jsonb,jsonb,uuid)','EXECUTE') THEN RAISE EXCEPTION 'BROWSER_WRITE_ACCESS'; END IF;
END;
$$;
ROLLBACK;

BEGIN;
DO $$
DECLARE uid text := gen_random_uuid()::text; nid text := gen_random_uuid()::text; oid uuid := gen_random_uuid(); notes jsonb; nodes jsonb; result jsonb; claim jsonb;
BEGIN
  INSERT INTO public.notes(id,user_id,title,original,cleaned_original,key_points,created_at)
    VALUES(nid,uid,'legacy','legacy cleaned','legacy cleaned','[{"id":"p1","summary":"first","detail":"first detail"},{"id":"p2","summary":"second","detail":"second detail"}]','2026-09-01');
  INSERT INTO public.mind_nodes(id,user_id,note_id,item_id,source_item_id,source_type,label,detail,canvas_x,canvas_y)
    VALUES('retained:'||uid,uid,nid,'p1','p1','note_key_point','first','first detail',0,0);
  notes := jsonb_build_array(jsonb_build_object('id',nid,'operationId',oid,'contentVersion',0,'keyPoints',(SELECT key_points FROM public.notes WHERE user_id=uid AND id=nid)));
  nodes := jsonb_build_array(jsonb_build_object('id','retained:'||uid,'noteId',nid,'sourceItemId','p1','x',320,'y',160),jsonb_build_object('id',oid::text||':node:1','noteId',nid,'sourceItemId','p2','x',520,'y',160));
  BEGIN
    PERFORM public.phase_3_backfill_history(uid,notes,jsonb_build_array(nodes->0),0);
    RAISE EXCEPTION 'MISSING_POINT_ACCEPTED';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'MISSING_HISTORY_POINT' THEN RAISE; END IF; END;
  IF EXISTS(SELECT 1 FROM public.note_operations WHERE user_id=uid) THEN RAISE EXCEPTION 'PARTIAL_REGISTRATION'; END IF;
  result := public.phase_3_backfill_history(uid,notes,nodes,0);
  IF result->>'created' IS DISTINCT FROM '1' OR result->>'retained' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'BAD_HISTORY_COUNT'; END IF;
  IF (SELECT count(*) FROM public.mind_nodes WHERE user_id=uid)<>2 THEN RAISE EXCEPTION 'BAD_HISTORY_NODE_COUNT'; END IF;
  IF EXISTS(SELECT 1 FROM public.activity_events WHERE user_id=uid) THEN RAISE EXCEPTION 'FABRICATED_IMPORT_EVENTS'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.mind_nodes WHERE user_id=uid AND id='retained:'||uid AND canvas_x=320) THEN RAISE EXCEPTION 'IDENTITY_NOT_RETAINED'; END IF;
  claim := public.phase_3_claim_graph(uid,oid);
  IF claim->>'claimed' IS DISTINCT FROM 'true' OR claim->>'phase' IS DISTINCT FROM 'cluster' THEN RAISE EXCEPTION 'HISTORY_CLUSTER_NOT_CLAIMED'; END IF;
  IF jsonb_array_length(claim->'snapshot'->'nodes')<>2 THEN RAISE EXCEPTION 'HISTORY_CLUSTER_MISSING_NODES'; END IF;
  IF NOT public.phase_3_cache_graph(uid,oid,(claim->>'leaseToken')::uuid,(claim->>'version')::bigint,'plan',jsonb_build_object('phase','cluster','graphVersion',claim->'graphVersion','plan','{"hasCluster":true,"themes":[],"nodes":[]}'::jsonb)) THEN RAISE EXCEPTION 'HISTORY_CACHE_FAILED'; END IF;
  IF NOT public.phase_3_commit_graph(uid,oid,(claim->>'leaseToken')::uuid,(claim->>'version')::bigint) THEN RAISE EXCEPTION 'HISTORY_CLUSTER_COMMIT_FAILED'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.note_operations WHERE user_id=uid AND origin='historical_backfill' AND stage='completed') THEN RAISE EXCEPTION 'HISTORY_NOT_COMPLETED'; END IF;
  BEGIN
    PERFORM public.phase_3_backfill_history(uid,notes,nodes,0);
    RAISE EXCEPTION 'HISTORY_REPEATED';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'HISTORY_CONTEXT_CHANGED' THEN RAISE; END IF; END;
END;
$$;
ROLLBACK;

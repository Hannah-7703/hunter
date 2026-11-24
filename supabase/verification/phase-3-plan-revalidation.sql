BEGIN;
SET LOCAL extra_float_digits TO 0;
DO $$
DECLARE
  uid text := gen_random_uuid()::text; prior_id uuid := gen_random_uuid(); next_id uuid := gen_random_uuid();
  prior public.note_operations; next_op public.note_operations; first_claim jsonb; refreshed jsonb; plan jsonb;
  anchored_theme text := 'theme:anchored:' || uid; anchored_node text := 'node:anchored:' || uid;
  initial_x constant double precision := 600.1234567890123;
  moved_x constant double precision := 700.1234567890123;
  initial_y constant double precision := -253.98765432109876;
BEGIN
  prior := public.phase_3_accept_note(uid, prior_id, 'existing');
  UPDATE public.notes SET key_points = '[{"id":"old","summary":"old","detail":"old"}]' WHERE user_id = uid AND id = prior.note_id;
  UPDATE public.note_operations SET stage = 'completed' WHERE user_id = uid AND operation_id = prior_id;
  INSERT INTO public.themes(id,user_id,title,semantic_summary,title_source,color_key,canvas_x,canvas_y)
    VALUES(anchored_theme,uid,'anchored','anchored','ai','sprout',initial_x,initial_y);
  INSERT INTO public.mind_nodes(id,user_id,note_id,item_id,source_item_id,source_type,label,detail,theme_id,canvas_x,canvas_y)
    VALUES(anchored_node,uid,prior.note_id,'old','old','note_key_point','old','old',anchored_theme,initial_x,initial_y);
  IF NOT EXISTS (SELECT 1 FROM public.themes t WHERE t.id=anchored_theme
    AND t.canvas_x IS DISTINCT FROM (to_jsonb(t)->>'canvas_x')::double precision)
    THEN RAISE EXCEPTION 'PRECISION_LOSS_FIXTURE_DID_NOT_REPRODUCE'; END IF;
  next_op := public.phase_3_accept_note(uid,next_id,'new');
  UPDATE public.notes SET title='new',cleaned_original='new',key_points='[{"id":"point","summary":"new","detail":"new"}]'
    WHERE user_id=uid AND id=next_op.note_id;
  UPDATE public.note_operations SET stage='organized', failed_stage='organized', error_code='GRAPH_CONTEXT_CHANGED',
    retry_count=2, next_retry_at=clock_timestamp() - interval '1 second' WHERE user_id=uid AND operation_id=next_id;
  first_claim := public.phase_3_claim_graph(uid,next_id);
  IF first_claim ->> 'claimed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'FIRST_CLAIM_FAILED'; END IF;
  refreshed := public.phase_3_refresh_graph_snapshot(uid,next_id,(first_claim->>'leaseToken')::uuid,(first_claim->>'version')::bigint);
  IF refreshed IS NULL OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(refreshed->'themes') t
    WHERE t->>'id'=anchored_theme AND (t->>'canvas_x')::double precision=initial_x
      AND (t->>'canvas_y')::double precision=initial_y) THEN RAISE EXCEPTION 'REFRESH_SNAPSHOT_LOST_PRECISION'; END IF;
  IF current_setting('extra_float_digits') <> '0' THEN RAISE EXCEPTION 'SNAPSHOT_CHANGED_CALLER_PRECISION'; END IF;
  plan := jsonb_build_object('hasCluster',false,'themes','[]'::jsonb,
    'nodes',jsonb_build_array(jsonb_build_object('id',next_id::text||':node:0','noteId',next_op.note_id,'sourceItemId','point','label','new','detail','new','themeId',anchored_theme,'x',180,'y',0,'isNew',true)),
    'relocations',jsonb_build_array(jsonb_build_object('id',anchored_theme,'x',1600,'y',0)));
  IF NOT public.phase_3_cache_graph(uid,next_id,(first_claim->>'leaseToken')::uuid,(first_claim->>'version')::bigint,'plan',jsonb_build_object('phase','initial','graphVersion',first_claim->'graphVersion','plan',plan)) THEN RAISE EXCEPTION 'FIRST_PLAN_CACHE_FAILED'; END IF;
  UPDATE public.themes SET canvas_x=moved_x WHERE user_id=uid AND id=anchored_theme;
  UPDATE public.mind_nodes SET canvas_x=moved_x WHERE user_id=uid AND id=anchored_node;
  IF public.phase_3_commit_graph_detailed(uid,next_id,(first_claim->>'leaseToken')::uuid,(first_claim->>'version')::bigint + 1)
    IS DISTINCT FROM 'TASK_VERSION_CHANGED' THEN RAISE EXCEPTION 'WRONG_VERSION_NOT_REJECTED'; END IF;
  IF public.phase_3_commit_graph_detailed(uid,next_id,(first_claim->>'leaseToken')::uuid,(first_claim->>'version')::bigint)
    IS DISTINCT FROM 'RELOCATION_CHANGED' THEN RAISE EXCEPTION 'STALE_PLAN_NOT_REJECTED'; END IF;
  IF EXISTS(SELECT 1 FROM public.mind_nodes WHERE id=next_id::text||':node:0') OR NOT EXISTS(SELECT 1 FROM public.themes WHERE id=anchored_theme AND canvas_x=moved_x) THEN RAISE EXCEPTION 'STALE_PLAN_WROTE_DATA'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.note_operations WHERE user_id=uid AND operation_id=next_id
    AND retry_count=3 AND graph_plan IS NULL AND lease_token=(first_claim->>'leaseToken')::uuid
    AND version=(first_claim->>'version')::bigint) THEN RAISE EXCEPTION 'STALE_PLAN_OR_RETRY_LEASE_CHANGED'; END IF;
  IF public.phase_3_commit_graph_detailed(uid,next_id,(first_claim->>'leaseToken')::uuid,(first_claim->>'version')::bigint)
    IS DISTINCT FROM 'PLAN_MISSING' THEN RAISE EXCEPTION 'CLEARED_PLAN_REUSED'; END IF;
  refreshed := public.phase_3_refresh_graph_snapshot(uid,next_id,(first_claim->>'leaseToken')::uuid,(first_claim->>'version')::bigint);
  IF refreshed IS NULL OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(refreshed->'themes') t
    WHERE t->>'id'=anchored_theme AND (t->>'canvas_x')::double precision=moved_x
      AND (t->>'canvas_y')::double precision=initial_y) THEN RAISE EXCEPTION 'REPLAN_DID_NOT_USE_CURRENT_COORDINATES'; END IF;
  plan := jsonb_build_object('hasCluster',false,'themes','[]'::jsonb,
    'nodes',jsonb_build_array(jsonb_build_object('id',next_id::text||':node:0','noteId',next_op.note_id,'sourceItemId','point','label','new','detail','new','themeId',anchored_theme,'x',180,'y',0,'isNew',true)),
    'relocations',jsonb_build_array(jsonb_build_object('id',anchored_theme,'x',1600,'y',0)));
  IF NOT public.phase_3_cache_graph(uid,next_id,(first_claim->>'leaseToken')::uuid,(first_claim->>'version')::bigint,'plan',jsonb_build_object('phase','initial','graphVersion',first_claim->'graphVersion','plan',plan)) THEN RAISE EXCEPTION 'SECOND_PLAN_CACHE_FAILED'; END IF;
  IF public.phase_3_commit_graph_detailed(uid,next_id,(first_claim->>'leaseToken')::uuid,(first_claim->>'version')::bigint)
    IS DISTINCT FROM 'COMMITTED' THEN RAISE EXCEPTION 'REPLANNED_COMMIT_FAILED'; END IF;
  IF public.phase_3_commit_graph_detailed(uid,next_id,(first_claim->>'leaseToken')::uuid,(first_claim->>'version')::bigint)
    IS DISTINCT FROM 'STAGE_CHANGED' THEN RAISE EXCEPTION 'COMMITTED_PLAN_REPLAYED'; END IF;
  IF (SELECT count(*) FROM public.mind_nodes WHERE user_id=uid AND note_id=next_op.note_id) <> 1 THEN RAISE EXCEPTION 'NODE_DUPLICATED'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.themes WHERE id=anchored_theme AND canvas_x=1600) OR NOT EXISTS(SELECT 1 FROM public.mind_nodes WHERE id=anchored_node AND canvas_x=1600) OR NOT EXISTS(SELECT 1 FROM public.mind_nodes WHERE id=next_id::text||':node:0' AND theme_id=anchored_theme) THEN RAISE EXCEPTION 'REPLANNED_COORDINATES_NOT_PERSISTED'; END IF;
END;
$$;
ROLLBACK;

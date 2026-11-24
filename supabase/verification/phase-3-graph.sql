-- Synthetic rows only; every helper and row is rolled back.
BEGIN;
CREATE FUNCTION pg_temp.graph_test_operation(uid text, point_count integer) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE oid uuid := gen_random_uuid(); op public.note_operations;
BEGIN
  op := public.phase_3_accept_note(uid, oid, 'graph verification ' || oid::text);
  UPDATE public.notes SET title = 'organized', cleaned_original = 'organized text', key_points = (
    SELECT jsonb_agg(jsonb_build_object('id', oid::text || ':kp:' || i, 'summary', 'point ' || i, 'detail', 'detail ' || i) ORDER BY i)
    FROM generate_series(0, point_count - 1) i) WHERE user_id = uid AND id = op.note_id;
  UPDATE public.note_operations SET stage = 'organized' WHERE user_id = uid AND operation_id = oid;
  RETURN oid;
END;
$$;
CREATE FUNCTION pg_temp.graph_test_plan(oid uuid, snapshot jsonb, target_theme text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('hasCluster', false, 'themes', '[]'::jsonb, 'nodes', (
    SELECT jsonb_agg(jsonb_build_object('id', oid::text || ':node:' || (ordinality - 1), 'noteId', snapshot ->> 'noteId',
      'sourceItemId', p ->> 'id', 'label', p ->> 'summary', 'detail', p ->> 'detail', 'themeId', target_theme,
      'x', 1000 + ordinality * 300, 'y', 1000, 'isNew', true) ORDER BY ordinality)
    FROM jsonb_array_elements(snapshot -> 'keyPoints') WITH ORDINALITY points(p, ordinality)));
$$;
CREATE FUNCTION pg_temp.graph_test_commit(uid text, oid uuid, claim jsonb, plan jsonb) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  IF NOT public.phase_3_cache_graph(uid, oid, (claim ->> 'leaseToken')::uuid, (claim ->> 'version')::bigint, 'plan',
    jsonb_build_object('phase', claim ->> 'phase', 'graphVersion', claim -> 'graphVersion', 'plan', plan)) THEN RAISE EXCEPTION 'CACHE_PLAN_FAILED'; END IF;
  RETURN public.phase_3_commit_graph(uid, oid, (claim ->> 'leaseToken')::uuid, (claim ->> 'version')::bigint);
END;
$$;
DO $$
DECLARE
  uid text := gen_random_uuid()::text; oid uuid; claim jsonb; other_claim jsonb; plan jsonb;
  created_theme_id text; initial_nodes bigint;
BEGIN
  -- First related pair creates a theme and nodes in the same transaction.
  oid := pg_temp.graph_test_operation(uid, 2);
  claim := public.phase_3_claim_graph(uid, oid);
  IF claim ->> 'claimed' <> 'true' OR claim -> 'attempt' = 'null'::jsonb THEN RAISE EXCEPTION 'FIRST_CLUSTER_NOT_CLAIMED'; END IF;
  IF public.phase_3_claim_graph(uid, oid) ->> 'claimed' <> 'false' THEN RAISE EXCEPTION 'DUPLICATE_CLAIM'; END IF;
  created_theme_id := claim -> 'attempt' ->> 'id' || ':theme:0';
  plan := pg_temp.graph_test_plan(oid, claim -> 'snapshot', created_theme_id) || jsonb_build_object('hasCluster', true,
    'themes', jsonb_build_array(jsonb_build_object('id', created_theme_id, 'title', 'new theme', 'semanticSummary', 'semantic', 'colorKey', 'sprout', 'x', 0, 'y', 0)));
  IF NOT pg_temp.graph_test_commit(uid, oid, claim, plan) THEN RAISE EXCEPTION 'FIRST_COMMIT_FAILED'; END IF;
  IF public.phase_3_commit_graph(uid, oid, (claim ->> 'leaseToken')::uuid, (claim ->> 'version')::bigint) THEN RAISE EXCEPTION 'DUPLICATE_COMMIT'; END IF;
  IF (SELECT count(*) FROM public.mind_nodes WHERE user_id = uid AND theme_id = created_theme_id) <> 2 THEN RAISE EXCEPTION 'FIRST_NODE_COUNT'; END IF;
  IF (SELECT count(*) FROM public.activity_events WHERE user_id = uid AND event_name = 'mindmap_node_auto_added') <> 2 THEN RAISE EXCEPTION 'NODE_EVENT_DUPLICATE'; END IF;
  IF (SELECT count(*) FROM public.activity_events WHERE user_id = uid AND event_name = 'theme_auto_created') <> 1 THEN RAISE EXCEPTION 'THEME_EVENT_DUPLICATE'; END IF;
  PERFORM public.phase_3_cleanup_graph(uid, oid);
  IF EXISTS (SELECT 1 FROM public.scatter_cluster_attempts WHERE user_id = uid AND operation_id = oid AND candidate_snapshot IS NOT NULL) THEN RAISE EXCEPTION 'DETAIL_COMPACTION_FAILED'; END IF;
  -- Four new scatters below the existing-theme threshold must not analyze.
  oid := pg_temp.graph_test_operation(uid, 4); claim := public.phase_3_claim_graph(uid, oid);
  IF claim -> 'attempt' <> 'null'::jsonb THEN RAISE EXCEPTION 'UNEXPECTED_INITIAL_CLUSTER'; END IF;
  IF NOT pg_temp.graph_test_commit(uid, oid, claim, pg_temp.graph_test_plan(oid, claim -> 'snapshot', NULL)) THEN RAISE EXCEPTION 'SCATTER_COMMIT_FAILED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.note_operations WHERE user_id = uid AND operation_id = oid AND stage = 'completed') THEN RAISE EXCEPTION 'FOUR_TRIGGERED'; END IF;
  -- The fifth scatter is saved before the independent follow-up attempt starts.
  oid := pg_temp.graph_test_operation(uid, 1); claim := public.phase_3_claim_graph(uid, oid);
  IF NOT pg_temp.graph_test_commit(uid, oid, claim, pg_temp.graph_test_plan(oid, claim -> 'snapshot', NULL)) THEN RAISE EXCEPTION 'FIFTH_NODE_FAILED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.note_operations WHERE user_id = uid AND operation_id = oid AND stage = 'nodes_saved') THEN RAISE EXCEPTION 'FIVE_NOT_TRIGGERED'; END IF;
  SELECT count(*) INTO initial_nodes FROM public.mind_nodes WHERE user_id = uid;
  claim := public.phase_3_claim_graph(uid, oid);
  IF claim ->> 'phase' <> 'cluster' OR claim -> 'attempt' = 'null'::jsonb THEN RAISE EXCEPTION 'FOLLOWUP_NOT_CLAIMED'; END IF;
  IF claim -> 'attempt' ->> 'previousErrorCode' IS NOT NULL THEN RAISE EXCEPTION 'UNEXPECTED_FIRST_FEEDBACK'; END IF;
  IF NOT public.phase_3_fail_graph(uid, oid, (claim ->> 'leaseToken')::uuid, (claim ->> 'version')::bigint,
    'GRAPH_CLUSTER_VALIDATION:group_too_small') THEN RAISE EXCEPTION 'CLUSTER_FAILURE_NOT_SAVED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.note_operations WHERE user_id = uid AND operation_id = oid
    AND error_code = 'GRAPH_INVALID_RESPONSE') THEN RAISE EXCEPTION 'PUBLIC_FAILURE_CODE_CHANGED'; END IF;
  IF (SELECT count(*) FROM public.mind_nodes WHERE user_id = uid) <> initial_nodes THEN RAISE EXCEPTION 'FOLLOWUP_ROLLED_BACK_NODES'; END IF;
  UPDATE public.note_operations SET next_retry_at = clock_timestamp() - interval '1 second' WHERE user_id = uid AND operation_id = oid;
  other_claim := public.phase_3_claim_graph(uid, oid);
  IF other_claim -> 'attempt' ->> 'previousErrorCode' IS DISTINCT FROM 'GRAPH_CLUSTER_VALIDATION:group_too_small'
    OR other_claim -> 'attempt' -> 'captured' IS DISTINCT FROM claim -> 'attempt' -> 'captured'
    OR other_claim -> 'attempt' ->> 'result' IS NOT NULL THEN RAISE EXCEPTION 'AUTOMATIC_RETRY_FEEDBACK_MISSING'; END IF;
  IF public.phase_3_commit_graph(uid, oid, (claim ->> 'leaseToken')::uuid, (claim ->> 'version')::bigint) THEN RAISE EXCEPTION 'STALE_TOKEN_ACCEPTED'; END IF;
  IF NOT public.phase_3_fail_graph(uid, oid, (other_claim ->> 'leaseToken')::uuid, (other_claim ->> 'version')::bigint,
    'GRAPH_CLUSTER_VALIDATION:duplicate_candidate_id') THEN RAISE EXCEPTION 'SECOND_CLUSTER_FAILURE_NOT_SAVED'; END IF;
  IF public.phase_3_retry_operation(uid, oid, (SELECT version FROM public.note_operations WHERE user_id = uid AND operation_id = oid))
    ->> 'status' IS DISTINCT FROM 'ready' THEN RAISE EXCEPTION 'MANUAL_RETRY_NOT_READY'; END IF;
  other_claim := public.phase_3_claim_graph(uid, oid);
  IF other_claim -> 'attempt' ->> 'previousErrorCode' IS DISTINCT FROM 'GRAPH_CLUSTER_VALIDATION:duplicate_candidate_id'
    OR other_claim -> 'attempt' ->> 'id' IS DISTINCT FROM claim -> 'attempt' ->> 'id' THEN RAISE EXCEPTION 'MANUAL_RETRY_FEEDBACK_STALE'; END IF;
  plan := jsonb_build_object('hasCluster', true, 'themes', '[]'::jsonb, 'nodes', '[]'::jsonb);
  IF NOT pg_temp.graph_test_commit(uid, oid, other_claim, plan) THEN RAISE EXCEPTION 'NO_GROUP_COMPLETION_FAILED'; END IF;
  IF public.phase_3_claim_graph(uid, oid) ->> 'claimed' <> 'false' THEN RAISE EXCEPTION 'REFRESH_RETRIGGERED'; END IF;
END;
$$;
DO $$
DECLARE
  uid text := gen_random_uuid()::text; oid uuid; old_oid uuid; claim jsonb; plan jsonb; old_note text; old_node jsonb; new_theme text;
BEGIN
  -- An old scatter disappears after analysis; the surviving new point must not make a singleton theme.
  old_oid := pg_temp.graph_test_operation(uid, 1);
  SELECT note_id INTO old_note FROM public.note_operations WHERE user_id = uid AND operation_id = old_oid;
  INSERT INTO public.mind_nodes(id, user_id, note_id, item_id, source_item_id, source_type, label, detail, theme_id, canvas_x, canvas_y)
    VALUES ('old:' || old_oid::text, uid, old_note, old_oid::text || ':kp:0', old_oid::text || ':kp:0', 'note_key_point', 'point 0', 'detail 0', NULL, 0, 0);
  oid := pg_temp.graph_test_operation(uid, 1); claim := public.phase_3_claim_graph(uid, oid);
  new_theme := claim -> 'attempt' ->> 'id' || ':theme:0';
  old_node := jsonb_build_object('id', 'old:' || old_oid::text, 'noteId', old_note, 'sourceItemId', old_oid::text || ':kp:0',
    'label', 'point 0', 'detail', 'detail 0', 'themeId', new_theme, 'x', -180, 'y', 0, 'isNew', false);
  plan := pg_temp.graph_test_plan(oid, claim -> 'snapshot', new_theme);
  plan := plan || jsonb_build_object('hasCluster', true, 'nodes', (plan -> 'nodes') || jsonb_build_array(old_node),
    'themes', jsonb_build_array(jsonb_build_object('id', new_theme, 'title', 'should not exist', 'semanticSummary', 'semantic', 'colorKey', 'breeze', 'x', 0, 'y', 0)));
  DELETE FROM public.mind_nodes WHERE user_id = uid AND id = 'old:' || old_oid::text;
  IF NOT pg_temp.graph_test_commit(uid, oid, claim, plan) THEN RAISE EXCEPTION 'INVALIDATED_GROUP_COMMIT_FAILED'; END IF;
  IF EXISTS (SELECT 1 FROM public.themes WHERE user_id = uid) THEN RAISE EXCEPTION 'SINGLETON_THEME_CREATED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.mind_nodes WHERE user_id = uid AND note_id = claim -> 'snapshot' ->> 'noteId' AND theme_id IS NULL) THEN RAISE EXCEPTION 'NEW_POINT_NOT_RETAINED'; END IF;
END;
$$;
-- Recovery edges: cleanup retry, expired leases and new input during analysis.
DO $$
DECLARE uid text := gen_random_uuid()::text; oid uuid; next_oid uuid; claim jsonb; renewed jsonb; plan jsonb; v bigint;
BEGIN
  oid := pg_temp.graph_test_operation(uid, 2);
  claim := public.phase_3_claim_graph(uid, oid);
  PERFORM public.phase_3_cleanup_graph(uid, oid);
  IF NOT EXISTS (SELECT 1 FROM public.note_operations WHERE user_id=uid AND operation_id=oid AND graph_snapshot IS NOT NULL) THEN RAISE EXCEPTION 'UNFINISHED_RECOVERY_DATA_CLEARED'; END IF;
  UPDATE public.note_operations SET lease_until=clock_timestamp()-interval '1 second' WHERE user_id=uid AND operation_id=oid;
  UPDATE public.scatter_cluster_checkpoints SET graph_lease_until=clock_timestamp()-interval '1 second',lease_until=clock_timestamp()-interval '1 second' WHERE user_id=uid;
  UPDATE public.scatter_cluster_attempts SET lease_until=clock_timestamp()-interval '1 second' WHERE user_id=uid AND operation_id=oid;
  renewed := public.phase_3_claim_graph(uid, oid);
  IF renewed ->> 'claimed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'EXPIRED_GRAPH_NOT_RECLAIMED'; END IF;
  IF public.phase_3_commit_graph(uid, oid, (claim->>'leaseToken')::uuid,(claim->>'version')::bigint) THEN RAISE EXCEPTION 'EXPIRED_GRAPH_COMMITTED'; END IF;
  next_oid := pg_temp.graph_test_operation(uid, 1);
  IF public.phase_3_claim_graph(uid,next_oid)->>'claimed' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'ACTIVE_USER_LEASE_BYPASSED'; END IF;
  plan := pg_temp.graph_test_plan(oid,renewed->'snapshot',NULL) || '{"hasCluster":true}'::jsonb;
  IF NOT pg_temp.graph_test_commit(uid,oid,renewed,plan) THEN RAISE EXCEPTION 'RECLAIM_COMMIT_FAILED'; END IF;
  SELECT version INTO v FROM public.note_operations WHERE user_id=uid AND operation_id=oid;
  PERFORM public.phase_3_cleanup_graph(uid,oid);
  PERFORM public.phase_3_cleanup_graph(uid,oid);
  IF (SELECT version FROM public.note_operations WHERE user_id=uid AND operation_id=oid) <> v THEN RAISE EXCEPTION 'CLEANUP_CHANGED_IDEMPOTENCY_VERSION'; END IF;
  IF public.phase_3_commit_graph(uid,oid,(renewed->>'leaseToken')::uuid,(renewed->>'version')::bigint) THEN RAISE EXCEPTION 'POST_CLEANUP_OLD_COMMIT'; END IF;
  renewed := public.phase_3_claim_graph(uid,next_oid);
  IF renewed->>'claimed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'NEW_INPUT_LOST_AFTER_ANALYSIS'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.scatter_cluster_checkpoints WHERE user_id=uid AND eligible_input_version>last_completed_input_version) THEN RAISE EXCEPTION 'NEW_INPUT_WATERMARK_SWALLOWED'; END IF;
END;
$$;
-- Editing an existing note invalidates an in-flight plan, without triggering a new batch.
DO $$
DECLARE uid text := gen_random_uuid()::text; oid uuid; next_oid uuid; claim jsonb; plan jsonb; theme_id text; note_id_value text; edit jsonb; eligible bigint;
BEGIN
  oid := pg_temp.graph_test_operation(uid,2); claim := public.phase_3_claim_graph(uid,oid);
  theme_id := claim->'attempt'->>'id' || ':theme:0';
  plan := pg_temp.graph_test_plan(oid,claim->'snapshot',theme_id) || jsonb_build_object('hasCluster',true,'themes',jsonb_build_array(jsonb_build_object('id',theme_id,'title','theme','semanticSummary','semantic','colorKey','sprout','x',0,'y',0)));
  IF NOT pg_temp.graph_test_commit(uid,oid,claim,plan) THEN RAISE EXCEPTION 'EDIT_FIXTURE_FAILED'; END IF;
  SELECT note_id INTO note_id_value FROM public.note_operations WHERE user_id=uid AND operation_id=oid;
  next_oid := pg_temp.graph_test_operation(uid,1); claim := public.phase_3_claim_graph(uid,next_oid);
  plan := pg_temp.graph_test_plan(next_oid,claim->'snapshot',theme_id);
  IF NOT public.phase_3_cache_graph(uid,next_oid,(claim->>'leaseToken')::uuid,(claim->>'version')::bigint,'plan',jsonb_build_object('phase',claim->>'phase','graphVersion',claim->'graphVersion','plan',plan)) THEN RAISE EXCEPTION 'EDIT_PENDING_PLAN_CACHE'; END IF;
  SELECT eligible_input_version INTO eligible FROM public.scatter_cluster_checkpoints WHERE user_id=uid;
  SELECT jsonb_build_object('title',title,'keyPoints',jsonb_set(key_points,'{0,summary}','"user edited"'::jsonb),'emotionInsight',NULL) INTO edit FROM public.notes WHERE user_id=uid AND id=note_id_value;
  IF public.phase_3_edit_note(uid,note_id_value,0,edit)->>'status' IS DISTINCT FROM 'saved' THEN RAISE EXCEPTION 'INFLIGHT_EDIT_REJECTED'; END IF;
  IF public.phase_3_commit_graph(uid,next_oid,(claim->>'leaseToken')::uuid,(claim->>'version')::bigint) THEN RAISE EXCEPTION 'STALE_PRE_EDIT_PLAN_ACCEPTED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.mind_nodes WHERE user_id=uid AND note_id=note_id_value AND source_item_id=oid::text||':kp:0' AND label='user edited') THEN RAISE EXCEPTION 'EDIT_OVERWRITTEN'; END IF;
  IF (SELECT eligible_input_version FROM public.scatter_cluster_checkpoints WHERE user_id=uid) <> eligible THEN RAISE EXCEPTION 'EDIT_TRIGGERED_CLUSTER_INPUT'; END IF;
END;
$$;
DO $$
DECLARE uid text := gen_random_uuid()::text; oid uuid; claim jsonb; plan jsonb; t1 text; t2 text;
BEGIN
  oid := pg_temp.graph_test_operation(uid,4); claim := public.phase_3_claim_graph(uid,oid);
  t1 := claim->'attempt'->>'id'||':theme:0'; t2 := claim->'attempt'->>'id'||':theme:1';
  plan := pg_temp.graph_test_plan(oid,claim->'snapshot',t1);
  plan := plan || jsonb_build_object('hasCluster',true,'nodes',(SELECT jsonb_agg(CASE WHEN (n->>'sourceItemId') IN (oid::text||':kp:2',oid::text||':kp:3') THEN jsonb_set(n,'{themeId}',to_jsonb(t2)) ELSE n END) FROM jsonb_array_elements(plan->'nodes') n),
    'themes',jsonb_build_array(jsonb_build_object('id',t1,'title','first','semanticSummary','first','colorKey','sprout','x',0,'y',0),jsonb_build_object('id',t2,'title','second','semanticSummary','second','colorKey','breeze','x',1000,'y',0)));
  IF NOT pg_temp.graph_test_commit(uid,oid,claim,plan) THEN RAISE EXCEPTION 'MULTIGROUP_COMMIT_FAILED'; END IF;
  IF (SELECT count(*) FROM public.themes WHERE user_id=uid) <> 2 OR EXISTS (SELECT theme_id FROM public.mind_nodes WHERE user_id=uid GROUP BY theme_id HAVING count(*)<>2) THEN RAISE EXCEPTION 'MULTIGROUP_MEMBERS_WRONG'; END IF;
  oid := pg_temp.graph_test_operation(uid,6); claim := public.phase_3_claim_graph(uid,oid);
  IF NOT pg_temp.graph_test_commit(uid,oid,claim,pg_temp.graph_test_plan(oid,claim->'snapshot',NULL)) THEN RAISE EXCEPTION 'SIX_SCATTERS_FAILED'; END IF;
  claim := public.phase_3_claim_graph(uid,oid);
  IF NOT pg_temp.graph_test_commit(uid,oid,claim,'{"hasCluster":true,"themes":[],"nodes":[]}'::jsonb) THEN RAISE EXCEPTION 'SIX_UNGROUPED_FAILED'; END IF;
  IF public.phase_3_claim_graph(uid,oid)->>'claimed' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'SIX_LOOPED_WITHOUT_INPUT'; END IF;
  oid := pg_temp.graph_test_operation(uid,1); claim := public.phase_3_claim_graph(uid,oid);
  IF NOT pg_temp.graph_test_commit(uid,oid,claim,pg_temp.graph_test_plan(oid,claim->'snapshot',NULL)) THEN RAISE EXCEPTION 'SEVENTH_SCATTER_FAILED'; END IF;
  claim := public.phase_3_claim_graph(uid,oid);
  IF claim->>'phase' IS DISTINCT FROM 'cluster' OR claim->>'claimed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'ONE_NEW_SCATTER_NOT_RETRIGGERED'; END IF;
END;
$$;
-- A failure after an earlier node insertion must roll the entire result back.
DO $$
DECLARE uid text := gen_random_uuid()::text; oid uuid; claim jsonb; plan jsonb;
BEGIN
  oid := pg_temp.graph_test_operation(uid,2); claim := public.phase_3_claim_graph(uid,oid);
  plan := pg_temp.graph_test_plan(oid,claim->'snapshot',NULL) || '{"hasCluster":true}'::jsonb;
  plan := jsonb_set(plan,'{nodes,1,sourceItemId}','"foreign-point"'::jsonb);
  IF NOT public.phase_3_cache_graph(uid,oid,(claim->>'leaseToken')::uuid,(claim->>'version')::bigint,'plan',jsonb_build_object('phase',claim->>'phase','graphVersion',claim->'graphVersion','plan',plan)) THEN RAISE EXCEPTION 'ROLLBACK_FIXTURE_FAILED'; END IF;
  BEGIN
    PERFORM public.phase_3_commit_graph(uid,oid,(claim->>'leaseToken')::uuid,(claim->>'version')::bigint);
    RAISE EXCEPTION 'INVALID_PLAN_ACCEPTED';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'INVALID_NODE_SOURCE' THEN RAISE; END IF;
  END;
  IF EXISTS (SELECT 1 FROM public.mind_nodes WHERE user_id=uid) OR EXISTS (SELECT 1 FROM public.activity_events WHERE user_id=uid) THEN RAISE EXCEPTION 'PARTIAL_RESULT_SURVIVED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.notes WHERE user_id=uid AND cleaned_original='organized text') THEN RAISE EXCEPTION 'ORGANIZED_NOTE_LOST'; END IF;
END;
$$;
ROLLBACK;

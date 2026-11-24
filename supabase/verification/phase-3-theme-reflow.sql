BEGIN;
DO $$
DECLARE uid text:=gen_random_uuid()::text; prior_id uuid:=gen_random_uuid(); next_id uuid:=gen_random_uuid();
  prior public.note_operations; next_op public.note_operations; claim jsonb; plan jsonb;
  a text:='theme:a:'||uid; b text:='theme:b:'||uid; old_node text:='old:'||uid;
BEGIN
  prior:=public.phase_3_accept_note(uid,prior_id,'existing');
  UPDATE public.notes SET key_points='[{"id":"old","summary":"old","detail":"old"}]'
    WHERE user_id=uid AND id=prior.note_id;
  UPDATE public.note_operations SET stage='completed' WHERE user_id=uid AND operation_id=prior_id;
  INSERT INTO public.themes(id,user_id,title,semantic_summary,title_source,color_key,canvas_x,canvas_y)
    VALUES(a,uid,'A','A','ai','sprout',0,0),(b,uid,'B','B','ai','breeze',600,0);
  INSERT INTO public.mind_nodes(id,user_id,note_id,item_id,source_item_id,source_type,label,detail,theme_id,canvas_x,canvas_y)
    VALUES(old_node,uid,prior.note_id,'old','old','note_key_point','old','old',b,600,0);
  next_op:=public.phase_3_accept_note(uid,next_id,'new');
  UPDATE public.notes SET title='new',cleaned_original='new',key_points='[{"id":"point","summary":"new","detail":"new"}]'
    WHERE user_id=uid AND id=next_op.note_id;
  UPDATE public.note_operations SET stage='organized' WHERE user_id=uid AND operation_id=next_id;
  claim:=public.phase_3_claim_graph(uid,next_id);
  plan:=jsonb_build_object('hasCluster',false,'themes','[]'::jsonb,
    'nodes',jsonb_build_array(jsonb_build_object('id',next_id::text||':node:0','noteId',next_op.note_id,
      'sourceItemId','point','label','new','detail','new','themeId',a,'x',180,'y',0,'isNew',true)),
    'relocations',jsonb_build_array(jsonb_build_object('id',b,'x',1600,'y',0)));
  IF NOT public.phase_3_cache_graph(uid,next_id,(claim->>'leaseToken')::uuid,(claim->>'version')::bigint,'plan',
    jsonb_build_object('phase','initial','graphVersion',claim->'graphVersion','plan',plan)) THEN RAISE EXCEPTION 'REFLOW_PLAN_NOT_CACHED'; END IF;
  IF NOT public.phase_3_commit_graph(uid,next_id,(claim->>'leaseToken')::uuid,(claim->>'version')::bigint) THEN RAISE EXCEPTION 'REFLOW_COMMIT_FAILED'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.themes WHERE id=b AND canvas_x=1600) OR
    NOT EXISTS(SELECT 1 FROM public.mind_nodes WHERE id=old_node AND canvas_x=1600 AND theme_id=b) OR
    NOT EXISTS(SELECT 1 FROM public.mind_nodes WHERE id=next_id::text||':node:0' AND theme_id=a AND canvas_x=180) THEN
      RAISE EXCEPTION 'REFLOW_COORDINATES_NOT_PERSISTED';
  END IF;
END;
$$;
ROLLBACK;

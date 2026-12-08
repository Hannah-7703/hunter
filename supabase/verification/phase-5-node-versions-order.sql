BEGIN;
SET LOCAL ROLE service_role;
DO $$
DECLARE uid text := gen_random_uuid()::text; other_user text := gen_random_uuid()::text;
  op public.note_operations; theme text := gen_random_uuid()::text; first_node text := gen_random_uuid()::text;
  second_node text := gen_random_uuid()::text; third_node text := gen_random_uuid()::text;
  result jsonb; before_x double precision; first_version bigint;
BEGIN
  op := public.phase_3_accept_note(uid,gen_random_uuid(),'synthetic input');
  UPDATE public.notes SET key_points = jsonb_build_array(
    jsonb_build_object('id','p1','summary','one','detail','one'),
    jsonb_build_object('id','p2','summary','two','detail','two'),
    jsonb_build_object('id','p3','summary','three','detail','three')) WHERE id = op.note_id;
  INSERT INTO public.themes(id,user_id,title,semantic_summary,title_source,color_key)
    VALUES(theme,uid,'theme','summary','ai','sprout');
  INSERT INTO public.mind_nodes(id,user_id,note_id,item_id,source_item_id,source_type,label,detail,theme_id,canvas_x,canvas_y)
    VALUES(first_node,uid,op.note_id,'p1','p1','note_key_point','one','one',theme,0,0),
      (second_node,uid,op.note_id,'p2','p2','note_key_point','two','two',theme,1,0),
      (third_node,uid,op.note_id,'p3','p3','note_key_point','three','three',NULL,2,0);
  SELECT canvas_x,node_version INTO before_x,first_version FROM public.mind_nodes WHERE id=first_node;
  IF first_version <> 1 THEN RAISE EXCEPTION 'NEW_NODE_VERSION'; END IF;
  result := public.phase_5_reorder_nodes(uid,theme,ARRAY[first_node,second_node],ARRAY[second_node,first_node]);
  IF result->>'status' <> 'saved' THEN RAISE EXCEPTION 'REORDER_FAILED'; END IF;
  IF (SELECT array_agg(id ORDER BY list_order) FROM public.mind_nodes WHERE user_id=uid AND theme_id=theme)
    IS DISTINCT FROM ARRAY[second_node,first_node] THEN RAISE EXCEPTION 'ORDER_NOT_SAVED'; END IF;
  IF (SELECT canvas_x FROM public.mind_nodes WHERE id=first_node) <> before_x
    OR (SELECT node_version FROM public.mind_nodes WHERE id=first_node) <> first_version THEN
    RAISE EXCEPTION 'REORDER_CHANGED_CANVAS_OR_VERSION';
  END IF;
  IF public.phase_5_reorder_nodes(uid,theme,ARRAY[first_node,second_node],ARRAY[second_node,first_node])->>'status' <> 'conflict'
    THEN RAISE EXCEPTION 'STALE_ORDER_ACCEPTED'; END IF;
  IF public.phase_5_reorder_nodes(other_user,theme,ARRAY[second_node,first_node],ARRAY[first_node,second_node])->>'status' <> 'conflict'
    THEN RAISE EXCEPTION 'FOREIGN_ORDER_ACCEPTED'; END IF;
  UPDATE public.mind_nodes SET canvas_x=123.1234567890123 WHERE id=first_node;
  SELECT node_version INTO first_version FROM public.mind_nodes WHERE id=first_node;
  result := public.phase_4_mutate_node(uid,first_node,jsonb_build_object('version',first_version::text),
    jsonb_build_object('themeId',theme,'canvasX',124.1234567890123,'canvasY',0),NULL);
  IF result->>'status' <> 'saved' THEN RAISE EXCEPTION 'HIGH_PRECISION_MOVE_FAILED'; END IF;
  IF public.phase_4_mutate_node(uid,first_node,jsonb_build_object('version',first_version::text),
    jsonb_build_object('themeId',theme,'canvasX',125,'canvasY',0),NULL)->>'status' <> 'conflict'
    THEN RAISE EXCEPTION 'STALE_VERSION_ACCEPTED'; END IF;
  SELECT node_version INTO first_version FROM public.mind_nodes WHERE id=first_node;
  UPDATE public.mind_nodes SET label='edited' WHERE id=first_node;
  IF (SELECT node_version FROM public.mind_nodes WHERE id=first_node) <> first_version+1
    THEN RAISE EXCEPTION 'CONTENT_VERSION_NOT_BUMPED'; END IF;
  result := public.phase_4_mutate_node(uid,third_node,'{"version":"1"}',
    jsonb_build_object('themeId',theme,'canvasX',2,'canvasY',0),NULL);
  IF result->>'status' <> 'saved' OR (SELECT list_order FROM public.mind_nodes WHERE id=third_node) <= 2
    THEN RAISE EXCEPTION 'MOVED_NODE_NOT_APPENDED'; END IF;
  SELECT node_version INTO first_version FROM public.mind_nodes WHERE id=first_node;
  result := public.phase_4_mutate_node(uid,first_node,jsonb_build_object('version',first_version::text),NULL,gen_random_uuid());
  IF result->>'deleted' <> 'true' THEN RAISE EXCEPTION 'DELETE_AFTER_REORDER_FAILED'; END IF;
  IF has_function_privilege('authenticated','public.phase_5_reorder_nodes(text,text,text[],text[])','EXECUTE')
    THEN RAISE EXCEPTION 'BROWSER_ORDER_WRITE_ACCESS'; END IF;
END;
$$;
ROLLBACK;

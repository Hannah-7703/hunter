-- Transactional contract verification for Local or Preview. It leaves no rows behind.
BEGIN;

DO $check$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'notes' AND column_name = 'emotion_insight') THEN RAISE EXCEPTION 'notes.emotion_insight missing'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'themes') THEN RAISE EXCEPTION 'themes missing'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'mind_nodes' AND column_name = 'source_item_id') THEN RAISE EXCEPTION 'mind_nodes.source_item_id missing'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'activity_events' AND column_name = 'properties') THEN RAISE EXCEPTION 'activity_events.properties missing'; END IF;
END $check$;

INSERT INTO public.notes (id, user_id, title, original, key_points, deep_thinking)
VALUES
  ('phase1-verify-note-a', 'phase1-verify-user-a', 'A', 'original A', '[{"id":"phase1-verify-kp-a","summary":"A","detail":"A"},{"id":"phase1-verify-kp-scatter","summary":"scatter","detail":"scatter"}]', '{"question":[],"breakdown":[],"expand":[]}'),
  ('phase1-verify-note-b', 'phase1-verify-user-b', 'B', 'original B', '[{"id":"phase1-verify-kp-b","summary":"B","detail":"B"}]', '{"question":[],"breakdown":[],"expand":[]}');

INSERT INTO public.themes (id, user_id, title, semantic_summary, title_source, color_key)
VALUES ('phase1-verify-theme-a', 'phase1-verify-user-a', 'Theme A', 'A', 'ai', 'breeze');

INSERT INTO public.mind_nodes (id, user_id, note_id, item_id, source_item_id, source_type, theme_id, label, detail)
VALUES
  ('phase1-verify-node-a', 'phase1-verify-user-a', 'phase1-verify-note-a', 'phase1-verify-kp-a', 'phase1-verify-kp-a', 'note_key_point', 'phase1-verify-theme-a', 'A', 'A'),
  ('phase1-verify-node-scatter', 'phase1-verify-user-a', 'phase1-verify-note-a', 'phase1-verify-kp-scatter', 'phase1-verify-kp-scatter', 'note_key_point', NULL, 'scatter', 'scatter');

DO $check$
BEGIN
  BEGIN
    INSERT INTO public.mind_nodes (id, user_id, note_id, item_id, source_item_id, source_type, label, detail)
    VALUES ('phase1-verify-node-duplicate', 'phase1-verify-user-a', 'phase1-verify-note-a', 'phase1-verify-kp-a', 'phase1-verify-kp-a', 'note_key_point', 'duplicate', 'duplicate');
    RAISE EXCEPTION 'duplicate source was accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.mind_nodes (id, user_id, note_id, item_id, source_item_id, source_type, label, detail)
    VALUES ('phase1-verify-node-cross-user', 'phase1-verify-user-b', 'phase1-verify-note-a', 'phase1-verify-kp-a', 'phase1-verify-kp-a', 'note_key_point', 'cross', 'cross');
    RAISE EXCEPTION 'cross-user note reference was accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  WHEN raise_exception THEN
    IF SQLERRM = 'cross-user note reference was accepted' THEN RAISE; END IF;
  END;
END $check$;

INSERT INTO public.activity_events (user_id, event_name, properties)
VALUES ('phase1-verify-user-a', 'mindmap_node_auto_added', '{"platform":"desktop","node_id":"phase1-verify-node-a","theme_id":"phase1-verify-theme-a","initial_state":"themed"}');

DO $check$
DECLARE visible_rows integer;
BEGIN
  BEGIN
    SET LOCAL ROLE authenticated;
    SELECT count(*) INTO visible_rows FROM public.notes;
    IF visible_rows <> 0 THEN RAISE EXCEPTION 'authenticated role read protected rows'; END IF;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    SET LOCAL ROLE authenticated;
    INSERT INTO public.themes (id, user_id, title, semantic_summary, title_source, color_key)
    VALUES ('phase1-verify-rls-write', 'phase1-verify-user-a', 'blocked', 'blocked', 'ai', 'breeze');
    RAISE EXCEPTION 'authenticated role created a protected row';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    SET LOCAL ROLE authenticated;
    UPDATE public.themes SET title = 'blocked' WHERE id = 'phase1-verify-theme-a';
    IF FOUND THEN RAISE EXCEPTION 'authenticated role updated a protected row'; END IF;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    SET LOCAL ROLE authenticated;
    DELETE FROM public.themes WHERE id = 'phase1-verify-theme-a';
    IF FOUND THEN RAISE EXCEPTION 'authenticated role deleted a protected row'; END IF;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $check$;

SELECT 'PHASE_1_DATABASE_CHECKS_PASSED' AS result;
ROLLBACK;

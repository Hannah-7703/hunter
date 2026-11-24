-- Phase 1 compatibility rollback. It preserves all data and restores legacy event writes.
-- New columns/tables deliberately remain: Phase 1 rollback must not destroy user data.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.activity_events WHERE event_name IN (
    'ai_result_completed', 'ai_result_feedback', 'mindmap_node_auto_added',
    'mindmap_node_content_edited', 'mindmap_node_theme_changed', 'mindmap_node_deleted',
    'theme_auto_created', 'theme_renamed'
  )) THEN
    RAISE EXCEPTION 'Cannot restore the legacy activity_events contract while Phase 1 events exist.';
  END IF;
END $$;

ALTER TABLE public.activity_events DROP CONSTRAINT IF EXISTS activity_events_phase_1_properties_check;
ALTER TABLE public.activity_events DROP CONSTRAINT IF EXISTS activity_events_phase_1_event_name_check;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'activity_events_event_name_check') THEN
    ALTER TABLE public.activity_events ADD CONSTRAINT activity_events_event_name_check
      CHECK (event_name IN ('mindmap_viewed', 'mindmap_node_opened')) NOT VALID;
  END IF;
END $$;

DROP TRIGGER IF EXISTS mind_nodes_phase_1_validate_source ON public.mind_nodes;
DROP TRIGGER IF EXISTS mind_nodes_phase_1_set_updated_at ON public.mind_nodes;
DROP TRIGGER IF EXISTS themes_phase_1_set_updated_at ON public.themes;
DROP FUNCTION IF EXISTS public.phase_1_validate_mind_node_source();
DROP FUNCTION IF EXISTS public.phase_1_set_updated_at();
DROP FUNCTION IF EXISTS public.phase_1_valid_activity_event_properties(text, jsonb);
ALTER TABLE public.mind_nodes DROP CONSTRAINT IF EXISTS mind_nodes_note_same_user_fkey;
ALTER TABLE public.mind_nodes DROP CONSTRAINT IF EXISTS mind_nodes_theme_same_user_fkey;
ALTER TABLE public.mind_nodes DROP CONSTRAINT IF EXISTS mind_nodes_source_contract_check;
ALTER TABLE public.notes DROP CONSTRAINT IF EXISTS notes_emotion_insight_shape_check;
DROP INDEX IF EXISTS public.mind_nodes_one_active_source_per_user_idx;
DROP INDEX IF EXISTS public.idx_mind_nodes_user_theme;
DROP INDEX IF EXISTS public.idx_mind_nodes_user_note;

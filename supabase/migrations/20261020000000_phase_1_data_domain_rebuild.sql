-- Phase 1: additive data-domain contract. Legacy columns and rows remain intact.

ALTER TABLE public.notes
  ADD COLUMN IF NOT EXISTS emotion_insight jsonb;

-- Preserve the legacy document while projecting the existing “看见自己” value.
UPDATE public.notes
SET emotion_insight = deep_thinking -> 'emotionInsight'
WHERE emotion_insight IS NULL
  AND jsonb_typeof(deep_thinking -> 'emotionInsight') = 'object'
  AND (deep_thinking -> 'emotionInsight') ?& ARRAY['id', 'present', 'valence', 'summary', 'detail']
  AND jsonb_typeof(deep_thinking -> 'emotionInsight' -> 'id') = 'string'
  AND jsonb_typeof(deep_thinking -> 'emotionInsight' -> 'present') = 'boolean'
  AND jsonb_typeof(deep_thinking -> 'emotionInsight' -> 'valence') = 'string'
  AND jsonb_typeof(deep_thinking -> 'emotionInsight' -> 'summary') = 'string'
  AND jsonb_typeof(deep_thinking -> 'emotionInsight' -> 'detail') = 'string';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notes_emotion_insight_shape_check') THEN
    ALTER TABLE public.notes ADD CONSTRAINT notes_emotion_insight_shape_check CHECK (
      emotion_insight IS NULL OR (
        jsonb_typeof(emotion_insight) = 'object'
        AND emotion_insight ?& ARRAY['id', 'present', 'valence', 'summary', 'detail']
        AND jsonb_typeof(emotion_insight -> 'id') = 'string'
        AND jsonb_typeof(emotion_insight -> 'present') = 'boolean'
        AND emotion_insight ->> 'valence' IN ('positive', 'negative', 'neutral')
        AND jsonb_typeof(emotion_insight -> 'summary') = 'string'
        AND jsonb_typeof(emotion_insight -> 'detail') = 'string'
      )
    ) NOT VALID;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.themes (
  id text PRIMARY KEY,
  user_id text NOT NULL,
  title text NOT NULL,
  semantic_summary text NOT NULL DEFAULT '',
  title_source text NOT NULL DEFAULT 'ai' CHECK (title_source IN ('ai', 'user')),
  color_key text NOT NULL CHECK (color_key IN ('sprout', 'breeze', 'ember', 'cocoa', 'citrus', 'violet', 'tide', 'mocha')),
  canvas_x double precision NOT NULL DEFAULT 0,
  canvas_y double precision NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT themes_user_id_id_unique UNIQUE (user_id, id)
);

CREATE INDEX IF NOT EXISTS idx_themes_user_updated_at ON public.themes (user_id, updated_at DESC);

ALTER TABLE public.mind_nodes
  ADD COLUMN IF NOT EXISTS source_item_id text,
  ADD COLUMN IF NOT EXISTS source_type text,
  ADD COLUMN IF NOT EXISTS theme_id text,
  ADD COLUMN IF NOT EXISTS canvas_x double precision NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS canvas_y double precision NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS created_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz;

UPDATE public.mind_nodes
SET created_at = COALESCE(created_at, date),
    updated_at = COALESCE(updated_at, date)
WHERE created_at IS NULL OR updated_at IS NULL;

ALTER TABLE public.mind_nodes
  ALTER COLUMN created_at SET DEFAULT now(),
  ALTER COLUMN updated_at SET DEFAULT now(),
  ALTER COLUMN created_at SET NOT NULL,
  ALTER COLUMN updated_at SET NOT NULL,
  ALTER COLUMN detail SET DEFAULT '';

UPDATE public.mind_nodes SET detail = '' WHERE detail IS NULL;
ALTER TABLE public.mind_nodes ALTER COLUMN detail SET NOT NULL;

-- Migrate only the newest valid legacy representation of each core point. Other
-- legacy rows remain untouched so no user data is deleted to satisfy uniqueness.
WITH candidates AS (
  SELECT mn.id,
         row_number() OVER (
           PARTITION BY mn.user_id, mn.item_id
           ORDER BY mn.date DESC, mn.id DESC
         ) AS rank_in_source
  FROM public.mind_nodes mn
  JOIN public.notes n ON n.id = mn.note_id AND n.user_id = mn.user_id
  CROSS JOIN LATERAL jsonb_array_elements(n.key_points) AS key_point
  WHERE key_point ->> 'id' = mn.item_id
)
UPDATE public.mind_nodes mn
SET source_item_id = mn.item_id,
    source_type = 'note_key_point'
FROM candidates c
WHERE mn.id = c.id
  AND c.rank_in_source = 1
  AND mn.source_item_id IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mind_nodes_source_contract_check') THEN
    ALTER TABLE public.mind_nodes ADD CONSTRAINT mind_nodes_source_contract_check CHECK (
      (source_item_id IS NULL AND source_type IS NULL)
      OR (source_item_id IS NOT NULL AND source_type = 'note_key_point' AND note_id IS NOT NULL)
    ) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notes_user_id_id_unique') THEN
    ALTER TABLE public.notes ADD CONSTRAINT notes_user_id_id_unique UNIQUE (user_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mind_nodes_note_same_user_fkey') THEN
    ALTER TABLE public.mind_nodes ADD CONSTRAINT mind_nodes_note_same_user_fkey
      FOREIGN KEY (user_id, note_id) REFERENCES public.notes(user_id, id)
      ON DELETE RESTRICT NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mind_nodes_theme_same_user_fkey') THEN
    ALTER TABLE public.mind_nodes ADD CONSTRAINT mind_nodes_theme_same_user_fkey
      FOREIGN KEY (user_id, theme_id) REFERENCES public.themes(user_id, id)
      ON DELETE RESTRICT NOT VALID;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS mind_nodes_one_active_source_per_user_idx
  ON public.mind_nodes (user_id, source_item_id)
  WHERE source_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_mind_nodes_user_theme ON public.mind_nodes (user_id, theme_id);
CREATE INDEX IF NOT EXISTS idx_mind_nodes_user_note ON public.mind_nodes (user_id, note_id);

CREATE OR REPLACE FUNCTION public.phase_1_validate_mind_node_source()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- Null is reserved for retained legacy rows. Every Phase 1 node must map to a key point.
  IF NEW.source_item_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.notes n
    CROSS JOIN LATERAL jsonb_array_elements(n.key_points) AS key_point
    WHERE n.id = NEW.note_id
      AND n.user_id = NEW.user_id
      AND key_point ->> 'id' = NEW.source_item_id
  ) THEN
    RAISE EXCEPTION 'mind_nodes.source_item_id must reference notes.key_points[].id for the same user';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.phase_1_set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'mind_nodes_phase_1_validate_source') THEN
    CREATE TRIGGER mind_nodes_phase_1_validate_source
      BEFORE INSERT OR UPDATE OF user_id, note_id, source_item_id, source_type ON public.mind_nodes
      FOR EACH ROW EXECUTE FUNCTION public.phase_1_validate_mind_node_source();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'themes_phase_1_set_updated_at') THEN
    CREATE TRIGGER themes_phase_1_set_updated_at
      BEFORE UPDATE ON public.themes
      FOR EACH ROW EXECUTE FUNCTION public.phase_1_set_updated_at();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'mind_nodes_phase_1_set_updated_at') THEN
    CREATE TRIGGER mind_nodes_phase_1_set_updated_at
      BEFORE UPDATE ON public.mind_nodes
      FOR EACH ROW EXECUTE FUNCTION public.phase_1_set_updated_at();
  END IF;
END $$;

ALTER TABLE public.activity_events
  ADD COLUMN IF NOT EXISTS properties jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $$
DECLARE old_constraint text;
BEGIN
  FOR old_constraint IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.activity_events'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%event_name%'
  LOOP
    EXECUTE format('ALTER TABLE public.activity_events DROP CONSTRAINT %I', old_constraint);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'activity_events_phase_1_event_name_check') THEN
    ALTER TABLE public.activity_events ADD CONSTRAINT activity_events_phase_1_event_name_check CHECK (
      event_name IN (
        'ai_result_completed', 'ai_result_feedback', 'mindmap_node_auto_added',
        'mindmap_node_content_edited', 'mindmap_node_theme_changed', 'mindmap_node_deleted',
        'theme_auto_created', 'theme_renamed'
      )
    ) NOT VALID;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.phase_1_valid_activity_event_properties(event_name_input text, properties_input jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE key_name text;
BEGIN
  IF jsonb_typeof(properties_input) <> 'object'
     OR NOT (properties_input ? 'platform')
     OR properties_input ->> 'platform' NOT IN ('desktop', 'mobile') THEN
    RETURN false;
  END IF;
  FOR key_name IN SELECT jsonb_object_keys(properties_input) LOOP
    IF key_name NOT IN ('platform', 'result_id', 'rating', 'node_id', 'theme_id', 'from_theme_id', 'to_theme_id', 'initial_state', 'edited_fields', 'change_type', 'source', 'node_count', 'position_bucket') THEN
      RETURN false;
    END IF;
  END LOOP;
  CASE event_name_input
    WHEN 'ai_result_completed' THEN RETURN properties_input ? 'result_id';
    WHEN 'ai_result_feedback' THEN RETURN properties_input ? 'result_id' AND properties_input ->> 'rating' IN ('accurate', 'partly_accurate', 'inaccurate');
    WHEN 'mindmap_node_auto_added' THEN RETURN properties_input ?& ARRAY['node_id', 'theme_id', 'initial_state'] AND properties_input ->> 'initial_state' IN ('themed', 'scatter');
    WHEN 'mindmap_node_content_edited' THEN RETURN properties_input ?& ARRAY['node_id', 'theme_id', 'edited_fields'] AND properties_input ->> 'edited_fields' IN ('summary', 'detail', 'both');
    WHEN 'mindmap_node_theme_changed' THEN RETURN properties_input ?& ARRAY['node_id', 'from_theme_id', 'to_theme_id', 'change_type'] AND properties_input ->> 'change_type' IN ('theme_to_theme', 'to_scatter', 'scatter_to_theme');
    WHEN 'mindmap_node_deleted' THEN RETURN properties_input ?& ARRAY['node_id', 'theme_id'];
    WHEN 'theme_auto_created' THEN RETURN properties_input ?& ARRAY['theme_id', 'source', 'node_count'] AND properties_input ->> 'source' = 'scatter_cluster' AND jsonb_typeof(properties_input -> 'node_count') = 'number';
    WHEN 'theme_renamed' THEN RETURN properties_input ? 'theme_id';
    ELSE RETURN false;
  END CASE;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'activity_events_phase_1_properties_check') THEN
    ALTER TABLE public.activity_events ADD CONSTRAINT activity_events_phase_1_properties_check
      CHECK (public.phase_1_valid_activity_event_properties(event_name, properties)) NOT VALID;
  END IF;
END $$;

ALTER TABLE public.themes ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'themes' AND policyname = 'block_anon') THEN
    CREATE POLICY block_anon ON public.themes FOR ALL TO anon USING (false) WITH CHECK (false);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'themes' AND policyname = 'block_authenticated') THEN
    CREATE POLICY block_authenticated ON public.themes FOR ALL TO authenticated USING (false) WITH CHECK (false);
  END IF;
END $$;

GRANT ALL ON TABLE public.themes TO service_role;
GRANT ALL ON TABLE public.notes, public.mind_nodes, public.activity_events TO service_role;

COMMENT ON COLUMN public.notes.deep_thinking IS 'Deprecated in Phase 1. Retained until the Phase 7 destructive cleanup.';
COMMENT ON COLUMN public.notes.emotion_insight IS 'Phase 1 projection of the legacy deep_thinking.emotionInsight value.';
COMMENT ON COLUMN public.mind_nodes.item_id IS 'Legacy relationship-graph source identifier. New code uses source_item_id.';

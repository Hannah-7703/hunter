-- Additive only. Apply once to the shared development/test database after backup.
BEGIN;
ALTER TABLE public.notes ADD COLUMN cleaned_original text;
ALTER TABLE public.notes ADD COLUMN content_version bigint NOT NULL DEFAULT 0 CHECK (content_version >= 0);

CREATE TABLE public.note_operations (
  user_id text NOT NULL,
  operation_id uuid NOT NULL,
  note_id text NOT NULL,
  stage text NOT NULL DEFAULT 'pending' CHECK (stage IN ('pending', 'organized', 'classified', 'nodes_saved', 'completed', 'invalid')),
  version bigint NOT NULL DEFAULT 0 CHECK (version >= 0),
  stage_result jsonb,
  failed_stage text CHECK (failed_stage IN ('pending', 'organized', 'classified', 'nodes_saved')),
  error_code text,
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count BETWEEN 0 AND 3),
  next_retry_at timestamptz,
  lease_token uuid,
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, operation_id),
  UNIQUE (user_id, note_id),
  FOREIGN KEY (user_id, note_id) REFERENCES public.notes(user_id, id) ON DELETE RESTRICT,
  CHECK ((lease_token IS NULL) = (lease_until IS NULL))
);
CREATE INDEX note_operations_recovery ON public.note_operations(user_id, updated_at)
  WHERE stage NOT IN ('completed', 'invalid');

CREATE TABLE public.scatter_cluster_checkpoints (
  user_id text PRIMARY KEY,
  eligible_input_version bigint NOT NULL DEFAULT 0 CHECK (eligible_input_version >= 0),
  last_completed_input_version bigint NOT NULL DEFAULT 0 CHECK (last_completed_input_version >= 0),
  last_attempt_count integer NOT NULL DEFAULT 0 CHECK (last_attempt_count >= 0),
  last_result text CHECK (last_result IN ('grouped', 'ungrouped', 'failed')),
  last_attempt_at timestamptz,
  attempt_id uuid,
  lease_until timestamptz,
  version bigint NOT NULL DEFAULT 0 CHECK (version >= 0),
  CHECK (last_completed_input_version <= eligible_input_version),
  CHECK ((attempt_id IS NULL) = (lease_until IS NULL))
);

CREATE TABLE public.scatter_cluster_attempts (
  user_id text NOT NULL,
  attempt_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  input_version bigint NOT NULL CHECK (input_version > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'analyzed', 'completed', 'failed', 'superseded')),
  candidate_snapshot jsonb,
  valid_result jsonb,
  result_refs jsonb,
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count BETWEEN 0 AND 3),
  error_code text,
  next_retry_at timestamptz,
  lease_token uuid,
  lease_until timestamptz,
  version bigint NOT NULL DEFAULT 0 CHECK (version >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, attempt_id),
  FOREIGN KEY (user_id, operation_id) REFERENCES public.note_operations(user_id, operation_id) ON DELETE RESTRICT,
  CHECK ((lease_token IS NULL) = (lease_until IS NULL))
);
CREATE INDEX scatter_attempts_operation ON public.scatter_cluster_attempts(user_id, operation_id, input_version);

-- Existing authentication uses server-side sessions, not Supabase user JWTs.
-- No direct browser access: only authenticated server code may use service_role.
ALTER TABLE public.note_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scatter_cluster_checkpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scatter_cluster_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.note_operations, public.scatter_cluster_checkpoints, public.scatter_cluster_attempts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.note_operations, public.scatter_cluster_checkpoints, public.scatter_cluster_attempts TO service_role;

CREATE FUNCTION public.phase_3_accept_note(p_user_id text, p_operation_id uuid, p_content text)
RETURNS public.note_operations
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  existing public.note_operations;
  new_note_id text;
BEGIN
  IF p_user_id IS NULL OR p_user_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR p_operation_id IS NULL OR p_content IS NULL OR char_length(p_content) > 12000 OR btrim(p_content) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_INPUT';
  END IF;
  -- Serialize duplicate requests, including requests before the row exists.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id || ':' || p_operation_id::text, 0));
  SELECT * INTO existing FROM public.note_operations
    WHERE user_id = p_user_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM public.notes WHERE user_id = p_user_id AND id = existing.note_id AND original = p_content) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'OPERATION_CONFLICT';
    END IF;
    RETURN existing;
  END IF;
  new_note_id := pg_catalog.gen_random_uuid()::text;
  INSERT INTO public.notes(id, user_id, title, original, cleaned_original, from_voice)
    VALUES (new_note_id, p_user_id, '正在整理', p_content, NULL, false);
  INSERT INTO public.note_operations(user_id, operation_id, note_id)
    VALUES (p_user_id, p_operation_id, new_note_id) RETURNING * INTO existing;
  RETURN existing;
END;
$$;
REVOKE ALL ON FUNCTION public.phase_3_accept_note(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.phase_3_accept_note(text, uuid, text) TO service_role;
COMMIT;

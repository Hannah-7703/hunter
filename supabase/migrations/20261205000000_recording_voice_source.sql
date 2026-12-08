BEGIN;

CREATE OR REPLACE FUNCTION public.phase_3_accept_note(
  p_user_id text, p_operation_id uuid, p_content text, p_from_voice boolean
)
RETURNS public.note_operations
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE existing public.note_operations; new_note_id text;
BEGIN
  IF p_user_id IS NULL OR p_user_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR p_operation_id IS NULL OR p_content IS NULL OR char_length(p_content) > 12000
    OR btrim(p_content) = '' OR p_from_voice IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_INPUT';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id || ':' || p_operation_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.deleted_note_operations WHERE user_id=p_user_id AND operation_id=p_operation_id) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'OPERATION_DELETED';
  END IF;
  SELECT * INTO existing FROM public.note_operations WHERE user_id=p_user_id AND operation_id=p_operation_id;
  IF FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM public.notes WHERE user_id=p_user_id AND id=existing.note_id
      AND original=p_content AND from_voice IS NOT DISTINCT FROM p_from_voice) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'OPERATION_CONFLICT';
    END IF;
    RETURN existing;
  END IF;
  new_note_id := pg_catalog.gen_random_uuid()::text;
  INSERT INTO public.notes(id,user_id,title,original,cleaned_original,from_voice)
    VALUES(new_note_id,p_user_id,'正在整理',p_content,NULL,p_from_voice);
  INSERT INTO public.note_operations(user_id,operation_id,note_id)
    VALUES(p_user_id,p_operation_id,new_note_id) RETURNING * INTO existing;
  RETURN existing;
END;
$$;

-- Explicit false, with no default arguments: PostgREST overloads stay unambiguous.
CREATE OR REPLACE FUNCTION public.phase_3_accept_note(p_user_id text, p_operation_id uuid, p_content text)
RETURNS public.note_operations LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT public.phase_3_accept_note(p_user_id, p_operation_id, p_content, false);
$$;

REVOKE ALL ON FUNCTION public.phase_3_accept_note(text, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.phase_3_accept_note(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.phase_3_accept_note(text, uuid, text, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.phase_3_accept_note(text, uuid, text) TO service_role;
COMMIT;

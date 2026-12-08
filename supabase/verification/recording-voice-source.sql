BEGIN;
DO $$
DECLARE
  uid text := gen_random_uuid()::text;
  other_uid text := gen_random_uuid()::text;
  oid uuid := gen_random_uuid();
  text_oid uuid := gen_random_uuid();
  deleted_oid uuid := gen_random_uuid();
  first_note text;
  replay_note text;
BEGIN
  first_note := (public.phase_3_accept_note(uid, oid, E'  voice fixture\n', true)).note_id;
  replay_note := (public.phase_3_accept_note(uid, oid, E'  voice fixture\n', true)).note_id;
  IF first_note <> replay_note THEN RAISE EXCEPTION 'DUPLICATE_VOICE_NOTE'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.notes WHERE id=first_note AND user_id=uid
    AND from_voice=true AND original=E'  voice fixture\n') THEN RAISE EXCEPTION 'VOICE_SOURCE_OR_ORIGINAL_LOST'; END IF;
  BEGIN
    PERFORM public.phase_3_accept_note(uid, oid, E'  voice fixture\n', false);
    RAISE EXCEPTION 'SOURCE_CONFLICT_NOT_REJECTED';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    IF SQLERRM <> 'OPERATION_CONFLICT' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.phase_3_accept_note(uid, oid, 'changed fixture', true);
    RAISE EXCEPTION 'TEXT_CONFLICT_NOT_REJECTED';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    IF SQLERRM <> 'OPERATION_CONFLICT' THEN RAISE; END IF;
  END;
  replay_note := (public.phase_3_accept_note(other_uid, oid, E'  voice fixture\n', true)).note_id;
  IF first_note = replay_note THEN RAISE EXCEPTION 'ACCOUNT_ISOLATION_FAILED'; END IF;
  replay_note := (public.phase_3_accept_note(uid, text_oid, 'legacy text fixture')).note_id;
  IF NOT EXISTS (SELECT 1 FROM public.notes WHERE id=replay_note AND from_voice=false) THEN
    RAISE EXCEPTION 'LEGACY_WRAPPER_FAILED';
  END IF;
  INSERT INTO public.deleted_note_operations(user_id,operation_id) VALUES(uid,deleted_oid);
  BEGIN
    PERFORM public.phase_3_accept_note(uid, deleted_oid, 'deleted voice fixture', true);
    RAISE EXCEPTION 'DELETED_OPERATION_RECREATED';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    IF SQLERRM <> 'OPERATION_DELETED' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.phase_3_accept_note(uid, gen_random_uuid(), 'invalid fixture', NULL);
    RAISE EXCEPTION 'INVALID_SOURCE_ACCEPTED';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    IF SQLERRM <> 'INVALID_INPUT' THEN RAISE; END IF;
  END;
  IF has_function_privilege('anon','public.phase_3_accept_note(text,uuid,text,boolean)','EXECUTE')
    OR has_function_privilege('authenticated','public.phase_3_accept_note(text,uuid,text,boolean)','EXECUTE')
    OR has_function_privilege('anon','public.phase_3_accept_note(text,uuid,text)','EXECUTE')
    OR has_function_privilege('authenticated','public.phase_3_accept_note(text,uuid,text)','EXECUTE')
    OR NOT has_function_privilege('service_role','public.phase_3_accept_note(text,uuid,text,boolean)','EXECUTE') THEN
    RAISE EXCEPTION 'VOICE_RPC_PRIVILEGES_INVALID';
  END IF;
END;
$$;
ROLLBACK;

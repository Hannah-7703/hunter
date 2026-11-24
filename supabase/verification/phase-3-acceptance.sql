-- Run only after confirming the shared TEST target and backing it up.
-- All test records roll back. This is not evidence until actually executed.
BEGIN;
DO $$
DECLARE
  first_result public.note_operations;
  duplicate_result public.note_operations;
  other_result public.note_operations;
  owner_id text := gen_random_uuid()::text;
  other_id text := gen_random_uuid()::text;
  operation_id uuid := gen_random_uuid();
BEGIN
  first_result := public.phase_3_accept_note(owner_id, operation_id, E'  测试原始输入\n');
  duplicate_result := public.phase_3_accept_note(owner_id, operation_id, E'  测试原始输入\n');
  IF first_result.note_id <> duplicate_result.note_id THEN RAISE EXCEPTION 'Duplicate note'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.notes WHERE id = first_result.note_id AND user_id = owner_id
    AND original = E'  测试原始输入\n' AND cleaned_original IS NULL) THEN RAISE EXCEPTION 'Original lost'; END IF;
  BEGIN
    PERFORM public.phase_3_accept_note(owner_id, operation_id, 'different');
    RAISE EXCEPTION 'Expected conflict';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  other_result := public.phase_3_accept_note(other_id, operation_id, '另一个用户');
  IF other_result.note_id = first_result.note_id THEN RAISE EXCEPTION 'Cross-user reuse'; END IF;
  BEGIN
    UPDATE public.note_operations SET note_id = other_result.note_id WHERE user_id = owner_id;
    RAISE EXCEPTION 'Expected same-user foreign key';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  IF has_table_privilege('anon', 'public.note_operations', 'SELECT')
    OR has_table_privilege('authenticated', 'public.note_operations', 'UPDATE')
    OR has_function_privilege('anon', 'public.phase_3_accept_note(text,uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Browser permission leak';
  END IF;
END;
$$;
ROLLBACK;

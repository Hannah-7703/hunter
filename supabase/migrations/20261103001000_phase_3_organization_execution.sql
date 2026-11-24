-- Request-driven execution. No scheduler, no background promise, no legacy cleanup.
BEGIN;
CREATE FUNCTION public.phase_3_claim_organization(p_user_id text, p_operation_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  op public.note_operations;
  token uuid;
  input_text text;
BEGIN
  SELECT * INTO op FROM public.note_operations
    WHERE user_id = p_user_id AND operation_id = p_operation_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF op.stage <> 'pending' OR op.lease_until > clock_timestamp()
    OR op.next_retry_at > clock_timestamp()
    OR (op.retry_count >= 3 AND (op.error_code IS NOT NULL OR op.lease_token IS NOT NULL)) THEN
    RETURN jsonb_build_object('claimed', false);
  END IF;
  token := gen_random_uuid();
  UPDATE public.note_operations SET
    retry_count = retry_count + CASE WHEN error_code IS NOT NULL OR lease_token IS NOT NULL THEN 1 ELSE 0 END,
    lease_token = token, lease_until = clock_timestamp() + interval '90 seconds',
    version = version + 1, updated_at = clock_timestamp(), next_retry_at = NULL
    WHERE user_id = p_user_id AND operation_id = p_operation_id RETURNING * INTO op;
  SELECT original INTO STRICT input_text FROM public.notes WHERE user_id = p_user_id AND id = op.note_id;
  RETURN jsonb_build_object('claimed', true, 'leaseToken', token, 'version', op.version,
    'original', input_text, 'cachedResult', op.stage_result);
END;
$$;

CREATE FUNCTION public.phase_3_cache_organization(p_user_id text, p_operation_id uuid, p_token uuid, p_version bigint, p_result jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF p_result IS NULL OR jsonb_typeof(p_result) <> 'object'
    OR jsonb_typeof(p_result -> 'hasSubstance') IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_RESULT';
  END IF;
  IF p_result ->> 'hasSubstance' = 'true' THEN
    IF jsonb_typeof(p_result -> 'keyPoints') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_RESULT';
    END IF;
    IF jsonb_array_length(p_result -> 'keyPoints') < 1
      OR jsonb_typeof(p_result -> 'title') IS DISTINCT FROM 'string'
      OR jsonb_typeof(p_result -> 'cleanedOriginal') IS DISTINCT FROM 'string'
      OR btrim(p_result ->> 'title') = '' OR btrim(p_result ->> 'cleanedOriginal') = ''
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_result -> 'keyPoints') item
        WHERE jsonb_typeof(item -> 'id') IS DISTINCT FROM 'string'
          OR jsonb_typeof(item -> 'summary') IS DISTINCT FROM 'string'
          OR jsonb_typeof(item -> 'detail') IS DISTINCT FROM 'string'
          OR btrim(item ->> 'summary') = '' OR btrim(item ->> 'detail') = '') THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_RESULT';
    END IF;
  END IF;
  UPDATE public.note_operations SET stage_result = p_result, updated_at = clock_timestamp()
    WHERE user_id = p_user_id AND operation_id = p_operation_id AND stage = 'pending'
      AND lease_token = p_token AND version = p_version AND lease_until > clock_timestamp()
      AND stage_result IS NULL;
  RETURN FOUND;
END;
$$;

CREATE FUNCTION public.phase_3_commit_organization(p_user_id text, p_operation_id uuid, p_token uuid, p_version bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  op public.note_operations;
  result jsonb;
BEGIN
  SELECT * INTO op FROM public.note_operations
    WHERE user_id = p_user_id AND operation_id = p_operation_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF op.stage <> 'pending' OR op.lease_token IS DISTINCT FROM p_token OR op.version <> p_version
    OR op.lease_until IS NULL OR op.lease_until <= clock_timestamp() OR op.stage_result IS NULL THEN RETURN false; END IF;
  result := op.stage_result;
  IF result ->> 'hasSubstance' = 'true' THEN
    UPDATE public.notes SET title = result ->> 'title', cleaned_original = result ->> 'cleanedOriginal',
      key_points = result -> 'keyPoints', emotion_insight = NULLIF(result -> 'emotionInsight', 'null'::jsonb),
      content_version = content_version + 1, updated_at = clock_timestamp()
      WHERE user_id = p_user_id AND id = op.note_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'NOTE_NOT_FOUND'; END IF;
    -- DB properties use snake_case; public/shared contracts use camelCase.
    INSERT INTO public.activity_events(user_id, event_name, properties)
      VALUES (p_user_id, 'ai_result_completed', jsonb_build_object('platform', 'desktop', 'result_id', p_operation_id::text));
  ELSE
    UPDATE public.notes SET title = '未提炼出有效内容', updated_at = clock_timestamp()
      WHERE user_id = p_user_id AND id = op.note_id;
  END IF;
  UPDATE public.note_operations SET stage = CASE WHEN result ->> 'hasSubstance' = 'true' THEN 'organized' ELSE 'invalid' END,
    stage_result = NULL, failed_stage = NULL, error_code = NULL, retry_count = 0, next_retry_at = NULL,
    lease_token = NULL, lease_until = NULL, version = version + 1, updated_at = clock_timestamp()
    WHERE user_id = p_user_id AND operation_id = p_operation_id;
  RETURN true;
END;
$$;

CREATE FUNCTION public.phase_3_fail_organization(p_user_id text, p_operation_id uuid, p_token uuid, p_version bigint, p_code text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF p_code IS NULL OR p_code NOT IN ('AI_CONFIG_MISSING', 'AI_UPSTREAM_HTTP', 'AI_TIMEOUT', 'AI_NETWORK',
    'AI_EMPTY_RESPONSE', 'AI_INVALID_RESPONSE', 'AI_UNKNOWN', 'RESULT_SAVE_FAILED') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_ERROR_CODE';
  END IF;
  UPDATE public.note_operations SET failed_stage = 'pending', error_code = p_code,
    next_retry_at = CASE WHEN retry_count < 3 THEN clock_timestamp() + make_interval(secs => 5 * power(2, retry_count)::integer) ELSE NULL END,
    lease_token = NULL, lease_until = NULL, version = version + 1, updated_at = clock_timestamp()
    WHERE user_id = p_user_id AND operation_id = p_operation_id AND stage = 'pending'
      AND lease_token = p_token AND version = p_version AND lease_until > clock_timestamp();
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.phase_3_claim_organization(text, uuid),
  public.phase_3_cache_organization(text, uuid, uuid, bigint, jsonb),
  public.phase_3_commit_organization(text, uuid, uuid, bigint),
  public.phase_3_fail_organization(text, uuid, uuid, bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.phase_3_claim_organization(text, uuid),
  public.phase_3_cache_organization(text, uuid, uuid, bigint, jsonb),
  public.phase_3_commit_organization(text, uuid, uuid, bigint),
  public.phase_3_fail_organization(text, uuid, uuid, bigint, text) TO service_role;
COMMIT;

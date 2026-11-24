-- TEST database only, after both Phase 3 migrations. Rolls back all rows.
-- This asset is not execution evidence until actually run against the confirmed target.
BEGIN;
DO $$
DECLARE
  uid text := gen_random_uuid()::text;
  oid uuid := gen_random_uuid();
  op public.note_operations;
  claim jsonb;
  newer jsonb;
  result jsonb;
BEGIN
  op := public.phase_3_accept_note(uid, oid, '原始输入，保持不变');
  claim := public.phase_3_claim_organization(uid, oid);
  IF (claim ->> 'claimed')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'Lease not claimed'; END IF;
  IF public.phase_3_claim_organization(uid, oid) ->> 'claimed' <> 'false' THEN RAISE EXCEPTION 'Duplicate lease'; END IF;
  IF public.phase_3_claim_organization(gen_random_uuid()::text, oid) IS NOT NULL THEN RAISE EXCEPTION 'Cross-user claim'; END IF;
  result := jsonb_build_object('hasSubstance', true, 'title', '整理标题', 'cleanedOriginal', '整理后的文本',
    'keyPoints', jsonb_build_array(jsonb_build_object('id', oid::text || ':kp:0', 'summary', '要点', 'detail', '要点详情')),
    'emotionInsight', NULL);
  BEGIN
    PERFORM public.phase_3_cache_organization(uid, oid, (claim ->> 'leaseToken')::uuid,
      (claim ->> 'version')::bigint, result || '{"keyPoints":[]}'::jsonb);
    RAISE EXCEPTION 'Zero points accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  IF NOT public.phase_3_cache_organization(uid, oid, (claim ->> 'leaseToken')::uuid,
    (claim ->> 'version')::bigint, result) THEN RAISE EXCEPTION 'Cache failed'; END IF;
  -- Simulate interruption after response persistence, before result transaction.
  UPDATE public.note_operations SET lease_until = clock_timestamp() - interval '1 second'
    WHERE user_id = uid AND operation_id = oid;
  newer := public.phase_3_claim_organization(uid, oid);
  IF newer -> 'cachedResult' IS DISTINCT FROM result THEN RAISE EXCEPTION 'Cached result lost'; END IF;
  IF public.phase_3_commit_organization(uid, oid, (claim ->> 'leaseToken')::uuid, (claim ->> 'version')::bigint)
    THEN RAISE EXCEPTION 'Stale lease accepted'; END IF;
  IF NOT public.phase_3_commit_organization(uid, oid, (newer ->> 'leaseToken')::uuid, (newer ->> 'version')::bigint)
    THEN RAISE EXCEPTION 'Commit failed'; END IF;
  IF public.phase_3_commit_organization(uid, oid, (newer ->> 'leaseToken')::uuid, (newer ->> 'version')::bigint)
    THEN RAISE EXCEPTION 'Duplicate commit'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.notes WHERE user_id = uid AND id = op.note_id
    AND original = '原始输入，保持不变' AND cleaned_original = '整理后的文本' AND title = '整理标题')
    THEN RAISE EXCEPTION 'Stage result inconsistent'; END IF;
  IF (SELECT count(*) FROM public.activity_events WHERE user_id = uid AND event_name = 'ai_result_completed') <> 1
    THEN RAISE EXCEPTION 'Duplicate event'; END IF;
  IF EXISTS (SELECT 1 FROM public.mind_nodes WHERE user_id = uid) THEN RAISE EXCEPTION 'Organization created nodes'; END IF;
  IF public.phase_3_claim_organization(uid, oid) ->> 'claimed' <> 'false' THEN RAISE EXCEPTION 'Completed AI repeated'; END IF;
END;
$$;
ROLLBACK;

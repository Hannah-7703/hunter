# Phase 1 migration and rollback runbook

## Local

1. Record the current migration history with `supabase migration list --local`.
2. For an empty Local database, apply the complete history with `supabase db reset`.
3. For a populated Local database, first capture a schema/data backup with `supabase db dump --local --schema public --file phase-1-pre-migration.sql`, then run `supabase db push --local`.
4. Run `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-phase-1-local.ps1` and `npm test`.
5. To rehearse compatibility rollback, run the SQL file in `supabase/rollbacks/20261020000000_phase_1_data_domain_rebuild.sql`; it intentionally preserves Phase 1 data and aborts if new events make legacy event writes unsafe.

## Preview

1. Record `supabase migration list --linked` and create a schema/data snapshot before any change.
2. Run `npm run db:preview` and review its dry-run output. The script targets only the configured Preview project.
3. After explicit approval, run `npm run db:preview:apply`, then run the same database checks against Preview using two disposable test users.
4. Save migration version, snapshot location, automatic-check output, and rollback outcome in the Phase 1 devlog. Never use the production scripts for this phase.

## Data preservation

The migration does not delete `notes.deep_thinking`, legacy `mind_nodes` columns, old nodes, or old events. It projects a structurally valid legacy `deep_thinking.emotionInsight` to `notes.emotion_insight`. The destructive cleanup belongs to Phase 7 after data export and full new-flow verification.

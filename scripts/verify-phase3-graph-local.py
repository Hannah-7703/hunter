"""Rehearse public schema + additive migrations in an isolated, portless container.

Mounts only schema/SQL, never data backup or .env; --network=none prevents remote access.
"""
from pathlib import Path
import subprocess

root = Path(__file__).resolve().parents[1]
schema = root / '.local/phase-3-backups/pre-phase3-20261104-schema.sql'
sql = root / 'supabase'
bootstrap = r'''
set -eu
initdb -D /tmp/aha-phase3-pg -A trust > /tmp/aha-init.log
pg_ctl -D /tmp/aha-phase3-pg -l /tmp/aha-pg.log -o "-c listen_addresses='' -c unix_socket_directories='/tmp'" -w start
trap 'pg_ctl -D /tmp/aha-phase3-pg -m immediate stop >/dev/null 2>&1 || true' EXIT
export PGHOST=/tmp PGDATABASE=postgres PGUSER=postgres
psql -v ON_ERROR_STOP=1 -c 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE ROLE supabase_admin; DROP SCHEMA public;'
psql -v ON_ERROR_STOP=1 -f /baseline.sql
psql -v ON_ERROR_STOP=1 -f /sql/migrations/20261103000000_phase_3_operation_foundation.sql
psql -v ON_ERROR_STOP=1 -f /sql/migrations/20261103001000_phase_3_organization_execution.sql
psql -v ON_ERROR_STOP=1 -f /sql/migrations/20261104000000_phase_3_graph_execution.sql
psql -v ON_ERROR_STOP=1 -f /sql/migrations/20261104001000_phase_3_note_editing_retry.sql
psql -v ON_ERROR_STOP=1 -f /sql/migrations/20261105000000_phase_3_historical_backfill.sql
psql -v ON_ERROR_STOP=1 -f /sql/migrations/20261106000000_phase_3_permanent_note_delete.sql
psql -v ON_ERROR_STOP=1 -f /sql/migrations/20261106001000_phase_3_canvas_relayout.sql
psql -v ON_ERROR_STOP=1 -f /sql/migrations/20261109000000_phase_3_incremental_theme_reflow.sql
psql -v ON_ERROR_STOP=1 -f /sql/migrations/20261110000000_phase_3_graph_plan_revalidation.sql
psql -v ON_ERROR_STOP=1 -f /sql/migrations/20261111000000_phase_3_graph_replan_same_lease.sql
psql -v ON_ERROR_STOP=1 -f /sql/migrations/20261111001000_phase_3_graph_snapshot_float_precision.sql
psql -v ON_ERROR_STOP=1 -f /sql/migrations/20261113000000_preserve_note_key_point_types.sql
psql -v ON_ERROR_STOP=1 -f /sql/migrations/20261116000000_phase_3_cluster_retry_feedback.sql
psql -v ON_ERROR_STOP=1 -f /sql/verification/phase-3-acceptance.sql
psql -v ON_ERROR_STOP=1 -f /sql/verification/phase-3-organization.sql
psql -v ON_ERROR_STOP=1 -f /sql/verification/phase-3-graph.sql
psql -v ON_ERROR_STOP=1 -f /sql/verification/phase-3-note-editing-retry.sql
psql -v ON_ERROR_STOP=1 -f /sql/verification/phase-3-history.sql
psql -v ON_ERROR_STOP=1 -f /sql/verification/phase-3-delete-relayout.sql
psql -v ON_ERROR_STOP=1 -f /sql/verification/phase-3-theme-reflow.sql
psql -v ON_ERROR_STOP=1 -f /sql/verification/phase-3-plan-revalidation.sql
'''
subprocess.run(['docker', 'run', '--rm', '--pull=never', '--network=none', '--user=postgres',
    '--mount', f'type=bind,source={schema},target=/baseline.sql,readonly',
    '--mount', f'type=bind,source={sql},target=/sql,readonly',
    '--entrypoint', '/bin/sh', 'public.ecr.aws/supabase/postgres:17.6.1.155', '-c', bootstrap], check=True)
print('PHASE_3_GRAPH_LOCAL_VERIFICATION_PASSED')

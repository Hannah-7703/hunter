"""Real overlapping PostgreSQL connections, isolated from networks and user data."""
from pathlib import Path
import json
import subprocess
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
NAME = 'aha-p3-concurrency-' + uuid.uuid4().hex
IMAGE = 'public.ecr.aws/supabase/postgres:17.6.1.155'
SCHEMA = ROOT / '.local/phase-3-backups/pre-phase3-20261104-schema.sql'
OUT = ROOT / '.local/phase-3-concurrency'

def literal(value):
    return "'" + str(value).replace("'", "''") + "'"

def js(value):
    return literal(json.dumps(value, ensure_ascii=False)) + '::jsonb'

def command(query, app='p3-observer'):
    return ['docker', 'exec', '-e', 'PGAPPNAME=' + app, NAME, 'psql', '-X', '-qAt',
            '-h', '/tmp', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', query]

def sql(query):
    return subprocess.run(command(query), check=True, capture_output=True, text=True, timeout=25).stdout.strip()

def poll(query):
    for _ in range(30):
        if sql(query) == '1':
            return
        time.sleep(0.05)
    raise AssertionError('Expected overlapping database sessions were not observed')

def race(label, first, second):
    # A keeps its transaction and locks open. B must demonstrably block on A.
    a = subprocess.Popen(command('BEGIN; SET LOCAL statement_timeout=15000; SELECT ' + first +
        '; SELECT pg_sleep(5); COMMIT;', 'p3-a'), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    b = None
    try:
        poll("SELECT count(*) FROM pg_stat_activity WHERE application_name='p3-a' AND wait_event='PgSleep'")
        b = subprocess.Popen(command('SET statement_timeout=15000; SELECT ' + second, 'p3-b'),
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        poll("SELECT count(*) FROM pg_stat_activity WHERE application_name='p3-b' AND wait_event_type='Lock' AND cardinality(pg_blocking_pids(pid))>0")
        ao, ae = a.communicate(timeout=20)
        bo, be = b.communicate(timeout=20)
        if a.returncode or b.returncode:
            raise AssertionError(f'{label}: SQL failure: {ae} {be}')
        result = ([line for line in ao.splitlines() if line.strip()][0], bo.strip())
        print(label + ': overlapping lock wait confirmed', flush=True)
        return result
    finally:
        for process in (a, b):
            if process is not None and process.poll() is None:
                process.kill()
                process.communicate()

def accept(uid, oid):
    return f'public.phase_3_accept_note({literal(uid)},{literal(oid)},\'concurrency fixture\')'

def organized(uid):
    oid = str(uuid.uuid4())
    nid = sql('SELECT (' + accept(uid, oid) + ').note_id')
    points = [{'id': oid + ':kp:' + str(i), 'summary': 'point ' + str(i), 'detail': 'detail ' + str(i)} for i in range(2)]
    sql(f"UPDATE public.notes SET key_points={js(points)},cleaned_original='cleaned' WHERE user_id={literal(uid)} AND id={literal(nid)}; "
        f"UPDATE public.note_operations SET stage='organized' WHERE user_id={literal(uid)} AND operation_id={literal(oid)}")
    return oid, nid, points

def main():
    assert SCHEMA.is_file() and SCHEMA.stat().st_size > 0
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / '.gitignore').write_text('*\n', encoding='utf-8')
    evidence = {'environment': 'isolated_postgres_17_6', 'network': 'none', 'checks': [], 'cleanup': False}
    try:
        subprocess.run(['docker', 'run', '-d', '--rm', '--pull=never', '--network=none', '--user=postgres', '--name', NAME,
            '--mount', f'type=bind,source={SCHEMA},target=/baseline.sql,readonly',
            '--mount', f'type=bind,source={ROOT / "supabase"},target=/sql,readonly',
            '--entrypoint', '/bin/sh', IMAGE, '-c',
            "initdb -D /tmp/p3-pg -A trust >/tmp/p3-init.log && exec postgres -D /tmp/p3-pg -h '' -k /tmp"],
            check=True, capture_output=True, text=True)
        # pg_isready failures during startup are expected readiness observations.
        for _ in range(60):
            ready = subprocess.run(['docker', 'exec', NAME, 'pg_isready', '-h', '/tmp', '-U', 'postgres'], capture_output=True)
            if ready.returncode == 0:
                break
            time.sleep(0.1)
        else:
            raise AssertionError('Temporary database not ready')
        sql('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE ROLE supabase_admin; DROP SCHEMA public;')
        files = ['/baseline.sql'] + ['/sql/migrations/' + name for name in [
            '20261103000000_phase_3_operation_foundation.sql', '20261103001000_phase_3_organization_execution.sql',
            '20261104000000_phase_3_graph_execution.sql', '20261104001000_phase_3_note_editing_retry.sql']]
        for file in files:
            subprocess.run(command('')[:-2] + ['-f', file], check=True, capture_output=True, text=True, timeout=30)

        uid, oid = str(uuid.uuid4()), str(uuid.uuid4())
        a, b = race('duplicate_accept', '(' + accept(uid, oid) + ').note_id', '(' + accept(uid, oid) + ').note_id')
        assert a == b and sql(f'SELECT count(*) FROM public.notes WHERE user_id={literal(uid)}') == '1'
        evidence['checks'].append('duplicate_accept_one_note')
        call = f'public.phase_3_claim_organization({literal(uid)},{literal(oid)})'
        a, b = race('organization_claim', call, call)
        assert json.loads(a)['claimed'] is True and json.loads(b)['claimed'] is False
        evidence['checks'].append('organization_single_lease')

        uid = str(uuid.uuid4())
        oid, nid, points = organized(uid)
        other_oid, _, _ = organized(uid)
        call = f'public.phase_3_claim_graph({literal(uid)},{literal(oid)})'
        a, b = race('user_graph_claim', call, f'public.phase_3_claim_graph({literal(uid)},{literal(other_oid)})')
        claim = json.loads(a)
        assert claim['claimed'] is True and json.loads(b)['claimed'] is False
        evidence['checks'].append('different_operations_share_one_graph_lease')
        theme_id = claim['attempt']['id'] + ':theme:0'
        plan = {'hasCluster': True, 'themes': [{'id': theme_id, 'title': 'theme', 'semanticSummary': 'semantic', 'colorKey': 'sprout', 'x': 0, 'y': 0}],
                'nodes': [{'id': oid + ':node:' + str(i), 'noteId': nid, 'sourceItemId': p['id'], 'label': p['summary'],
                    'detail': p['detail'], 'themeId': theme_id, 'x': 300 + i * 300, 'y': 300, 'isNew': True} for i, p in enumerate(points)]}
        args = ','.join([literal(uid), literal(oid), literal(claim['leaseToken']), str(claim['version'])])
        cached = sql('SELECT public.phase_3_cache_graph(' + args + ",'plan'," + js({'phase': claim['phase'], 'graphVersion': claim['graphVersion'], 'plan': plan}) + ')')
        assert cached == 't'
        call = 'public.phase_3_commit_graph(' + args + ')'
        a, b = race('graph_commit', call, call)
        assert a == 't' and b == 'f'
        assert sql(f'SELECT count(*) FROM public.mind_nodes WHERE user_id={literal(uid)}') == '2'
        assert sql(f'SELECT count(*) FROM public.themes WHERE user_id={literal(uid)}') == '1'
        assert sql(f'SELECT count(*) FROM public.activity_events WHERE user_id={literal(uid)}') == '3'
        evidence['checks'].append('graph_commit_nodes_theme_events_once')

        edit = {'title': 'edited', 'keyPoints': [dict(p) for p in points], 'emotionInsight': None}
        edit['keyPoints'][0]['summary'] = 'edited point'
        call = f'public.phase_3_edit_note({literal(uid)},{literal(nid)},0,{js(edit)})'
        a, b = race('edit_compare_and_swap', call, call)
        assert json.loads(a)['status'] == 'saved' and json.loads(b)['status'] == 'version_conflict'
        assert sql(f"SELECT count(*) FROM public.activity_events WHERE user_id={literal(uid)} AND event_name='mindmap_node_content_edited'") == '1'
        assert sql(f"SELECT label FROM public.mind_nodes WHERE user_id={literal(uid)} AND source_item_id={literal(points[0]['id'])}") == 'edited point'
        assert sql(f'SELECT canvas_x FROM public.mind_nodes WHERE user_id={literal(uid)} AND source_item_id={literal(points[0]["id"])}') == '300'
        evidence['checks'].append('edit_one_winner_atomic_node_sync')

        uid, oid = str(uuid.uuid4()), str(uuid.uuid4())
        sql('SELECT (' + accept(uid, oid) + ').note_id')
        sql(f"UPDATE public.note_operations SET error_code='AI_TIMEOUT',failed_stage='pending',retry_count=3 WHERE user_id={literal(uid)} AND operation_id={literal(oid)}")
        call = f'public.phase_3_retry_operation({literal(uid)},{literal(oid)},0)'
        a, b = race('manual_retry', call, call)
        assert json.loads(a)['status'] == 'ready' and json.loads(b)['status'] == 'version_conflict'
        evidence['checks'].append('manual_retry_one_version_winner')
    finally:
        # Only this script's random, disposable container can be removed.
        removed = subprocess.run(['docker', 'rm', '-f', NAME], capture_output=True, text=True)
        evidence['cleanup'] = removed.returncode == 0
        (OUT / 'result.json').write_text(json.dumps(evidence, indent=2), encoding='utf-8')
    assert evidence['cleanup'], 'Temporary container cleanup failed'
    print('PHASE_3_CONCURRENCY_VERIFICATION_PASSED', flush=True)

if __name__ == '__main__':
    main()

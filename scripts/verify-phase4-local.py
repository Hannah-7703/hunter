"""Phase 4 rehearsal: disposable, networkless PostgreSQL; schema and fixtures only."""
from pathlib import Path
import importlib.util
import json
import subprocess
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('phase3_race_helpers', ROOT / 'scripts/verify-phase3-concurrency.py')
db = importlib.util.module_from_spec(spec)
spec.loader.exec_module(db)
db.NAME = 'aha-p4-verification-' + uuid.uuid4().hex
OUT = ROOT / '.local/phase-4-verification'

def main():
    if not db.SCHEMA.is_file():
        raise RuntimeError('Existing schema-only rehearsal baseline is missing')
    OUT.mkdir(parents=True, exist_ok=True)
    evidence = {'environment': 'isolated_postgres_17_6', 'network': 'none', 'ports': [], 'migrations': [], 'checks': [], 'cleanup': False}
    started = False
    try:
        subprocess.run(['docker', 'run', '-d', '--rm', '--pull=never', '--network=none', '--user=postgres', '--name', db.NAME,
            '--mount', f'type=bind,source={db.SCHEMA},target=/baseline.sql,readonly',
            '--mount', f'type=bind,source={ROOT / "supabase"},target=/sql,readonly',
            '--entrypoint', '/bin/sh', db.IMAGE, '-c',
            "initdb -D /tmp/p4-pg -A trust >/tmp/p4-init.log && exec postgres -D /tmp/p4-pg -h '' -k /tmp"],
            check=True, capture_output=True, text=True)
        started = True
        for _ in range(100):
            if subprocess.run(['docker', 'exec', db.NAME, 'pg_isready', '-h', '/tmp', '-U', 'postgres'], capture_output=True).returncode == 0:
                break
            time.sleep(.1)
        else:
            raise RuntimeError('Disposable database did not become ready')
        db.sql('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE ROLE supabase_admin; DROP SCHEMA public;')
        def file(path):
            result = subprocess.run(db.command('')[:-2] + ['-f', path], capture_output=True, text=True, timeout=45)
            if result.returncode:
                raise RuntimeError(f'{path}: {result.stderr}')
        file('/baseline.sql')
        for migration in sorted((ROOT / 'supabase/migrations').glob('*.sql')):
            if '20261103000000' <= migration.name[:14] <= '20261126000000':
                file('/sql/migrations/' + migration.name)
                evidence['migrations'].append(migration.name)
        for name in ['phase-3-graph.sql', 'phase-3-note-editing-retry.sql', 'phase-3-delete-relayout.sql', 'phase-4-canvas-editing.sql', 'phase-5-node-versions-order.sql']:
            file('/sql/verification/' + name)
            evidence['checks'].append(name)
            print(name + ': passed', flush=True)

        # Two overlapping sessions must serialize on the same checkpoint row.
        uid, oid = str(uuid.uuid4()), str(uuid.uuid4())
        nid = db.sql('SELECT (' + db.accept(uid, oid) + ').note_id')
        db.sql(f"UPDATE public.notes SET key_points='[{{\"id\":\"race-point\",\"summary\":\"point\",\"detail\":\"detail\"}}]' WHERE id={db.literal(nid)}; "
               f"INSERT INTO public.themes(id,user_id,title,semantic_summary,title_source,color_key) VALUES('race-theme',{db.literal(uid)},'title','summary','ai','sprout'); "
               f"INSERT INTO public.mind_nodes(id,user_id,note_id,item_id,source_item_id,source_type,label,detail,canvas_x,canvas_y) VALUES('race-node',{db.literal(uid)},{db.literal(nid)},'race-point','race-point','note_key_point','point','detail',0,0)")
        expected = json.loads(db.sql(f"SELECT jsonb_build_object('version',node_version::text) FROM public.mind_nodes WHERE user_id={db.literal(uid)}"))
        call = f"public.phase_4_mutate_node({db.literal(uid)},'race-node',{db.js(expected)},'{json.dumps({'themeId': 'race-theme', 'canvasX': 10, 'canvasY': 20})}'::jsonb,NULL)"
        a, b = db.race('node_compare_and_swap', call, call)
        assert json.loads(a)['status'] == 'saved' and json.loads(b)['status'] == 'conflict'
        evidence['checks'].append('overlapping_node_compare_and_swap')
        call = f"public.phase_4_edit_theme({db.literal(uid)},'race-theme','{{\"semanticSummary\":\"new summary\",\"expectedSemanticSummary\":\"summary\"}}')"
        other = f"public.phase_4_edit_theme({db.literal(uid)},'race-theme','{{\"semanticSummary\":\"other summary\",\"expectedSemanticSummary\":\"summary\"}}')"
        a, b = db.race('semantic_compare_and_swap', call, other)
        assert json.loads(a)['status'] == 'saved' and json.loads(b)['status'] == 'conflict'
        evidence['checks'].append('overlapping_semantic_compare_and_swap')
        evidence['passed'] = True
    except Exception as error:
        evidence['passed'] = False
        evidence['failure'] = str(error)
        raise
    finally:
        if started:
            evidence['cleanup'] = subprocess.run(['docker', 'rm', '-f', db.NAME], capture_output=True).returncode == 0
        (OUT / 'result.json').write_text(json.dumps(evidence, indent=2, ensure_ascii=False), encoding='utf-8')
    if not evidence['cleanup']:
        raise RuntimeError('Disposable container cleanup failed')
    print('PHASE_4_LOCAL_VERIFICATION_PASSED', flush=True)

if __name__ == '__main__':
    main()

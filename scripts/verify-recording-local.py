"""Rehearse voice-source SQL in a disposable networkless database, never remote."""
from pathlib import Path
import importlib.util
import json
import subprocess
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('recording_pg_helpers', ROOT / 'scripts/verify-phase3-concurrency.py')
db = importlib.util.module_from_spec(spec)
spec.loader.exec_module(db)
db.NAME = 'aha-recording-verification-' + uuid.uuid4().hex
OUT = ROOT / '.local/recording-verification'


def main():
    if not db.SCHEMA.is_file():
        raise RuntimeError('Existing schema-only baseline missing; do not download a replacement silently')
    OUT.mkdir(parents=True, exist_ok=True)
    evidence = {'environment': 'isolated_postgres_17_6', 'network': 'none', 'ports': [],
                'migrations': [], 'checks': [], 'cleanup': False, 'passed': False}
    started = False
    try:
        subprocess.run(['docker', 'run', '-d', '--rm', '--pull=never', '--network=none', '--user=postgres', '--name', db.NAME,
            '--mount', f'type=bind,source={db.SCHEMA},target=/baseline.sql,readonly',
            '--mount', f'type=bind,source={ROOT / "supabase"},target=/sql,readonly',
            '--entrypoint', '/bin/sh', db.IMAGE, '-c',
            "initdb -D /tmp/recording-pg -A trust >/tmp/recording-init.log && exec postgres -D /tmp/recording-pg -h '' -k /tmp"],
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
            result = subprocess.run(db.command('')[:-2] + ['-f', path], capture_output=True, text=True, timeout=60)
            if result.returncode:
                raise RuntimeError(f'{path}: {result.stderr}')

        file('/baseline.sql')
        for migration in sorted((ROOT / 'supabase/migrations').glob('*.sql')):
            if '20261103000000' <= migration.name[:14] <= '20261205000000':
                file('/sql/migrations/' + migration.name)
                evidence['migrations'].append(migration.name)
        file('/sql/verification/recording-voice-source.sql')
        evidence['checks'].append('voice_exact_original_source_conflict_legacy_wrapper_deletion_account_privileges')
        uid, oid = str(uuid.uuid4()), str(uuid.uuid4())
        call = f"(public.phase_3_accept_note({db.literal(uid)},{db.literal(oid)},'synthetic recording fixture',true)).note_id"
        first, second = db.race('voice_duplicate_accept', call, call)
        assert first == second
        assert db.sql(f'SELECT count(*) FROM public.notes WHERE user_id={db.literal(uid)} AND from_voice=true') == '1'
        evidence['checks'].append('overlapping_voice_accept_creates_one_note')
        evidence['passed'] = True
    except Exception as error:
        evidence['failure'] = str(error)
        raise
    finally:
        if started:
            evidence['cleanup'] = subprocess.run(['docker', 'rm', '-f', db.NAME], capture_output=True).returncode == 0
        (OUT / 'database-result.json').write_text(json.dumps(evidence, indent=2), encoding='utf-8')
    if not evidence['cleanup']:
        raise RuntimeError('Disposable container cleanup failed')
    print('RECORDING_DATABASE_VERIFICATION_PASSED', flush=True)


if __name__ == '__main__':
    main()

"""Read only migration history, function bodies and ACLs on pinned hunter-preview."""
from pathlib import Path
import json
import os
import re
import shlex
import subprocess
from urllib.parse import urlparse, unquote

ROOT = Path(__file__).resolve().parents[1]
PROJECT = 'uexltlhwawgeywrcqrjf'
IMAGE = 'public.ecr.aws/supabase/postgres:17.6.1.155'
OUT = ROOT / '.local/recording-verification'
ENV_KEYS = {'PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE'}
QUERY = """
BEGIN READ ONLY;
SET LOCAL ROLE postgres;
SELECT json_build_object(
  'migrationCount', (SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version='20261205000000'),
  'functions', (SELECT json_agg(json_build_object(
    'arguments', p.pronargs, 'source', p.prosrc, 'invoker', NOT p.prosecdef,
    'serviceExec', has_function_privilege('service_role', p.oid, 'EXECUTE'),
    'anonExec', has_function_privilege('anon', p.oid, 'EXECUTE'),
    'authenticatedExec', has_function_privilege('authenticated', p.oid, 'EXECUTE'),
    'publicExec', EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
      WHERE acl.grantee=0 AND acl.privilege_type='EXECUTE')
  ) ORDER BY p.pronargs) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='phase_3_accept_note' AND p.pronargs IN (3,4))
);
ROLLBACK;
"""


def main():
    if (ROOT / 'supabase/.temp/project-ref').read_text().strip() != PROJECT:
        raise RuntimeError('Linked project differs from pinned TEST target')
    OUT.mkdir(parents=True, exist_ok=True)
    plan = subprocess.run(['supabase', 'db', 'dump', '--linked', '--project-ref', PROJECT,
        '--schema', 'public', '--dry-run'], cwd=ROOT, capture_output=True, text=True, encoding='utf-8', timeout=90)
    if plan.returncode:
        (OUT / 'private-readonly-plan-error.txt').write_text(plan.stderr, encoding='utf-8')
        raise RuntimeError('TEST login preparation failed; private diagnostic saved')
    if not re.search(r"--role(?:=|\s+)(['\"]?)postgres\1", plan.stdout):
        raise RuntimeError('Expected postgres role switch missing')
    connection = {}
    for line in plan.stdout.splitlines():
        if line.startswith('export '):
            parts = shlex.split(line)
            if len(parts) == 2 and '=' in parts[1]:
                key, value = parts[1].split('=', 1)
                if key in ENV_KEYS:
                    connection[key] = value
    if set(connection) != ENV_KEYS or not any(PROJECT in connection[k] for k in ('PGHOST','PGUSER')):
        raise RuntimeError('Private connection plan does not match expected TEST project')
    pooler = urlparse((ROOT / 'supabase/.temp/pooler-url').read_text(encoding='utf-8-sig').strip())
    if pooler.scheme not in ('postgres','postgresql') or not (pooler.hostname or '').endswith('.pooler.supabase.com') or pooler.port != 5432 or not unquote(pooler.username or '').endswith('.' + PROJECT):
        raise RuntimeError('Session pooler differs from pinned TEST target')
    connection.update(PGHOST=pooler.hostname, PGPORT='5432', PGUSER=connection['PGUSER'].split('.',1)[0]+'.'+PROJECT)
    environment = {**os.environ, **connection, 'PGSSLMODE':'require', 'PGCONNECT_TIMEOUT':'20'}
    command = ['docker','run','--rm','--pull=never']
    for key in sorted(ENV_KEYS | {'PGSSLMODE','PGCONNECT_TIMEOUT'}):
        command += ['--env',key]
    command += ['--entrypoint','psql',IMAGE,'-X','-qAt','-v','ON_ERROR_STOP=1','-c',QUERY]
    print('RECORDING_READONLY_METADATA_QUERY_STARTED', flush=True)
    result = subprocess.run(command, env=environment, capture_output=True, text=True, encoding='utf-8', timeout=120)
    if result.returncode:
        (OUT / 'private-readonly-query-error.txt').write_text(result.stderr, encoding='utf-8')
        raise RuntimeError('TEST readonly metadata query failed; private diagnostic saved')
    metadata = json.loads(result.stdout.strip())
    local = (ROOT / 'supabase/migrations/20261205000000_recording_voice_source.sql').read_text(encoding='utf-8')
    bodies = re.findall(r'AS \$\$(.*?)\$\$;', local, re.S)
    expected = {4: bodies[0].strip(), 3: bodies[1].strip()}
    functions = [{
        'arguments': row['arguments'], 'sourceMatchesMigration': row['source'].strip() == expected[row['arguments']],
        'invoker': row['invoker'], 'serviceExec': row['serviceExec'],
        'browserAndPublicDenied': not (row['anonExec'] or row['authenticatedExec'] or row['publicExec'])
    } for row in metadata['functions'] or []]
    passed = metadata['migrationCount'] == 1 and {f['arguments'] for f in functions} == {3,4} and all(
        f['sourceMatchesMigration'] and f['invoker'] and f['serviceExec'] and f['browserAndPublicDenied'] for f in functions)
    evidence = {'project':PROJECT, 'readOnly':True, 'migrationCount':metadata['migrationCount'],
        'functions':functions, 'passed':passed}
    (OUT / 'remote-readonly-result.json').write_text(json.dumps(evidence,indent=2), encoding='utf-8')
    print(json.dumps(evidence), flush=True)
    if not passed:
        raise RuntimeError('TEST metadata does not match migration; stop before further changes')


if __name__ == '__main__':
    main()

"""Restore TEST backup offline; compare COPY payloads without logging private rows."""
from pathlib import Path
import hashlib
import json
import re
import subprocess
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
BACKUP = ROOT / '.local/phase-3-editing-backups'
OUT = ROOT / '.local/phase-3-restore'
NAME = 'aha-p3-restore-' + uuid.uuid4().hex
IMAGE = 'public.ecr.aws/supabase/postgres:17.6.1.155'

def checked(args, stage):
    result = subprocess.run(args, capture_output=True, timeout=60)
    if result.returncode:
        # Parse only identifiers and SQLSTATE. Never persist PostgreSQL DETAIL,
        # CONTEXT or complete error lines, which can include private backup rows.
        stderr = result.stderr.decode('utf-8', errors='replace')
        state = re.search(r'ERROR:\s+([0-9A-Z]{5}):', stderr)
        identifiers = {}
        for kind in ('table', 'constraint', 'relation', 'function'):
            match = re.search(kind + r' "([a-zA-Z_][a-zA-Z_0-9.]*)"', stderr)
            if match:
                identifiers[kind] = match.group(1)
        diagnostic = {'stage': stage, 'sqlstate': state.group(1) if state else None, **identifiers}
        (OUT / 'diagnostic.json').write_text(json.dumps(diagnostic, indent=2), encoding='utf-8')
        print(json.dumps(diagnostic), flush=True)
        raise RuntimeError(stage + '_FAILED')
    return result.stdout.decode('utf-8')

def psql(*args):
    return ['docker', 'exec', NAME, 'psql', '-X', '-qAt', '-h', '/tmp', '-U', 'postgres',
            '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', *args]

def digest(rows):
    return hashlib.sha256('\n'.join(sorted(rows)).encode('utf-8')).hexdigest()

def main():
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / '.gitignore').write_text('*\n', encoding='utf-8')
    report = {'sourceProject': 'uexltlhwawgeywrcqrjf', 'network': 'none', 'tables': [], 'passed': False, 'cleanup': False}
    started = False
    try:
        manifest = json.loads((BACKUP / 'manifest-20261104.json').read_text(encoding='utf-8'))
        assert manifest['projectRef'] == report['sourceProject']
        for entry in manifest['files']:
            payload = (BACKUP / entry['file']).read_bytes()
            assert len(payload) == entry['bytes'] and hashlib.sha256(payload).hexdigest() == entry['sha256']
            assert b'PostgreSQL database dump complete' in payload
        text = (BACKUP / 'pre-phase3-20261104-data.sql').read_text(encoding='utf-8')
        blocks = re.findall(r'^COPY ((?:public|supabase_migrations)\.[a-z_]+) (\([^\n]+\)) FROM stdin;\n(.*?)^\\\.$', text, re.M | re.S)
        assert blocks, 'Missing COPY records'
        schema = (BACKUP / 'pre-phase3-20261104-schema.sql').read_text(encoding='utf-8')
        # pg_dump plain schema puts the post-data objects after table definitions.
        # Split by its object header, never remove checks or alter their validity.
        boundary = re.search(r'^--\n-- Name: [^\n]+; Type: CHECK CONSTRAINT;[^\n]*\n--\n', schema, re.M)
        token = re.search(r'^\\restrict ([a-zA-Z0-9]+)$', schema, re.M)
        assert boundary and token, 'Unsupported dump structure'
        post = schema[boundary.start():]
        kinds = re.findall(r'^-- Name: [^\n]+; Type: ([^;]+); Schema:', post, re.M)
        assert kinds and set(kinds) <= {'CHECK CONSTRAINT','CONSTRAINT','INDEX','TRIGGER','FK CONSTRAINT','ROW SECURITY','POLICY','ACL','DEFAULT ACL'}
        pre_file = OUT / 'restore-pre-data.sql'
        post_file = OUT / 'restore-post-data.sql'
        pre_file.write_text(schema[:boundary.start()] + '\n\\unrestrict ' + token.group(1) + '\n', encoding='utf-8')
        post_file.write_text('\\restrict ' + token.group(1) + '\n' + post, encoding='utf-8')
        expected_not_valid = sorted(re.findall(r'ADD CONSTRAINT ([a-z_0-9]+)[^;]+ NOT VALID;', schema))
        checked(['docker', 'run', '-d', '--rm', '--pull=never', '--network=none', '--user=postgres', '--name', NAME,
            '--mount', f'type=bind,source={BACKUP},target=/backup,readonly',
            '--mount', f'type=bind,source={OUT},target=/restore,readonly',
            '--mount', f'type=bind,source={ROOT / "supabase"},target=/sql,readonly',
            '--entrypoint', '/bin/sh', IMAGE, '-c',
            "initdb -D /tmp/p3-pg -A trust >/tmp/p3-init.log && exec postgres -D /tmp/p3-pg -h '' -k /tmp"], 'CONTAINER_START')
        started = True
        for _ in range(60):
            ready = subprocess.run(['docker', 'exec', NAME, 'pg_isready', '-h', '/tmp', '-U', 'postgres'], capture_output=True)
            if ready.returncode == 0:
                break
            time.sleep(0.1)
        else:
            raise RuntimeError('DATABASE_NOT_READY')
        checked(psql('-c', 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE ROLE supabase_admin; DROP SCHEMA public;'), 'ROLES')
        checked(psql('--single-transaction', '-f', '/restore/restore-pre-data.sql'), 'PRE_DATA_RESTORE')
        checked(psql('--single-transaction', '-f', '/backup/pre-phase3-20261104-data.sql'), 'DATA_RESTORE')
        checked(psql('--single-transaction', '-f', '/restore/restore-post-data.sql'), 'POST_DATA_RESTORE')
        actual_not_valid = checked(psql('-c', "SELECT conname FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname IN ('public','supabase_migrations') AND NOT convalidated ORDER BY conname;"), 'CONSTRAINT_STATE').splitlines()
        assert actual_not_valid == expected_not_valid, 'CONSTRAINT_VALIDITY_CHANGED'
        report['preservedNotValidConstraints'] = actual_not_valid
        for table, columns, payload in blocks:
            expected = payload.splitlines()
            actual = checked(psql('-c', f'COPY {table} {columns} TO STDOUT;'), 'COPY_VERIFY').splitlines()
            assert len(expected) == len(actual) and digest(expected) == digest(actual), 'COPY_MISMATCH_' + table
            report['tables'].append({'table': table, 'rows': len(actual), 'contentMatches': True})
        print('BACKUP_HASHES_AND_ALL_TABLE_CONTENTS_VERIFIED', flush=True)
        checked(psql('-c', """BEGIN;
          DO $$ BEGIN
            BEGIN
              INSERT INTO public.activity_events(user_id,event_name,properties)
                VALUES (gen_random_uuid()::text,'mindmap_viewed','{}');
              RAISE EXCEPTION 'LEGACY_NEW_WRITE_ACCEPTED';
            EXCEPTION WHEN check_violation THEN NULL;
            END;
            BEGIN
              INSERT INTO public.activity_events(user_id,event_name,properties)
                VALUES (gen_random_uuid()::text,'theme_renamed','{}');
              RAISE EXCEPTION 'INVALID_PROPERTIES_ACCEPTED';
            EXCEPTION WHEN check_violation THEN NULL;
            END;
            INSERT INTO public.activity_events(user_id,event_name,properties)
              VALUES (gen_random_uuid()::text,'theme_renamed','{"platform":"desktop","theme_id":"restore-test"}');
          END $$;
          ROLLBACK;"""), 'NEW_WRITE_CONSTRAINTS')
        report['newWriteConstraintsEnforced'] = True
        # This snapshot predates editing/retry; apply only that incremental migration.
        checked(psql('-f', '/sql/migrations/20261104001000_phase_3_note_editing_retry.sql'), 'POST_RESTORE_MIGRATION')
        for name in ['phase-3-acceptance.sql', 'phase-3-organization.sql', 'phase-3-graph.sql', 'phase-3-note-editing-retry.sql']:
            checked(psql('-f', '/sql/verification/' + name), 'POST_RESTORE_' + name)
        report['passed'] = True
        report['postRestoreVerification'] = 'four_sql_suites_passed'
    finally:
        if started:
            report['cleanup'] = subprocess.run(['docker', 'rm', '-f', NAME], capture_output=True).returncode == 0
        (OUT / 'result.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
    assert report['cleanup'], 'CONTAINER_CLEANUP_FAILED'
    print('PHASE_3_DATA_RESTORE_VERIFICATION_PASSED', flush=True)

if __name__ == '__main__':
    main()

"""Offline aggregate audit only; preserve all historical rows and constraints."""
from pathlib import Path
import hashlib
import importlib.util
import json
import re
import subprocess
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('restore_helpers', ROOT / 'scripts/verify-phase3-restore.py')
db = importlib.util.module_from_spec(spec)
spec.loader.exec_module(db)
db.NAME = 'aha-p3-event-audit-' + uuid.uuid4().hex
db.OUT = ROOT / '.local/phase-3-event-audit'

def main():
    db.OUT.mkdir(parents=True, exist_ok=True)
    (db.OUT / '.gitignore').write_text('*\n', encoding='utf-8')
    report = {'source': '20261104_pre_editing_test_backup', 'network': 'none', 'cleanup': False, 'groups': []}
    started = False
    try:
        manifest = json.loads((db.BACKUP / 'manifest-20261104.json').read_text(encoding='utf-8'))
        assert manifest['projectRef'] == 'uexltlhwawgeywrcqrjf'
        for entry in manifest['files']:
            payload = (db.BACKUP / entry['file']).read_bytes()
            assert hashlib.sha256(payload).hexdigest() == entry['sha256'] and len(payload) == entry['bytes']
        schema = (db.BACKUP / 'pre-phase3-20261104-schema.sql').read_text(encoding='utf-8')
        constraint = re.search(r'ADD CONSTRAINT activity_events_phase_1_event_name_check CHECK (.*?) NOT VALID;', schema, re.S)
        assert constraint
        allowed = re.findall(r"'([a-z_]+)'::text", constraint.group(1))
        data = (db.BACKUP / 'pre-phase3-20261104-data.sql').read_text(encoding='utf-8')
        block = re.search(r'^COPY public\.activity_events (\([^\n]+\)) FROM stdin;\n(.*?)^\\\.$', data, re.M | re.S)
        assert block and allowed
        db.checked(['docker', 'run', '-d', '--rm', '--pull=never', '--network=none', '--user=postgres', '--name', db.NAME,
            '--mount', f'type=bind,source={db.BACKUP},target=/backup,readonly', '--entrypoint', '/bin/sh', db.IMAGE, '-c',
            "initdb -D /tmp/p3-pg -A trust >/tmp/p3-init.log && exec postgres -D /tmp/p3-pg -h '' -k /tmp"], 'CONTAINER_START')
        started = True
        for _ in range(60):
            if subprocess.run(['docker','exec',db.NAME,'pg_isready','-h','/tmp','-U','postgres'],capture_output=True).returncode == 0:
                break
            time.sleep(0.1)
        else:
            raise RuntimeError('DATABASE_NOT_READY')
        db.checked(db.psql('-c', 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE ROLE supabase_admin; DROP SCHEMA public;'), 'ROLES')
        db.checked(db.psql('--single-transaction','-f','/backup/pre-phase3-20261104-schema.sql'), 'SCHEMA')
        db.checked(db.psql('-c', 'CREATE SCHEMA audit; CREATE TABLE audit.activity_events (LIKE public.activity_events);'), 'AUDIT_TABLE')
        # This staging table intentionally has no event CHECKs or triggers. The
        # restored public tables and original backup remain unchanged.
        command = db.psql('-c', 'COPY audit.activity_events ' + block.group(1) + ' FROM STDIN;')
        command.insert(2, '-i')
        copied = subprocess.run(command, input=block.group(2).encode('utf-8'), capture_output=True, timeout=30)
        if copied.returncode:
            raise RuntimeError('AUDIT_COPY_FAILED')
        allowed_sql = ','.join("'" + item + "'" for item in allowed)
        query = f"""SELECT coalesce(jsonb_agg(to_jsonb(s)), '[]') FROM (
          SELECT event_name AS event_type, count(*) AS total,
            count(*) FILTER (WHERE event_name NOT IN ({allowed_sql})) AS invalid_name,
            count(*) FILTER (WHERE public.phase_1_valid_activity_event_properties(event_name,properties) IS FALSE) AS invalid_properties,
            count(*) FILTER (WHERE public.phase_1_valid_activity_event_properties(event_name,properties) IS NULL) AS null_properties_result
          FROM audit.activity_events GROUP BY event_name ORDER BY event_name) s"""
        groups = json.loads(db.checked(db.psql('-c',query), 'AGGREGATE'))
        for group in groups:
            # Only enum-like labels can leave the isolated database.
            if not re.fullmatch(r'[a-z][a-z_0-9]{0,99}', group['event_type'] or ''):
                group['event_type'] = '[non_enum_label_redacted]'
        report['groups'] = groups
        report['total'] = sum(group['total'] for group in groups)
        assert report['total'] == len(block.group(2).splitlines())
        report['passed'] = True
    finally:
        if started:
            report['cleanup'] = subprocess.run(['docker','rm','-f',db.NAME],capture_output=True).returncode == 0
        (db.OUT / 'result.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    assert report['cleanup']
    print(json.dumps(report, indent=2))

if __name__ == '__main__':
    main()

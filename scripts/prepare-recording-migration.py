"""Pinned preview backup and exact voice-source migration dry-run. Never applies SQL."""
from pathlib import Path
from datetime import datetime, timezone
import json
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
PROJECT = 'uexltlhwawgeywrcqrjf'
OUT = ROOT / '.local/recording-backups'
STAMP = '20261205'
MIGRATION = '20261205000000_recording_voice_source.sql'


def main():
    global OUT
    if (ROOT / 'supabase/.temp/project-ref').read_text(encoding='utf-8').strip() != PROJECT:
        raise RuntimeError('Linked project differs from pinned TEST target')
    # Preserve every earlier artifact, including a dump whose parent timed out.
    OUT = OUT / ('attempt-' + datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ'))
    OUT.mkdir(parents=True, exist_ok=False)
    print('RECORDING_BACKUP_ATTEMPT ' + OUT.name, flush=True)
    plan_path = OUT / 'private-dump-plan.txt'
    plan = subprocess.run(['supabase', 'db', 'dump', '--linked', '--project-ref', PROJECT,
        '--schema', 'public,supabase_migrations', '--dry-run'], cwd=ROOT, capture_output=True,
        text=True, encoding='utf-8', timeout=90)
    if plan.returncode:
        (OUT / 'private-plan-error.txt').write_text(plan.stderr, encoding='utf-8')
        raise RuntimeError('TEST backup plan failed; diagnostic saved privately')
    plan_path.write_text(plan.stdout, encoding='utf-8')
    try:
        for kind in ('schema', 'data'):
            print('RECORDING_BACKUP_' + kind.upper() + '_STARTED', flush=True)
            try:
                result = subprocess.run([sys.executable, str(ROOT / 'scripts/backup-phase3-existing-image.py'),
                    str(OUT), str(plan_path), str(ROOT / 'supabase/.temp/pooler-url'), STAMP, '--' + kind + '-only'],
                    cwd=ROOT, capture_output=True, text=True, timeout=240)
            except subprocess.TimeoutExpired:
                # The Docker child may outlive the helper. Never retry or accept its partial dump automatically.
                (OUT / 'backup-status.json').write_text(json.dumps({'stage': kind, 'timeout': True,
                    'requiresResidualProcessCheck': True}), encoding='utf-8')
                raise RuntimeError('TEST ' + kind + ' backup timed out; inspect residual task before retrying') from None
            if result.returncode:
                (OUT / ('private-' + kind + '-backup-error.txt')).write_text(result.stderr, encoding='utf-8')
                raise RuntimeError('TEST ' + kind + ' backup failed; diagnostic saved privately')
            print('RECORDING_BACKUP_' + kind.upper() + '_PASSED', flush=True)
    finally:
        plan_path.unlink(missing_ok=True)
    # The existing helper validates dump completion, size and SHA-256 before this manifest.
    manifest = json.loads((OUT / f'manifest-{STAMP}.json').read_text(encoding='utf-8'))
    expected_files = {f'pre-phase3-{STAMP}-{kind}.sql' for kind in ('schema', 'data')}
    if manifest.get('projectRef') != PROJECT or {entry['file'] for entry in manifest['files']} != expected_files:
        raise RuntimeError('TEST backup manifest does not cover both expected dumps')
    print('RECORDING_MIGRATION_DRY_RUN_STARTED', flush=True)
    dry_run = subprocess.run(['supabase', 'db', 'push', '--linked', '--dry-run'], cwd=ROOT,
        capture_output=True, text=True, encoding='utf-8', timeout=90)
    combined = dry_run.stdout + dry_run.stderr
    (OUT / 'private-migration-dry-run.log').write_text(combined, encoding='utf-8')
    pending = set(re.findall(r'\b\d{14}_[A-Za-z0-9_]+\.sql\b', combined))
    if dry_run.returncode or pending != {MIGRATION}:
        raise RuntimeError('TEST migration dry-run failed or unexpected pending migrations; stop for review')
    print('RECORDING_TEST_BACKUP_AND_EXACT_DRY_RUN_PASSED', flush=True)


if __name__ == '__main__':
    main()

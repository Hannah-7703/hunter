"""Back up the pinned TEST project, then dry-run the one Phase 4 migration.

Never prints the private pg_dump plan, credentials, or database content.
Uses the existing backup helper and installed PostgreSQL image; never applies SQL.
"""
from pathlib import Path
import json
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
PROJECT = 'uexltlhwawgeywrcqrjf'
OUT = ROOT / '.local/phase-4-backups'

def main():
    if (ROOT / 'supabase/.temp/project-ref').read_text(encoding='utf-8').strip() != PROJECT:
        raise RuntimeError('Linked project differs from the pinned TEST target')
    OUT.mkdir(parents=True, exist_ok=True)
    plan_path = OUT / 'private-dump-plan.txt'
    if (OUT / 'manifest-20261125.json').exists():
        raise RuntimeError('A backup already exists; preserve it and inspect before another run')
    plan = subprocess.run(['supabase', 'db', 'dump', '--linked', '--project-ref', PROJECT,
        '--schema', 'public,supabase_migrations', '--dry-run'], cwd=ROOT, capture_output=True, text=True, encoding='utf-8', timeout=90)
    if plan.returncode:
        (OUT / 'private-dump-error.txt').write_text(plan.stderr, encoding='utf-8')
        raise RuntimeError('TEST backup plan failed; private diagnostic saved locally')
    plan_path.write_text(plan.stdout, encoding='utf-8')
    try:
        result = subprocess.run([sys.executable, str(ROOT / 'scripts/backup-phase3-existing-image.py'), str(OUT),
            str(plan_path), str(ROOT / 'supabase/.temp/pooler-url'), '20261125'], cwd=ROOT, capture_output=True, text=True, timeout=180)
        if result.returncode:
            (OUT / 'private-backup-error.txt').write_text(result.stderr, encoding='utf-8')
            raise RuntimeError('TEST backup failed; private diagnostic saved locally')
    finally:
        plan_path.unlink(missing_ok=True)
    manifest = json.loads((OUT / 'manifest-20261125.json').read_text(encoding='utf-8'))
    print(json.dumps(manifest, ensure_ascii=False), flush=True)
    dry_run = subprocess.run(['supabase', 'db', 'push', '--linked', '--dry-run'], cwd=ROOT, capture_output=True, text=True, encoding='utf-8', timeout=90)
    combined = dry_run.stdout + dry_run.stderr
    (OUT / 'migration-dry-run.log').write_text(combined, encoding='utf-8')
    if dry_run.returncode:
        raise RuntimeError('TEST migration dry-run failed; diagnostic saved locally')
    if '20261125000000' not in combined:
        raise RuntimeError('Dry-run did not identify the expected Phase 4 migration')
    print('PHASE_4_BACKUP_AND_DRY_RUN_PASSED', flush=True)

if __name__ == '__main__':
    main()

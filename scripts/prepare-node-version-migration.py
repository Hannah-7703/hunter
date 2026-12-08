"""Back up the pinned TEST database and dry-run the node-version migration."""
from pathlib import Path
import json
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
PROJECT = 'uexltlhwawgeywrcqrjf'
OUT = ROOT / '.local/node-version-backups'
STAMP = '20261126'
MIGRATION = '20261126000000_node_versions_and_detail_order.sql'

def main():
    if (ROOT / 'supabase/.temp/project-ref').read_text(encoding='utf-8').strip() != PROJECT:
        raise RuntimeError('Linked project differs from the pinned TEST target')
    if (OUT / f'manifest-{STAMP}.json').exists():
        raise RuntimeError('Backup already exists; preserve and inspect it before another run')
    OUT.mkdir(parents=True, exist_ok=True)
    plan_path = OUT / 'private-dump-plan.txt'
    plan = subprocess.run(['supabase', 'db', 'dump', '--linked', '--project-ref', PROJECT,
        '--schema', 'public,supabase_migrations', '--dry-run'], cwd=ROOT, capture_output=True, text=True, encoding='utf-8', timeout=90)
    if plan.returncode:
        (OUT / 'private-dump-error.txt').write_text(plan.stderr, encoding='utf-8')
        raise RuntimeError('TEST backup plan failed; private diagnostic saved locally')
    plan_path.write_text(plan.stdout, encoding='utf-8')
    try:
        result = subprocess.run([sys.executable, str(ROOT / 'scripts/backup-phase3-existing-image.py'), str(OUT),
            str(plan_path), str(ROOT / 'supabase/.temp/pooler-url'), STAMP], cwd=ROOT, capture_output=True, text=True, timeout=180)
        if result.returncode:
            (OUT / 'private-backup-error.txt').write_text(result.stderr, encoding='utf-8')
            raise RuntimeError('TEST backup failed; private diagnostic saved locally')
    finally:
        plan_path.unlink(missing_ok=True)
    manifest = json.loads((OUT / f'manifest-{STAMP}.json').read_text(encoding='utf-8'))
    print(json.dumps(manifest, ensure_ascii=False), flush=True)
    dry_run = subprocess.run(['supabase', 'db', 'push', '--linked', '--dry-run'], cwd=ROOT,
        capture_output=True, text=True, encoding='utf-8', timeout=90)
    combined = dry_run.stdout + dry_run.stderr
    (OUT / 'migration-dry-run.log').write_text(combined, encoding='utf-8')
    if dry_run.returncode or MIGRATION not in combined:
        raise RuntimeError('TEST migration dry-run failed or unexpected migration set; diagnostic saved locally')
    print('NODE_VERSION_BACKUP_AND_DRY_RUN_PASSED', flush=True)

if __name__ == '__main__':
    main()

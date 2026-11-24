"""Use the already-installed pg_dump image with a private Supabase dry-run plan.

Never executes plan shell code or prints credentials. Target is pinned to TEST.
"""
import hashlib
import json
import os
import re
from pathlib import Path
import shlex
import subprocess
import sys
from urllib.parse import unquote, urlparse

PROJECT_REF = "uexltlhwawgeywrcqrjf"
IMAGE = "public.ecr.aws/supabase/postgres:17.6.1.155"
ENV_KEYS = {"PGHOST", "PGPORT", "PGUSER", "PGPASSWORD", "PGDATABASE"}


def main():
    backup_dir = Path(sys.argv[1]).resolve()
    remaining = sys.argv[4:]
    backup_label = "20261104"
    if remaining and re.fullmatch(r"\d{8}", remaining[0]):
        backup_label = remaining.pop(0)
    mode = remaining
    single_kind = None
    if mode in (["--schema-only"], ["--data-only"]):
        single_kind = "schema" if mode[0] == "--schema-only" else "data"
    elif mode not in ([], ["--reuse-schema"]) and not (
        len(mode) == 2 and mode[0] == "--reuse-schema" and re.fullmatch(r"[0-9a-fA-F]{64}", mode[1])
    ):
        raise RuntimeError("Unsupported backup mode")
    reuse_schema = mode == ["--reuse-schema"] or (len(mode) == 2 and mode[0] == "--reuse-schema")
    expected_schema_hash = mode[1].lower() if len(mode) == 2 else "2c227f3c296eed8bb66768f5c5d810320d2ef830ed3a415081b34f70092b88d3"
    plan_bytes = Path(sys.argv[2]).read_bytes()
    if plan_bytes.startswith(b"\xff\xfe") or plan_bytes.startswith(b"\xfe\xff"):
        plan = plan_bytes.decode("utf-16")
    else:
        plan = plan_bytes.decode("utf-8-sig")
    if not re.search(r"--role(?:=|\s+)(['\"]?)postgres\1", plan):
        raise RuntimeError("CLI plan does not confirm the expected postgres role switch")
    connection = {}
    for line in plan.splitlines():
        if line.startswith("export "):
            parts = shlex.split(line)
            if len(parts) == 2 and "=" in parts[1]:
                name, value = parts[1].split("=", 1)
                if name in ENV_KEYS:
                    connection[name] = value
    if set(connection) != ENV_KEYS:
        raise RuntimeError("Private plan does not contain all expected connection fields")
    if not any(PROJECT_REF in connection[key] for key in ("PGHOST", "PGUSER")):
        raise RuntimeError("Private plan target does not match the confirmed TEST project")
    pooler_arg = sys.argv[3]
    if pooler_arg.endswith(".pooler.supabase.com"):
        pooler_host = pooler_arg
        pooler_port = 5432
    else:
        pooler = urlparse(Path(pooler_arg).read_text(encoding="utf-8-sig").strip())
        if pooler.scheme not in ("postgres", "postgresql") or not pooler.hostname or not pooler.hostname.endswith(".pooler.supabase.com") or pooler.port != 5432:
            raise RuntimeError("Expected a Supabase Session Pooler on port 5432")
        if not unquote(pooler.username or "").endswith("." + PROJECT_REF):
            raise RuntimeError("Session Pooler does not target the confirmed TEST project")
        pooler_host = pooler.hostname
        pooler_port = pooler.port
    # Preserve the freshly-created CLI login role/password; pooler routing adds the project suffix.
    connection["PGHOST"] = pooler_host
    connection["PGPORT"] = str(pooler_port)
    connection["PGUSER"] = connection["PGUSER"].split(".", 1)[0] + "." + PROJECT_REF
    env = {**os.environ, **connection, "PGSSLMODE": "require", "PGCONNECT_TIMEOUT": "20"}
    args = ["docker", "run", "--rm", "--mount", f"type=bind,source={backup_dir},target=/backup"]
    for key in sorted(ENV_KEYS | {"PGSSLMODE", "PGCONNECT_TIMEOUT"}):
        args += ["--env", key]
    # Match the CLI's role switch; preserve ownership and grants for recovery.
    args += ["--entrypoint", "pg_dump", IMAGE, "--role=postgres", "--schema=public", "--schema=supabase_migrations"]
    evidence = []
    for kind in ((single_kind,) if single_kind else ("schema", "data")):
        filename = f"pre-phase3-{backup_label}-{kind}.sql"
        path = backup_dir / filename
        if kind == "schema" and reuse_schema:
            payload = path.read_bytes()
            if hashlib.sha256(payload).hexdigest() != expected_schema_hash:
                raise RuntimeError("Preserved schema differs from the verified backup")
        else:
            partial = backup_dir / (filename + ".partial")
            command = args + ["--schema-only" if kind == "schema" else "--data-only", f"--file=/backup/{partial.name}"]
            subprocess.run(command, env=env, check=True)
            payload = partial.read_bytes()
            if payload and b"PostgreSQL database dump complete" in payload:
                partial.replace(path)
        if not payload or b"PostgreSQL database dump complete" not in payload:
            raise RuntimeError(f"Incomplete {kind} backup")
        evidence.append({"file": filename, "bytes": len(payload), "sha256": hashlib.sha256(payload).hexdigest()})
    manifest_path = backup_dir / f"manifest-{backup_label}.json"
    previous = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {}
    merged_files = {entry["file"]: entry for entry in previous.get("files", [])}
    merged_files.update({entry["file"]: entry for entry in evidence})
    manifest = {"projectRef": PROJECT_REF, "image": IMAGE, "serverVersion": "17.6", "connection": "session_pooler", "scope": ["public", "supabase_migrations"], "files": [merged_files[name] for name in sorted(merged_files)]}
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    main()

"""Generate the golden contract corpus from the Python V1.4 implementation.

Usage: uv run --no-sync python tests/golden/generate.py [OUT_DIR]

Every case runs ``devctl`` in a throw-away HOME and records exit code, stdout
and stderr after normalising temp paths and timestamps.  The corpus is the
evidence the TypeScript port (design §17.8) is compared against.  Cases whose
output depends on the real machine (tool versions, PATH) record only the exit
code class and the JSON key structure.
"""

from __future__ import annotations

import dataclasses
import hashlib
import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src"))

SKILL = "---\nname: {n}\nlicense: MIT\n---\n\n# {n}\n"
TS = re.compile(r"\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?")
STAMP = re.compile(r"\d{8}-\d{6}(?:-[0-9a-f]{4,8})?")
# (name, argv template, mode) ; mode "exact" = compare text, "shape" = JSON keys only
CASES = [
    ("version", ["--version"], "exact"),
    ("modules", ["modules"], "exact"),
    ("help_root", ["--help"], "exact"),
    ("help_skills_scan", ["skills", "scan", "--help"], "exact"),
    ("bad_arg", ["skills", "scan", "--nope"], "exact"),
    ("no_args_noninteractive", [], "exact"),
    ("scan_inventory_json", ["skills", "scan", "--inventory-only", "--no-db", "--json",
                             "--extra", "{H}/sk", "--output-dir", "{H}/rep"], "exact"),
    ("scan_inventory_plain", ["skills", "scan", "--inventory-only", "--no-db", "--plain",
                              "--extra", "{H}/sk", "--output-dir", "{H}/rep2"], "exact"),
    ("scan_inventory_db", ["skills", "scan", "--inventory-only", "--json", "--db-path", "{H}/d.db",
                           "--extra", "{H}/sk", "--output-dir", "{H}/rep3"], "exact"),
    ("reports_json", ["skills", "reports", "--json", "--output-dir", "{H}/rep"], "exact"),
    ("reports_empty", ["skills", "reports", "--json", "--output-dir", "{H}/none"], "exact"),
    ("review_list", ["skills", "review", "list", "--json", "--db-path", "{H}/d.db"], "exact"),
    ("isolate_list", ["skills", "isolate", "list", "--json", "--db-path", "{H}/d.db"], "exact"),
    ("storage_status", ["storage", "status", "--json", "--db-path", "{H}/d.db"], "exact"),
    ("storage_check", ["storage", "check", "--json", "--db-path", "{H}/d.db"], "exact"),
    ("storage_prune_dry", ["storage", "prune", "--dry-run", "--json", "--db-path", "{H}/d.db"], "exact"),
    ("storage_restore_noyes", ["storage", "restore", "--from", "{H}/nope", "--db-path",
                               "{H}/new.db", "--json"], "exact"),
    ("status_json", ["status", "--json", "--db-path", "{H}/d.db"], "exact"),
    ("jar_check", ["java", "jar-check", "{H}/x.jar", "--json"], "exact"),
    ("project_doctor", ["project", "doctor", "--root", "{H}/proj", "--json"], "exact"),
    ("git_status", ["git", "status", "--root", "{H}/proj", "--json"], "exact"),
    ("network_proxy", ["network", "proxy", "--json"], "shape"),
    ("security_permissions", ["security", "permissions", "--json"], "shape"),
    ("mac_doctor", ["mac", "doctor", "--json"], "shape"),
    ("postgres_doctor", ["postgres", "doctor", "--json"], "shape"),
    ("agent_list", ["agent", "list", "--json"], "shape"),
    ("package_list", ["package", "list", "--json"], "shape"),
    ("doctor_json", ["doctor", "--json"], "shape"),
]


def norm(text: str, home: str) -> str:
    text = text.replace(home, "<HOME>").replace(os.path.realpath(home), "<HOME>")
    text = TS.sub("<TS>", text)
    return STAMP.sub("<STAMP>", text)


def shape(text: str):
    def walk(v):
        if isinstance(v, dict):
            return {k: walk(x) for k, x in sorted(v.items())}
        if isinstance(v, list):
            return [walk(v[0])] if v else []
        return type(v).__name__

    try:
        return walk(json.loads(text))
    except ValueError:
        return "not-json"


def run(argv: list[str], home: str) -> dict:
    env = {"HOME": home, "DEVKIT_HOME": home, "PATH": "/usr/bin:/bin", "CI": "", "NO_COLOR": "1",
           "LC_ALL": "C.UTF-8", "TERM": "dumb"}
    venv_exe = Path(sys.executable).parent / "devctl"
    exe = [str(venv_exe if venv_exe.is_file() else ROOT / ".venv/bin/devctl")]
    p = subprocess.run(exe + argv, env=env, capture_output=True, text=True, stdin=subprocess.DEVNULL,
                       timeout=120, cwd=home)
    return {"exit": p.returncode, "stdout": p.stdout, "stderr": p.stderr}


def schema_dump(db: Path) -> list[list[str]]:
    con = sqlite3.connect(db)
    rows = con.execute("select type,name,sql from sqlite_master where name not like 'sqlite_%' order by 1,2").fetchall()
    mig = con.execute("select version,checksum from schema_migrations order by 1").fetchall()
    con.close()
    return [list(map(str, r)) for r in rows] + [["migration", str(v), c] for v, c in mig]


def parser_corpus() -> dict:
    from devkit.modules.skills.parsers import parse_cisco, parse_nvidia

    sys.path.insert(0, str(ROOT / "tests"))
    from skill_helpers import EXIT_CODES, fixture_bytes

    def ser(o):
        if dataclasses.is_dataclass(o) and not isinstance(o, type):
            return {f.name: ser(getattr(o, f.name)) for f in dataclasses.fields(o)}
        if isinstance(o, (list, tuple, set, frozenset)):
            items = [ser(x) for x in o]
            return sorted(items, key=json.dumps) if isinstance(o, (set, frozenset)) else items
        if isinstance(o, dict):
            return {str(k): ser(v) for k, v in o.items()}
        if hasattr(o, "value") and hasattr(o, "name") and not isinstance(o, (str, int, float)):
            return o.value
        if isinstance(o, Path):
            return str(o)
        return o

    out = {}
    for name, code in sorted(EXIT_CODES.items()):
        fn = parse_cisco if name.startswith("cisco") else parse_nvidia
        out[name] = {"exit": code, "sha256": hashlib.sha256(fixture_bytes(name)).hexdigest(),
                     "parsed": ser(fn(fixture_bytes(name), code, content_hash="content-" + name))}
    return out


def main() -> int:
    out = Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / "tests/golden/corpus")
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        home = os.path.realpath(tmp)
        for name in ("alpha", "beta"):
            d = Path(home, "sk", name)
            d.mkdir(parents=True)
            (d / "SKILL.md").write_text(SKILL.format(n=name), encoding="utf-8")
        (Path(home, "sk", "beta-copy")).mkdir()
        (Path(home, "sk", "beta-copy", "SKILL.md")).write_text(SKILL.format(n="beta"), encoding="utf-8")
        Path(home, "proj").mkdir()
        Path(home, "proj", "pom.xml").write_text("<project/>", encoding="utf-8")
        Path(home, "x.jar").write_bytes(b"not a jar")
        Path(home, ".config/devkit").mkdir(parents=True)
        cases = {}
        for name, argv, mode in CASES:
            r = run([a.replace("{H}", home) for a in argv], home)
            if mode == "shape":
                cases[name] = {"mode": "shape", "argv": argv, "exit_class": min(r["exit"], 1),
                               "stdout_shape": shape(r["stdout"])}
            else:
                cases[name] = {"mode": "exact", "argv": argv, "exit": r["exit"],
                               "stdout": norm(r["stdout"], home), "stderr": norm(r["stderr"], home)}
        r = run(["storage", "backup", "--db-path", f"{home}/d.db", "--json"], home)
        backup = json.loads(r["stdout"]) if r["stdout"].strip().startswith(("{", "[")) else {}
        cases["storage_backup"] = {"mode": "exact", "argv": ["storage", "backup"], "exit": r["exit"],
                                   "stdout": norm(r["stdout"], home), "stderr": norm(r["stderr"], home)}
        reports = sorted(p.name for p in Path(home, "rep").glob("*"))
        db = Path(home, "d.db")
        corpus = {
            "generated_by": "python devctl (src/devkit) V1.4",
            "cases": cases,
            "report_file_kinds": sorted({STAMP.sub("<STAMP>", n) for n in reports}),
            "schema": schema_dump(db) if db.exists() else [],
            "parsers": parser_corpus(),
            "migration_sha256": {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                                 for p in sorted((ROOT / "src/devkit/migrations").glob("*.sql"))},
        }
        del backup
    (out / "corpus.json").write_text(json.dumps(corpus, ensure_ascii=False, indent=1, sort_keys=True) + "\n",
                                     encoding="utf-8")
    print(f"wrote {out/'corpus.json'}: {len(cases)} cases, {len(corpus['parsers'])} parser fixtures")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

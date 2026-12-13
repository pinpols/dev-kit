import argparse
import json
import shutil
from dataclasses import asdict
from pathlib import Path
from devkit import __version__
from devkit.core.status import Check


def main(argv=None):
    parser = argparse.ArgumentParser(prog='devctl', description='DevKit 本地开发维护工具 · 工程骨架')
    parser.add_argument('--version', action='version', version=__version__)
    sub = parser.add_subparsers(dest='command', required=True)
    doctor = sub.add_parser('doctor', help='轻量只读环境探测')
    mode = doctor.add_mutually_exclusive_group()
    mode.add_argument('--plain', action='store_true')
    mode.add_argument('--json', action='store_true')
    doctor.add_argument('--report', action='store_true', help='生成 MD / HTML / CSV')
    doctor.add_argument('--output-dir', default='~/Downloads')
    storage = sub.add_parser('storage', help='SQLite 只读探测')
    storage.add_argument('action', choices=['check'])
    storage.add_argument('--db-path', default='~/.local/share/devkit/devkit.db')
    sub.add_parser('modules', help='显示规划模块及实施状态')
    args = parser.parse_args(argv)
    if args.command == 'modules':
        print('skills: legacy snapshot (W1 pending)')
        print('agent package git security java postgres mac network backup project: planned')
        return 0
    if args.command == 'storage':
        import sqlite3
        from devkit.core.storage import check
        try:
            result = check(Path(args.db_path).expanduser())
        except sqlite3.Error as exc:
            print(f'ERROR: {exc}')
            return 3
        print(result)
        return 0 if result == 'ok' else 3
    rows = [Check(name, 'OK' if shutil.which(name) else 'WARN', 'available' if shutil.which(name) else 'not found') for name in ['python3', 'uv', 'git', 'java', 'mvn', 'node', 'psql', 'skill-scanner', 'skillspector']]
    path = None
    if args.report:
        from devkit.core.report import write_report
        path = write_report(rows, Path(args.output_dir).expanduser())
    if args.json:
        print(json.dumps({'checks': [asdict(r) for r in rows], 'report': str(path) if path else None}, ensure_ascii=False))
    else:
        from devkit.ui.console import show
        show(rows, args.plain)
        if path:
            print(f'📄 {path / "index.html"}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())

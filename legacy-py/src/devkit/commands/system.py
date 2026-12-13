import shutil
import sqlite3
from contextlib import closing
from dataclasses import asdict
from pathlib import Path

from devkit.core.result import Result
from devkit.core.status import Check


def register(sub) -> None:
    doctor = sub.add_parser("doctor", help="轻量只读环境探测")
    doctor.set_defaults(handler=diagnose)
    mode = doctor.add_mutually_exclusive_group()
    mode.add_argument("--plain", action="store_true")
    mode.add_argument("--json", action="store_true")
    doctor.add_argument("--report", action="store_true")
    doctor.add_argument("--output-dir")
    status = sub.add_parser("status", help="只读查看上一次 Skills 任务摘要")
    status.add_argument("--db-path")
    status.add_argument("--json", action="store_true")
    status.set_defaults(handler=history)
    storage = sub.add_parser("storage", help="SQLite 检查、快照和恢复到新文件")
    actions = storage.add_subparsers(dest="action", required=True)
    actions_help = {
        "check": "SQLite 完整性快检",
        "status": "库版本与最近备份",
        "backup": "创建一致性快照",
        "restore": "恢复快照到新文件",
        "prune": "预览过期缓存数量",
    }
    for name, description in actions_help.items():
        parser = actions.add_parser(name, help=description)
        parser.set_defaults(handler=store, requires_yes=name == "restore")
        parser.add_argument("--db-path", help="数据库路径，恢复时指定不存在的新文件")
        parser.add_argument("--json", action="store_true")
        if name == "restore":
            parser.add_argument("--from", dest="source", required=True)
            parser.add_argument("--yes", action="store_true")
        if name == "prune":
            parser.add_argument("--dry-run", required=True, action="store_true")
    modules = sub.add_parser("modules", help="显示模块及实施状态")
    modules.set_defaults(handler=listing)
    modules.add_argument("--json", action="store_true")


def listing(args) -> Result:
    details = args.modules
    return Result(
        details, "\n".join(f"{name}: {value}" for name, value in details.items())
    )


def diagnose(args) -> Result:
    names = "python3 uv git java mvn node psql skill-scanner skillspector".split()
    rows = []
    for name in names:
        available = bool(shutil.which(name))
        rows.append(
            Check(
                name,
                "OK" if available else "WARN",
                "available" if available else "not found",
            )
        )
    return present(args, rows, doctor=True)


def present(args, rows: list[Check], doctor: bool = False) -> Result:
    code = (
        0
        if doctor
        else (
            3
            if any(c.status == "ERROR" for c in rows)
            else 1
            if any(c.status == "WARN" for c in rows)
            else 0
        )
    )
    path = None
    if args.report:
        from devkit.core.report import write_report

        path = write_report(
            rows, Path(args.output_dir).expanduser(), module=args.command
        )

    def display():
        from devkit.ui.console import show

        show(rows, args.plain)
        if path:
            print(path / "index.html")

    return Result(
        {
            "schema_version": "1.0",
            "checks": [asdict(r) for r in rows],
            "report": str(path) if path else None,
        },
        display,
        code=code,
    )


def store(args) -> Result:
    from devkit.core import storage

    path = Path(args.db_path).expanduser()
    if args.action == "check":
        state = storage.check(path)
        return Result({"status": state}, state, 0 if state == "ok" else 3)
    if args.action == "restore":
        restored = storage.restore(
            Path(args.source).expanduser(), path, confirmed=args.yes
        )
        return Result({"restored": str(restored)}, str(restored))
    if not path.is_file():
        return Result({"status": "not initialized"}, "not initialized", 3)
    with closing(
        sqlite3.connect(
            path.resolve().as_uri() + "?mode=ro",
            uri=True,
            timeout=args.busy_timeout_ms / 1000,
        )
    ) as conn:
        version = conn.execute("SELECT max(version) FROM schema_migrations").fetchone()[
            0
        ]
        if args.action == "backup":
            target = storage.snapshot(conn, storage.backup_path(path))
            return Result({"backup": str(target)}, str(target))
        if args.action == "prune":
            count = conn.execute(
                "SELECT count(*) FROM scan_cache WHERE julianday(expires_at)<=julianday('now')"
            ).fetchone()[0]
            return Result(
                {"expired": count, "dry_run": True}, f"过期缓存 {count} 条，未删除"
            )
        folder = path.parent / "backups"
        latest = max(
            (f.name for f in folder.glob("*.db") if f.name.startswith(path.name + "-")),
            default=None,
        )
        data = {
            "schema": version,
            "bytes": path.stat().st_size,
            "last_backup": latest,
            "status": storage.check(path),
        }
        return Result(
            data,
            "\n".join(f"{k}: {v}" for k, v in data.items()),
            0 if data["status"] == "ok" else 3,
        )


def history(args) -> Result:
    from devkit.core.summary import describe, latest

    data = latest(Path(args.db_path).expanduser())
    return Result(
        data, describe(data), 3 if data["state"] in {"busy", "incomplete"} else 0
    )

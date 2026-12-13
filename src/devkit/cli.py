import argparse
import json
import shutil
import sys
import webbrowser
from dataclasses import asdict
from pathlib import Path

from devkit import __version__
from devkit.core.status import Check

DEFAULT_DB = "~/.local/share/devkit/devkit.db"


def _positive(value: str) -> int:
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("must be >= 1")
    return number


def _add_skills_parser(sub) -> None:
    skills = sub.add_parser("skills", help="Skills 安全审计（双引擎、只读、可复核）")
    actions = skills.add_subparsers(dest="skills_command", required=True)

    scan = actions.add_parser("scan", help="发现并扫描 Skills，生成 MD/HTML/CSV 报告")
    mode = scan.add_mutually_exclusive_group()
    mode.add_argument("--plain", action="store_true", help="纯文本终端输出")
    mode.add_argument("--json", action="store_true", help="输出运行 JSON")
    scan.add_argument("--inventory-only", action="store_true", help="只盘点，不调用扫描器")
    scan.add_argument(
        "--verbose", "-v", action="store_true",
        help="显示规则、文件行号、复核 fingerprint 与证据路径",
    )
    scan.add_argument("--engine", action="append", choices=["cisco", "nvidia"], dest="engines")
    scan.add_argument("--jobs", type=_positive, default=4)
    scan.add_argument("--timeout", type=_positive, default=180)
    scan.add_argument("--cache-ttl-days", type=_positive, default=7)
    scan.add_argument("--no-cache", action="store_true", help="不读也不写扫描缓存")
    scan.add_argument("--refresh", action="store_true", help="忽略已有缓存并重扫")
    scan.add_argument("--no-db", action="store_true", help="不使用 SQLite（无缓存/复核）")
    scan.add_argument("--db-path", default=DEFAULT_DB)
    scan.add_argument("--output-dir", default="~/Downloads")
    scan.add_argument("--extra", action="append", default=[], help="额外 Skill 根目录")
    scan.add_argument("--limit", type=int, default=None, help="仅扫描前 N 个内容唯一项")
    open_group = scan.add_mutually_exclusive_group()
    open_group.add_argument("--open", action="store_true", help="生成后打开 HTML")
    open_group.add_argument("--no-open", action="store_true", help="不打开报告（默认）")

    review = actions.add_parser("review", help="人工复核与精确误报管理")
    review_actions = review.add_subparsers(dest="review_command", required=True)
    review_list = review_actions.add_parser("list", help="列出复核记录")
    review_list.add_argument("--json", action="store_true")
    review_list.add_argument("--db-path", default=DEFAULT_DB)
    review_set = review_actions.add_parser("set", help="按 finding fingerprint 写入复核")
    review_set.add_argument("--fingerprint", required=True)
    review_set.add_argument(
        "--status",
        required=True,
        choices=[
            "ACKNOWLEDGED",
            "CONFIRMED_RISK",
            "FALSE_POSITIVE",
            "ACCEPTED_RISK",
            "MITIGATED",
        ],
    )
    review_set.add_argument("--note", required=True)
    review_set.add_argument("--reviewer", default=None)
    review_set.add_argument("--expires-days", type=_positive, default=None)
    review_set.add_argument("--json", action="store_true")
    review_set.add_argument("--db-path", default=DEFAULT_DB)

    isolate = actions.add_parser("isolate", help="可恢复隔离（计划/执行/恢复，禁止删除）")
    isolate_actions = isolate.add_subparsers(dest="isolate_command", required=True)
    plan = isolate_actions.add_parser("plan", help="生成隔离计划（默认不执行）")
    plan.add_argument("--asset-id", required=True)
    plan.add_argument("--reason", required=True)
    plan.add_argument("--operator", default=None)
    plan.add_argument("--quarantine-dir", default=None)
    plan.add_argument("--extra", action="append", default=[])
    plan.add_argument("--json", action="store_true")
    plan.add_argument("--db-path", default=DEFAULT_DB)
    apply_parser = isolate_actions.add_parser("apply", help="执行隔离计划")
    apply_parser.add_argument("--plan", required=True, help="计划 ID 或 plan JSON 路径")
    apply_parser.add_argument("--yes", action="store_true", help="确认移动；缺省拒绝执行")
    apply_parser.add_argument("--json", action="store_true")
    apply_parser.add_argument("--db-path", default=DEFAULT_DB)
    restore = isolate_actions.add_parser("restore", help="从隔离区恢复")
    restore.add_argument("--id", required=True, dest="isolation_id")
    restore.add_argument("--operator", default=None)
    restore.add_argument("--yes", action="store_true", help="确认恢复；缺省拒绝执行")
    restore.add_argument("--json", action="store_true")
    restore.add_argument("--db-path", default=DEFAULT_DB)
    isolate_list = isolate_actions.add_parser("list", help="列出隔离记录")
    isolate_list.add_argument("--json", action="store_true")
    isolate_list.add_argument("--db-path", default=DEFAULT_DB)


def _operator(value: str | None) -> str:
    if value:
        return value
    import getpass

    try:
        return getpass.getuser()
    except Exception:
        return "unknown"


def _open_db(path: str):
    from devkit.core.db import open_database

    db = open_database(Path(path).expanduser())
    if db is None:
        print("ERROR: SQLite 不可用（路径无权限或数据库损坏）", file=sys.stderr)
    return db


def _skills_scan(args) -> int:
    from devkit.modules.skills.audit import ScanOptions, run_audit
    from devkit.modules.skills.terminal import (
        TerminalProgress,
        show_summary,
    )

    options = ScanOptions(
        output_dir=Path(args.output_dir),
        db_path=None if args.no_db else Path(args.db_path),
        extra=list(args.extra or []),
        jobs=args.jobs,
        timeout=args.timeout,
        no_cache=args.no_cache,
        refresh=args.refresh,
        cache_ttl_days=args.cache_ttl_days,
        engines=list(args.engines or ["cisco", "nvidia"]),
        inventory_only=args.inventory_only,
        limit=args.limit,
        open_report=bool(getattr(args, "open", False)),
        no_open=not getattr(args, "open", False),
    )
    progress = TerminalProgress(plain=args.plain, quiet=args.json)
    try:
        run = run_audit(options, progress=progress)
    except KeyboardInterrupt:
        print("已中断；已完成的证据保留。", file=sys.stderr)
        return 130
    if args.json:
        print(json.dumps(run.to_dict(), ensure_ascii=False, indent=2))
    else:
        show_summary(run, plain=args.plain, verbose=args.verbose)
    if getattr(args, "open", False) and run.report_path:
        try:
            webbrowser.open(Path(run.report_path).as_uri())
        except Exception:
            pass
    return run.exit_code


def _skills_review(args) -> int:
    from devkit.modules.skills.models import ReviewStatus
    from devkit.modules.skills.review import (
        ReviewStore,
        find_finding,
        latest_reviews,
    )

    db = _open_db(args.db_path)
    if db is None:
        return 3
    try:
        if args.review_command == "list":
            records = latest_reviews(db)
            if args.json:
                print(json.dumps(records, ensure_ascii=False, indent=2))
                return 0
            if not records:
                print("没有复核记录。")
                return 0
            for row in records:
                print(
                    f"{row['status']:16} {row['finding_fingerprint'][:16]}  "
                    f"{row['engine']}/{row['rule_id']}  {row.get('finding_title') or ''}"
                )
            return 0

        record = find_finding(db, args.fingerprint)
        if record is None:
            print(
                "ERROR: 未找到该 finding fingerprint 的扫描记录；先运行 skills scan。",
                file=sys.stderr,
            )
            return 2
        store = ReviewStore(db)
        saved = store.set_review(
            finding_fingerprint=args.fingerprint,
            status=ReviewStatus(args.status),
            note=args.note,
            reviewer=_operator(args.reviewer),
            asset_id=record["asset_id"],
            content_hash=record["content_hash"] or "",
            engine=record["engine"],
            rule_id=record["rule_id"],
            engine_version=record["engine_version"],
            rules_fingerprint=record["rules_fingerprint"],
            expires_days=args.expires_days,
        )
        if args.json:
            print(json.dumps(saved.__dict__, ensure_ascii=False, indent=2, default=str))
        else:
            print(
                f"已记录复核 {saved.review_id}：{saved.status.value} "
                f"{saved.engine}/{saved.rule_id}"
            )
        return 0
    finally:
        db.close()


def _skills_isolate(args) -> int:
    from devkit.modules.skills.inventory import load_roots
    from devkit.modules.skills.isolation import (
        DEFAULT_PLANS,
        DEFAULT_QUARANTINE,
        IsolationError,
        apply_plan,
        create_plan,
        list_records,
        restore,
    )

    db = _open_db(args.db_path)
    if db is None:
        return 3
    try:
        if args.isolate_command == "list":
            records = list_records(db)
            if args.json:
                print(json.dumps(records, ensure_ascii=False, indent=2))
                return 0
            if not records:
                print("没有隔离记录。")
                return 0
            for row in records:
                print(
                    f"{row['status']:10} {row['isolation_id']}  {row['real_path']}  "
                    f"-> {row['quarantine_path'] or '(未执行)'}"
                )
            return 0

        if args.isolate_command == "plan":
            roots = [root.path for root in load_roots(extra=list(args.extra or []))]
            quarantine = (
                Path(args.quarantine_dir).expanduser()
                if args.quarantine_dir
                else DEFAULT_QUARANTINE
            )
            try:
                plan = create_plan(
                    db,
                    asset_id=args.asset_id,
                    reason=args.reason,
                    operator=_operator(args.operator),
                    roots=roots,
                    quarantine_root=quarantine,
                )
            except IsolationError as exc:
                print(f"ERROR: {exc}", file=sys.stderr)
                return 2
            if args.json:
                print(json.dumps(plan.to_dict(), ensure_ascii=False, indent=2))
            else:
                print(f"隔离计划：{plan.plan_id}")
                print(f"隔离 ID：{plan.isolation_id}")
                print(f"目标：{plan.real_path}")
                print(f"内容哈希：{plan.expected_hash}")
                print(f"影响 Agent：{', '.join(plan.agents) or '未知'}")
                print(f"别名：{len(plan.aliases)} 个")
                print(f"隔离到：{plan.quarantine_root}/{plan.isolation_id}")
                print("尚未移动任何文件。")
                print(
                    f"执行：devctl skills isolate apply --plan {plan.plan_id} --yes"
                )
                print(
                    f"回滚：devctl skills isolate restore --id {plan.isolation_id} --yes"
                )
            return 0

        if not getattr(args, "yes", False):
            print(
                "ERROR: 需要 --yes 才会执行移动/恢复；未做任何修改。", file=sys.stderr
            )
            return 2
        try:
            if args.isolate_command == "apply":
                candidate = Path(args.plan).expanduser()
                if not candidate.is_file():
                    candidate = DEFAULT_PLANS / (
                        args.plan if args.plan.endswith(".json") else f"{args.plan}.json"
                    )
                if not candidate.is_file():
                    print(f"ERROR: 找不到计划 {args.plan}", file=sys.stderr)
                    return 2
                result = apply_plan(db, candidate)
            else:
                result = restore(
                    db, args.isolation_id, operator=_operator(args.operator)
                )
        except IsolationError as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            return 2
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    finally:
        db.close()


def main(argv=None):
    parser = argparse.ArgumentParser(prog="devctl", description="DevKit 本地开发维护工具")
    parser.add_argument("--version", action="version", version=__version__)
    sub = parser.add_subparsers(dest="command", required=True)

    doctor = sub.add_parser("doctor", help="轻量只读环境探测")
    mode = doctor.add_mutually_exclusive_group()
    mode.add_argument("--plain", action="store_true")
    mode.add_argument("--json", action="store_true")
    doctor.add_argument("--report", action="store_true", help="生成 MD / HTML / CSV")
    doctor.add_argument("--output-dir", default="~/Downloads")

    storage = sub.add_parser("storage", help="SQLite 只读探测")
    storage.add_argument("action", choices=["check"])
    storage.add_argument("--db-path", default=DEFAULT_DB)

    sub.add_parser("modules", help="显示规划模块及实施状态")
    _add_skills_parser(sub)

    args = parser.parse_args(argv)

    if args.command == "modules":
        print("skills: V1.4 audit (scan/review/isolate)")
        print("agent package git security java postgres mac network backup project: planned")
        return 0
    if args.command == "storage":
        import sqlite3

        from devkit.core.storage import check

        try:
            result = check(Path(args.db_path).expanduser())
        except sqlite3.Error as exc:
            print(f"ERROR: {exc}")
            return 3
        print(result)
        return 0 if result == "ok" else 3
    if args.command == "skills":
        if args.skills_command == "scan":
            return _skills_scan(args)
        if args.skills_command == "review":
            return _skills_review(args)
        if args.skills_command == "isolate":
            return _skills_isolate(args)
        parser.error("unknown skills command")
        return 2

    rows = [
        Check(
            name,
            "OK" if shutil.which(name) else "WARN",
            "available" if shutil.which(name) else "not found",
        )
        for name in [
            "python3",
            "uv",
            "git",
            "java",
            "mvn",
            "node",
            "psql",
            "skill-scanner",
            "skillspector",
        ]
    ]
    path = None
    if args.report:
        from devkit.core.report import write_report

        path = write_report(rows, Path(args.output_dir).expanduser())
    if args.json:
        print(
            json.dumps(
                {
                    "checks": [asdict(r) for r in rows],
                    "report": str(path) if path else None,
                },
                ensure_ascii=False,
            )
        )
    else:
        from devkit.ui.console import show

        show(rows, args.plain)
        if path:
            print(f"📄 {path / 'index.html'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

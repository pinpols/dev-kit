import argparse
import sqlite3
import webbrowser
from contextlib import closing, contextmanager
from pathlib import Path

from devkit.core.result import Result, UsageError


def _positive(value: str) -> int:
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("must be >= 1")
    return number


def register(sub) -> None:
    skills = sub.add_parser("skills", help="Skills 安全审计（双引擎、只读、可复核）")
    actions = skills.add_subparsers(dest="skills_command", required=True)

    scan = actions.add_parser("scan", help="发现并扫描 Skills，生成 MD/HTML/CSV 报告")
    mode = scan.add_mutually_exclusive_group()
    mode.add_argument("--plain", action="store_true", help="纯文本终端输出")
    mode.add_argument("--json", action="store_true", help="输出运行 JSON")
    scan.add_argument(
        "--inventory-only", action="store_true", help="只盘点，不调用扫描器"
    )
    scan.add_argument(
        "--verbose",
        "-v",
        action="store_true",
        help="显示规则、文件行号、复核 fingerprint 与证据路径",
    )
    scan.add_argument(
        "--engine",
        action="append",
        choices=["cisco", "nvidia"],
        dest="engines",
        help="cisco 行为分析 · nvidia 静态规则（可重复）",
    )
    scan.add_argument("--jobs", type=_positive, help="并发任务数 1–32")
    scan.add_argument("--timeout", type=_positive, help="单个引擎超时秒数")
    scan.add_argument("--cache-ttl-days", type=_positive, help="缓存有效天数")
    scan.add_argument("--no-cache", action="store_true", help="不读也不写扫描缓存")
    scan.add_argument("--refresh", action="store_true", help="忽略已有缓存并重扫")
    scan.add_argument(
        "--no-db", action="store_true", help="不使用 SQLite（无缓存/复核）"
    )
    scan.add_argument("--db-path")
    scan.add_argument("--output-dir")
    scan.add_argument("--extra", action="append", default=[], help="额外 Skill 根目录")
    scan.add_argument(
        "--limit", type=_positive, default=None, help="仅扫描前 N 个内容唯一项"
    )
    open_group = scan.add_mutually_exclusive_group()
    open_group.add_argument("--open", action="store_true", help="生成后打开 HTML")
    open_group.add_argument("--no-open", action="store_true", help="不打开报告（默认）")

    scan.add_argument("--full", action="store_true", help="额外纳入配置的插件目录")
    scan.add_argument("--incremental", action="store_true", help="允许增量缓存")
    scan.set_defaults(handler=scan_skills)

    review = actions.add_parser("review", help="人工复核与精确误报管理")
    review_actions = review.add_subparsers(dest="review_command", required=True)
    review_list = review_actions.add_parser("list", help="列出复核记录")
    review_list.add_argument("--json", action="store_true")
    review_list.add_argument("--db-path")
    review_set = review_actions.add_parser(
        "set", help="按 finding fingerprint 写入复核"
    )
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
    review_set.add_argument("--db-path")

    isolate = actions.add_parser(
        "isolate", help="可恢复隔离（计划/执行/恢复，禁止删除）"
    )
    isolate_actions = isolate.add_subparsers(dest="isolate_command", required=True)
    plan = isolate_actions.add_parser("plan", help="生成隔离计划（默认不执行）")
    plan.add_argument("--asset-id", required=True)
    plan.add_argument("--reason", required=True)
    plan.add_argument("--operator", default=None)
    plan.add_argument("--quarantine-dir", default=None)
    plan.add_argument("--extra", action="append", default=[])
    plan.add_argument("--json", action="store_true")
    plan.add_argument("--db-path")
    apply_parser = isolate_actions.add_parser("apply", help="执行隔离计划")
    apply_parser.add_argument("--plan", required=True, help="计划 ID 或 plan JSON 路径")
    apply_parser.add_argument(
        "--yes", action="store_true", help="确认移动；缺省拒绝执行"
    )
    apply_parser.add_argument("--json", action="store_true")
    apply_parser.add_argument("--db-path")
    restore = isolate_actions.add_parser("restore", help="从隔离区恢复")
    restore.add_argument("--id", required=True, dest="isolation_id")
    restore.add_argument("--operator", default=None)
    restore.add_argument("--yes", action="store_true", help="确认恢复；缺省拒绝执行")
    restore.add_argument("--json", action="store_true")
    restore.add_argument("--db-path")
    isolate_list = isolate_actions.add_parser("list", help="列出隔离记录")
    isolate_list.add_argument("--json", action="store_true")
    isolate_list.add_argument("--db-path")

    for parser in (review_set, review_list):
        parser.set_defaults(handler=review_skills)
    for parser in (plan, apply_parser, restore, isolate_list):
        parser.set_defaults(
            handler=isolate_skills, requires_yes=parser in (apply_parser, restore)
        )
    reports = actions.add_parser("reports", help="列出新旧报告")
    reports.add_argument("--output-dir")
    reports.add_argument("--json", action="store_true")
    reports.set_defaults(handler=list_reports)


def list_reports(args) -> Result:
    root = Path(args.output_dir).expanduser()
    roots = (
        [root]
        if args.explicit_output
        else [root, Path.home() / "agent-security-reports"]
    )
    paths = sorted(
        {
            str(p)
            for root in roots
            for pattern in ("devkit-skills-*", "agent-security-*")
            for directory in root.glob(pattern)
            if directory.is_dir() and not directory.is_symlink()
            for p in (directory / "index.html", directory / "inventory.json")
            if p.is_file() and not p.is_symlink()
        },
        reverse=True,
    )
    return Result(paths, "\n".join(paths) or "没有找到扫描报告")


def _operator(value: str | None) -> str:
    if value:
        return value
    import getpass

    try:
        return getpass.getuser()
    except Exception:
        return "unknown"


@contextmanager
def _database(args):
    from devkit.core.db import Database, verify_schema

    if "list" in (
        getattr(args, "review_command", None),
        getattr(args, "isolate_command", None),
    ):
        path = Path(args.db_path).expanduser()
        if not path.exists():
            yield None
            return
        with closing(
            sqlite3.connect(
                path.resolve().as_uri() + "?mode=ro",
                uri=True,
                timeout=args.busy_timeout_ms / 1000,
            )
        ) as conn:
            conn.row_factory = sqlite3.Row
            verify_schema(conn)
            yield conn
        return
    with Database(args.db_path, busy_timeout_ms=args.busy_timeout_ms) as db:
        yield db


def scan_skills(args) -> Result:
    from devkit.modules.skills.audit import ScanOptions, run_audit
    from devkit.modules.skills.terminal import (
        TerminalProgress,
        show_summary,
    )

    roots = None
    if args.full:
        from devkit.modules.skills.inventory import load_roots

        roots = load_roots(extra=args.extra, full=True)
    options = ScanOptions(
        roots=roots,
        full=args.full,
        busy_timeout_ms=args.busy_timeout_ms,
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
    finally:
        progress("finish", {})

    def display():
        show_summary(run, plain=args.plain, verbose=args.verbose)
        if args.open and run.report_path:
            webbrowser.open(Path(run.report_path).as_uri())

    return Result(run.to_dict(), display, run.exit_code)


def review_skills(args) -> Result:
    from devkit.modules.skills.models import ReviewStatus
    from devkit.modules.skills.review import ReviewStore, find_finding, latest_reviews

    with _database(args) as db:
        if args.review_command == "list":
            rows = latest_reviews(db)
            for row in rows:
                row.pop("note", None)
            text = "\n".join(
                f"{r['status']:16} {r['finding_fingerprint'][:16]} {r['engine']}/{r['rule_id']} {r.get('finding_title') or ''}"
                for r in rows
            )
            return Result(rows, text or "没有复核记录。")
        record = find_finding(db, args.fingerprint)
        if record is None:
            raise UsageError("未找到该 finding fingerprint 的扫描记录")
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

        return Result(
            {k: v for k, v in saved.__dict__.items() if k != "note"},
            f"已记录复核 {saved.review_id}：{saved.status.value} {saved.engine}/{saved.rule_id}",
        )


def isolate_skills(args) -> Result:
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

    try:
        with _database(args) as db:
            if args.isolate_command == "list":
                rows = list_records(db)
                for row in rows:
                    row.pop("reason", None)
                text = "\n".join(
                    f"{r['status']:10} {r['isolation_id']}  {r['real_path']} -> {r['quarantine_path'] or '(未执行)'}"
                    for r in rows
                )
                return Result(rows, text or "没有隔离记录。")
            if args.isolate_command == "plan":
                plan = create_plan(
                    db,
                    asset_id=args.asset_id,
                    reason=args.reason,
                    operator=_operator(args.operator),
                    roots=[r.path for r in load_roots(extra=args.extra)],
                    quarantine_root=Path(args.quarantine_dir).expanduser()
                    if args.quarantine_dir
                    else DEFAULT_QUARANTINE,
                )
                return Result(
                    {k: v for k, v in plan.to_dict().items() if k != "reason"},
                    f"隔离计划 {plan.plan_id} · 尚未移动\n目标 {plan.real_path} · {plan.expected_hash}\n影响 {', '.join(plan.agents)} · 别名 {len(plan.aliases)}\n隔离到 {plan.quarantine_root}/{plan.isolation_id}\n执行 devctl skills isolate apply --plan {plan.plan_id} --yes\n回滚 devctl skills isolate restore --id {plan.isolation_id} --yes",
                )
            if args.isolate_command == "apply":
                candidate = Path(args.plan).expanduser()
                if not candidate.is_file():
                    candidate = DEFAULT_PLANS / (
                        args.plan.removesuffix(".json") + ".json"
                    )
                result = apply_plan(db, candidate)
            else:
                result = restore(
                    db, args.isolation_id, operator=_operator(args.operator)
                )
            return Result(result, str(result))
    except IsolationError as exc:
        raise UsageError(
            "隔离或恢复校验失败，请检查计划、内容哈希、目标路径和记录状态"
        ) from exc

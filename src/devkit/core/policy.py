import os
import sys

from devkit.core.result import UsageError


def interactive() -> bool:
    return sys.stdin.isatty() and sys.stdout.isatty() and not os.environ.get("CI")


def authorize(args, *, confirm=None) -> None:
    if getattr(args, "requires_yes", False) and not getattr(args, "yes", False):
        raise UsageError("需要本次显式 --yes，操作已取消")
    if getattr(args, "requires_yes", False) and confirm is not None:
        if args.command == "storage":
            if not args.explicit_target:
                raise UsageError("恢复需要显式 --db-path 指向新文件")
            operation = f"恢复快照 {args.source} → {args.db_path}"
        elif args.isolate_command == "apply":
            operation = f"隔离计划 {args.plan}"
        else:
            operation = f"恢复隔离记录 {args.isolation_id}"
        safe = "".join(c for c in operation if c.isprintable())
        if not confirm(safe):
            raise UsageError("操作已取消")
    if getattr(args, "open", False) and (args.json or not interactive()):
        raise UsageError("--open 仅可用于交互终端的文本输出")

"""Static registration of read-only diagnostics."""

from devkit.core.result import Result
from devkit.modules.agent.inspect import inspect_agents
from devkit.modules.backup.inspect import verify
from devkit.modules.git.inspect import repository
from devkit.modules.java.inspect import jar, java_tools
from devkit.modules.mac.inspect import machine
from devkit.modules.network.inspect import proxy
from devkit.modules.package.inspect import TOOLS, inspect_path
from devkit.modules.postgres.inspect import client_tools
from devkit.modules.project.inspect import project
from devkit.modules.security.inspect import permissions


def packages(args):
    return inspect_path(TOOLS, args.action == "duplicates")


CHECKS = {
    "backup": ("快照校验", {"verify": verify}),
    "postgres": ("PostgreSQL 客户端", {"doctor": client_tools}),
    "project": ("构建清单", {"doctor": project}),
    "java": ("JDK 与构建工具", {"doctor": java_tools, "jar-check": jar}),
    "mac": ("系统与磁盘", {"doctor": machine}),
    "network": ("离线代理检查", {"proxy": proxy}),
    "git": ("本地仓库", {"status": repository}),
    "security": ("DevKit 权限", {"permissions": permissions}),
    "agent": (
        "Agent 可执行文件",
        {"list": inspect_agents, "duplicates": inspect_agents},
    ),
    "package": ("工具来源线索与 PATH 冲突", {"list": packages, "duplicates": packages}),
}


def register(sub) -> None:
    for name, (help_text, operations) in CHECKS.items():
        group = sub.add_parser(name, help=help_text)
        actions = group.add_subparsers(dest="action", required=True)
        for operation, check in operations.items():
            parser = actions.add_parser(operation, help=check.__doc__ or help_text)
            if name in {"git", "project"}:
                parser.add_argument("--root", default=".")
            if operation in {"jar-check", "verify"}:
                parser.add_argument("path")
            parser.set_defaults(handler=run_checks, check=check)
            mode = parser.add_mutually_exclusive_group()
            mode.add_argument("--json", action="store_true")
            mode.add_argument("--plain", action="store_true")
            parser.add_argument("--report", action="store_true")
            parser.add_argument("--output-dir")


def run_checks(args) -> Result:
    from devkit.commands.system import present

    return present(args, args.check(args))

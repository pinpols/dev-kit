"""Static command definitions. Only this module inspects argparse actions."""

import argparse
import os
import sqlite3
import sys

from devkit import __version__
from devkit.commands import checks, skills, system
from devkit.core.config import load_config
from devkit.core.db import DatabaseError
from devkit.core.policy import authorize
from devkit.core.result import UsageError, failure

NAVIGATION = ("help", "back", "exit")


class Parser(argparse.ArgumentParser):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, allow_abbrev=False, **kwargs)

    def error(self, message):
        # argparse messages may echo untrusted argv (including review notes).
        raise UsageError(f"命令或参数无效，请查看 {self.prog} --help")

    def children(self) -> dict:
        for action in self._actions:
            if isinstance(action, argparse._SubParsersAction):
                return dict(action.choices)
        return {}

    def validate(self) -> None:
        for key, child in self.children().items():
            if key in NAVIGATION:
                raise ValueError(f"reserved command: {self.prog} {key}")
            child.validate()

    def suggestions(self, words: list[str], prefix: str) -> dict[str, str]:
        """Walk only static parser metadata. Never run types, validators or handlers."""
        node = self
        pending = None
        used = set()
        positional = 0
        for word in words:
            if pending is not None:
                pending = None
                continue
            if word in node.children():
                node = node.children()[word]
                positional = 0
                used.clear()
                continue
            flag, equals, _ = word.partition("=")
            option = node._option_string_actions.get(flag)
            if option is None:
                if word.startswith("-") or node.children():
                    return {}
                positional += 1
                if positional > sum(
                    not action.option_strings for action in node._actions
                ):
                    return {}
                continue
            if equals and option.nargs == 0:
                return {}
            if not isinstance(option, argparse._AppendAction):
                used.add(option)
            for group in node._mutually_exclusive_groups:
                if option in group._group_actions:
                    used.update(group._group_actions)
            if option.nargs != 0 and not equals:
                pending = option

        if pending is not None:
            return {
                str(value): pending.help or pending.dest
                for value in pending.choices or ()
            }
        if "=" in prefix:
            flag = prefix.partition("=")[0]
            option = node._option_string_actions.get(flag)
            if option is None or option in used:
                return {}
            return {
                f"{flag}={value}": option.help or option.dest
                for value in option.choices or ()
            }
        choices = {}
        for action in node._actions:
            if isinstance(action, argparse._SubParsersAction):
                descriptions = {
                    item.dest: item.help for item in action._choices_actions
                }
                for name in action.choices:
                    choices[name] = descriptions.get(name) or name
            elif action not in used and action.help != argparse.SUPPRESS:
                for flag in action.option_strings:
                    choices[flag] = action.help or action.dest.replace("_", " ")
        return choices

    def candidates(self, words: list[str]) -> list[str]:
        return list(self.suggestions(words, ""))


def build_parser() -> Parser:
    parser = Parser(prog="devctl", description="DevKit 本地开发维护工具")
    parser.add_argument("--version", action="version", version=__version__)
    parser.set_defaults(json=False, plain=False, modules={})
    sub = parser.add_subparsers(dest="command", required=True)
    system.register(sub)
    skills.register(sub)
    checks.register(sub)
    parser.set_defaults(
        modules={
            name: "/".join(child.children())
            for name, child in parser.children().items()
            if name in checks.CHECKS or name == "skills"
        }
    )
    parser.validate()
    return parser


def configure(args: argparse.Namespace) -> None:
    args.plain = args.plain or not sys.stdout.isatty() or os.getenv("TERM") == "dumb"
    if not hasattr(args, "db_path") and not hasattr(args, "output_dir"):
        return
    config = load_config()
    if hasattr(args, "db_path"):
        args.explicit_target = args.db_path is not None
        args.db_path = args.db_path or config["storage"]["db_path"]
        args.busy_timeout_ms = config["storage"]["busy_timeout_ms"]
    if hasattr(args, "output_dir"):
        args.explicit_output = args.output_dir is not None
        args.output_dir = args.output_dir or config["report"]["output_dir"]
    if hasattr(args, "jobs"):
        scan = config["scan"]
        args.jobs = args.jobs or scan["jobs"]
        if args.jobs > 32:
            raise UsageError("--jobs 必须介于 1 和 32")
        args.timeout = args.timeout or scan["timeout_seconds"]
        args.cache_ttl_days = args.cache_ttl_days or scan["cache_ttl_days"]
        if args.cache_ttl_days > 365000 or args.timeout > 2147483:
            raise UsageError("缓存天数或超时值超出范围")
        if not scan["incremental"] and not args.incremental:
            args.refresh = True


def dispatch(parser: Parser, argv: list[str], *, confirm=None) -> int:
    machine = "--json" in argv
    try:
        try:
            args = parser.parse_args(argv)
        except SystemExit as exc:
            return int(exc.code or 0)
        machine = args.json
        try:
            configure(args)
        except (ValueError, OSError) as exc:
            raise UsageError(
                "无法读取配置，请检查 ~/.config/devkit/config.toml"
            ) from exc
        authorize(args, confirm=confirm)
        result = args.handler(args)
    except UsageError as exc:
        result = failure(2, str(exc))
    except KeyboardInterrupt:
        result = failure(130, "已中断，请核对任务状态")
    except (DatabaseError, sqlite3.Error, OSError) as exc:
        result = failure(
            3, f"操作失败 ({type(exc).__name__})，请检查路径、权限或数据库"
        )
    except (ValueError, KeyError):
        result = failure(2, "输入数据无效，请检查配置、计划或目标路径")
    except RuntimeError:
        result = failure(3, "路径解析或执行失败")
    return result.render(machine)

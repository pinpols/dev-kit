"""A foreground session only. No shell expansion or subprocess dispatch."""

import os
import shlex
import sys
from contextlib import contextmanager

from devkit.commands.registry import Parser, dispatch
from devkit.workbench.completion import suggestions


class Session:
    def __init__(self, parser: Parser):
        self.root = parser
        self.module: list[str] = []

    @property
    def prompt(self) -> str:
        return " / ".join(["devkit", *self.module]) + " ❯ "

    def menu(self) -> None:
        node = self.root.children()[self.module[0]] if self.module else self.root
        print("  ".join("/" + name for name in node.children()))
        print("/help 帮助   /back 返回   /exit 退出")

    def complete(self, line: str) -> list[str]:
        return list(suggestions(self.root, self.module, line)[1])

    def execute(self, line: str, remember=None, *, confirm=None) -> bool:
        line = line.strip()
        if not line:
            return True
        if line == "/exit":
            return False
        if line == "/back":
            self.module = []
            self.menu()
            return True
        if line in ("/", "/help"):
            dispatch(self.root, [*self.module, "--help"])
            self.menu()
            return True
        if not line.startswith("/") or line.startswith("/ "):
            print("请输入 /help 查看命令", file=sys.stderr)
            return True
        try:
            words = shlex.split(line[1:])
        except ValueError:
            print("引号或转义未完成", file=sys.stderr)
            return True
        if not words or words[0].startswith("-"):
            print("请输入完整命令", file=sys.stderr)
            return True
        if not self.module and len(words) == 1:
            child = self.root.children().get(words[0])
            if child and child.children():
                self.module = words
                self.menu()
                return True
        if any(
            part.split() and part.split()[0] in self.complete("/")
            for part in line.splitlines()[1:]
        ):
            print("每次只提交一条命令，不能粘贴命令队列", file=sys.stderr)
            return True
        argv = self.module + words
        code = dispatch(self.root, argv, confirm=confirm)
        if (
            code == 0
            and remember
            and len(words) == 1
            and argv[0] in {"doctor", "modules", "status"}
        ):
            remember("/" + words[0])
        print(f"[退出码 {code}]", file=sys.stderr)
        return True


@contextmanager
def editor(session: Session):
    try:
        if os.getenv("TERM") in ("dumb", "unknown"):
            raise ImportError
        import readline

        readline.set_auto_history(False)
    except (ImportError, AttributeError):
        yield None
        return
    previous = readline.get_completer()
    delimiters = readline.get_completer_delims()
    matches = []

    def complete(text, state):
        if state == 0:
            matches[:] = session.complete(
                readline.get_line_buffer()[: readline.get_endidx()]
            )
        return matches[state] + " " if state < len(matches) else None

    try:
        readline.clear_history()
        readline.set_completer_delims(" \t\n")
        readline.set_completer(complete)
        libedit = getattr(readline, "backend", "") == "editline" or "libedit" in (
            readline.__doc__ or ""
        )
        readline.parse_and_bind("bind ^I rl_complete" if libedit else "tab: complete")
        yield readline.add_history
    finally:
        readline.clear_history()
        readline.set_completer(previous)
        readline.set_completer_delims(delimiters)


def run(parser: Parser) -> int:
    session = Session(parser)
    print("DevKit · 本地工作台   |   默认离线 · 未执行检查")
    import sqlite3
    from pathlib import Path

    from devkit.core.config import load_config
    from devkit.core.summary import describe, latest

    try:
        data = latest(Path(load_config()["storage"]["db_path"]).expanduser())
    except (sqlite3.Error, OSError, ValueError, TypeError, RuntimeError):
        data = {"state": "unavailable"}
    print(describe(data))
    session.menu()
    if (
        os.getenv("TERM") not in ("dumb", "unknown")
        and os.getenv("DEVKIT_BASIC") != "1"
    ):
        try:
            from devkit.workbench.enhanced import EnhancedEditor

            enhanced = EnhancedEditor(session)
        except (ImportError, OSError):
            pass
        else:
            return loop(session, enhanced.read, enhanced.remember, enhanced.confirm)

    with editor(session) as remember:

        def read():
            if remember:
                return input(session.prompt)
            print(session.prompt, end="", flush=True)
            line = sys.stdin.readline()
            if not line:
                raise EOFError
            return line

        def confirm(operation):
            print(
                operation + " · 输入 yes 确认 [默认取消] ",
                end="",
                flush=True,
                file=sys.stderr,
            )
            return sys.stdin.readline().strip() == "yes"

        return loop(session, read, remember, confirm)


def loop(session: Session, read, remember, confirm) -> int:
    while True:
        try:
            if not session.execute(read(), remember, confirm=confirm):
                break
        except EOFError:
            break
        except KeyboardInterrupt:
            print(file=sys.stderr)
    return 0

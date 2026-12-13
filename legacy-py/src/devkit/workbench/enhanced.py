"""Optional foreground editor. Imported only after the interactive entry gate."""

import os
import re
import sys

from prompt_toolkit import PromptSession
from prompt_toolkit.application import get_app
from prompt_toolkit.completion import Completer, Completion
from prompt_toolkit.filters import has_completions, is_searching
from prompt_toolkit.history import DummyHistory, InMemoryHistory
from prompt_toolkit.key_binding import KeyBindings
from prompt_toolkit.lexers import Lexer
from prompt_toolkit.output import ColorDepth, create_output
from prompt_toolkit.styles import Style

from devkit.workbench.completion import suggestions

THEME = Style.from_dict(
    {
        "scope": "bold #5fd7af",
        "command": "bold #87d7ff",
        "option": "#e5c07b",
        "bottom-toolbar": "bg:#263344 #dae5f2",
        "completion-menu.completion.current": "bg:#88e1c1 #102a2a bold",
        "completion-menu.meta.completion.current": "bg:#88e1c1 #102a2a",
    }
)


class SafeHistory(InMemoryHistory):
    def append_string(self, string: str) -> None:
        """Discard toolkit auto-history, including failed commands and raw input."""

    def remember(self, command: str) -> None:
        # Session passes only successful, argument-free, allowlisted commands.
        super().append_string(command)


class CommandLexer(Lexer):
    def lex_document(self, document):
        def line(number):
            tokens = re.split(r"(\s+)", document.lines[number])
            return [
                (
                    "class:command"
                    if number == 0 and i == 0 and token.startswith("/")
                    else "class:option"
                    if token.startswith("-")
                    else "",
                    token,
                )
                for i, token in enumerate(tokens)
            ]

        return line


class CommandCompleter(Completer):
    def __init__(self, session):
        self.session = session

    def get_completions(self, document, complete_event):
        if (
            document.current_line_after_cursor
            and not document.current_line_after_cursor[0].isspace()
        ):
            return
        length, items = suggestions(
            self.session.root,
            self.session.module,
            document.text_before_cursor,
            fuzzy=True,
        )
        for value, help_text in items.items():
            yield Completion(value, start_position=-length, display_meta=help_text)


def bindings() -> KeyBindings:
    keys = KeyBindings()

    @keys.add("escape", filter=has_completions)
    def dismiss(event):
        event.current_buffer.cancel_completion()

    @keys.add("escape", "enter", filter=~is_searching)
    def newline(event):
        event.current_buffer.newline()

    @keys.add("enter", filter=~is_searching)
    def accept(event):
        buffer = event.current_buffer
        state = buffer.complete_state
        if state and state.current_completion:
            buffer.apply_completion(state.current_completion)
            if not buffer.document.current_line_after_cursor:
                buffer.insert_text(" ", fire_event=False)
            return
        buffer.validate_and_handle()

    @keys.add("tab", filter=~is_searching)
    def tab(event):
        buffer = event.current_buffer
        if buffer.complete_state:
            buffer.complete_next()
        else:
            buffer.start_completion(select_first=True)

    return keys


def toolbar():
    width = get_app().output.get_size().columns
    if width < 52:
        return " Tab 补全 · ^C 取消 "
    if width < 86:
        return " 离线 · ↑↓ 选择 · Tab 补全 · Esc 收起 · Ctrl+C 取消 "
    return " 默认离线  │  ↑↓ 选择   Tab 补全   Esc 收起   Alt+Enter 换行   Ctrl+R 历史   Ctrl+C 取消 "


class EnhancedEditor:
    def __init__(self, session):
        self.session = session
        self.history = SafeHistory()
        self.depth = ColorDepth.DEPTH_1_BIT if "NO_COLOR" in os.environ else None
        self.input = PromptSession(
            history=self.history,
            completer=CommandCompleter(session),
            complete_while_typing=True,
            reserve_space_for_menu=5,
            multiline=True,
            key_bindings=bindings(),
            lexer=CommandLexer(),
            bottom_toolbar=toolbar,
            style=THEME,
            color_depth=self.depth,
            enable_system_prompt=False,
            enable_open_in_editor=False,
            enable_suspend=False,
        )
        self.input.search_buffer.history = DummyHistory()

    def read(self) -> str:
        return self.input.prompt([("class:scope", self.session.prompt)])

    def remember(self, command: str) -> None:
        self.history.remember(command)

    def confirm(self, operation: str) -> bool:
        # Separate buffer, no command bindings, no history and no implicit consent.
        prompt = PromptSession(
            history=DummyHistory(),
            style=THEME,
            color_depth=self.depth,
            output=create_output(stdout=sys.stderr) if sys.stderr.isatty() else None,
        )
        try:
            answer = prompt.prompt(
                [
                    ("class:option", operation + "\n"),
                    ("", "输入 yes 确认 [默认取消] ❯ "),
                ]
            )
        except (EOFError, KeyboardInterrupt):
            return False
        return answer.strip() == "yes"

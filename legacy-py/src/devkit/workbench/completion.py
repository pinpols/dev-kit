"""Presentation-only matching shared by the two line editors."""

import shlex

from devkit.commands.registry import NAVIGATION, Parser

NAV_HELP = dict(zip(NAVIGATION, ("当前层帮助", "返回根层", "退出会话"), strict=True))


def suggestions(
    root: Parser, module: list[str], line: str, *, fuzzy: bool = False
) -> tuple[int, dict[str, str]]:
    line = line.lstrip()
    if not line:
        line = "/"
        empty = True
    else:
        empty = False
    if not line.startswith("/") or line.startswith("/ "):
        return 0, {}
    try:
        words = shlex.split(line[1:])
    except ValueError:
        return 0, {}
    prefix = words.pop() if words and not line[-1].isspace() else ""
    choices = root.suggestions(module + words, prefix)
    if not words:
        prefix = "/" + prefix
        choices = {
            "/" + key: desc
            for key, desc in {**choices, **NAV_HELP}.items()
            if not key.startswith("-")
        }
    matches = {key: value for key, value in choices.items() if key.startswith(prefix)}
    if fuzzy and not matches and "=" not in prefix and prefix.strip("/-"):
        for key, description in choices.items():
            letters = iter(key)
            if all(c in letters for c in prefix):
                matches[key] = description
    return (0 if empty else len(prefix)), matches

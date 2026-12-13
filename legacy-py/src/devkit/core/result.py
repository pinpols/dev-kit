"""A command owns its result, the outer dispatcher owns output and exit."""

import json
import sys
from collections.abc import Callable
from dataclasses import dataclass


class UsageError(Exception):
    """Only raise with fixed, safe-to-display messages."""


@dataclass
class Result:
    data: object
    display: str | Callable[[], None] = ""
    code: int = 0
    error: str = ""

    def render(self, machine: bool) -> int:
        if machine:
            print(json.dumps(self.data, ensure_ascii=False, default=str, indent=2))
        elif callable(self.display):
            self.display()
        elif self.display:
            print("".join(c for c in self.display if c.isprintable() or c in "\n\t"))
        if self.error:
            print(f"ERROR: {self.error}", file=sys.stderr)
        return self.code


def failure(code: int, message: str) -> Result:
    return Result(
        {"schema_version": "1.0", "error": message, "code": code},
        code=code,
        error=message,
    )

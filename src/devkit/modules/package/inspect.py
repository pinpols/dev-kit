"""Observe PATH entries without running third-party tools."""

import os
from pathlib import Path

from devkit.core.status import Check

TOOLS = ("brew", "mise", "npm", "uv", "pipx", "python3", "node", "java", "git", "psql")


def inspect_path(names: tuple[str, ...], duplicates: bool = False) -> list[Check]:
    checks = []
    for name in names:
        paths = {}
        shims = 0
        skipped = 0
        for folder in os.get_exec_path():
            if not os.path.isabs(folder):
                skipped += 1
                continue
            file = Path(folder) / name
            if not file.is_file() or not os.access(file, os.X_OK):
                continue
            if "shims" in file.parts:
                shims += 1
                continue
            try:
                resolved = file.resolve(strict=True)
                stat = resolved.stat()
            except (OSError, RuntimeError):
                skipped += 1
                continue
            parts = resolved.parts
            origin = next(
                (
                    x
                    for x in (
                        "Cellar",
                        "Homebrew",
                        "mise",
                        "node_modules",
                        "uv",
                        "pipx",
                    )
                    if x in parts
                ),
                "unknown",
            )
            paths[(stat.st_dev, stat.st_ino)] = origin
        state = (
            "WARN"
            if len(paths) > 1 or skipped
            else ("OK" if paths and not shims else "SKIP")
        )
        if duplicates and state == "OK":
            continue
        checks.append(
            Check(
                name,
                state,
                f"PATH targets={len(paths)}, shims={shims}, skipped={skipped}, origin hints={','.join(paths.values()) or '-'}",
            )
        )
    return checks or [Check("PATH", "OK", "no duplicate targets among selected tools")]

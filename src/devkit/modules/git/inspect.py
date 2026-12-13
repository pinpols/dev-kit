"""Local metadata only. Never fetch, run git status filters, or print remotes."""

from devkit.core.status import Check


def repository(args) -> list[Check]:
    """统计工作树和本地分支相对本地上游引用的差异，不访问远端。"""
    import os
    import subprocess
    from pathlib import Path

    root = Path(args.root).expanduser().resolve()

    def read(*argv):
        return subprocess.run(
            ["git", "--no-optional-locks", "-C", str(root), *argv],
            env={
                "PATH": os.defpath,
                "GIT_TERMINAL_PROMPT": "0",
                "GIT_CONFIG_NOSYSTEM": "1",
                "GIT_CONFIG_GLOBAL": os.devnull,
                "GIT_NO_LAZY_FETCH": "1",
                "LC_ALL": "C",
            },
            capture_output=True,
            stdin=subprocess.DEVNULL,
            check=True,
            timeout=10,
        ).stdout

    try:
        trees = read("worktree", "list", "--porcelain", "-z").split(b"\0")
        refs = read(
            "for-each-ref",
            "--format=%(upstream)%00%(upstream:track,nobracket)",
            "refs/heads",
        ).splitlines()
    except (subprocess.SubprocessError, OSError):
        return [Check("git", "ERROR", "无法读取本地 Git 仓库")]
    refs = [
        row.partition(b"\0")[2] if not row.startswith(b"\0") else b"none"
        for row in refs
    ]
    ahead = sum(b"ahead" in row for row in refs)
    behind = sum(b"behind" in row for row in refs)
    unknown = sum(row in (b"gone", b"none") for row in refs)
    branches = len(refs)
    return [
        Check("worktrees", "OK", str(sum(x.startswith(b"worktree ") for x in trees))),
        Check(
            "branches",
            "WARN" if ahead or behind or unknown else "OK" if branches else "SKIP",
            f"local={branches} ahead={ahead} behind={behind} missing={unknown} (local refs only)",
        ),
    ]

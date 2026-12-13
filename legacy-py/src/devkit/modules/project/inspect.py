from devkit.core.status import Check


def project(args) -> list[Check]:
    """检查项目根目录的构建清单和锁文件，不执行仓库脚本。"""
    from pathlib import Path

    root = Path(args.root).expanduser()
    if not root.is_dir():
        return [Check("root", "ERROR", "not a directory")]
    markers = {
        "pom.xml": ("mvnw",),
        "build.gradle": ("gradlew",),
        "build.gradle.kts": ("gradlew",),
        "pyproject.toml": ("uv.lock", "poetry.lock", "pdm.lock"),
        "package.json": (
            "package-lock.json",
            "pnpm-lock.yaml",
            "yarn.lock",
            "bun.lock",
        ),
    }
    rows = []
    for name, locks in markers.items():
        if (root / name).is_file():
            found = [x for x in locks if (root / x).is_file()]
            rows.append(
                Check(
                    name,
                    "OK" if len(found) == 1 else "WARN",
                    ", ".join(found) or "wrapper/lock not found",
                )
            )
    return rows or [Check("project", "SKIP", "no supported build manifest detected")]

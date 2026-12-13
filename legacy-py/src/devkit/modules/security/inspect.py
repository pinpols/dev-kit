from devkit.core.status import Check


def permissions(args) -> list[Check]:
    """仅检查 DevKit 配置和状态目录的权限位，不读取文件内容。"""
    from pathlib import Path

    rows = []
    for name in (".config/devkit", ".local/share/devkit", ".cache/devkit"):
        path = Path.home() / name
        try:
            mode = path.lstat().st_mode & 0o777
        except FileNotFoundError:
            rows.append(Check(name, "SKIP", "missing"))
        except OSError:
            rows.append(Check(name, "ERROR", "unreadable"))
        else:
            rows.append(
                Check(
                    name,
                    "WARN"
                    if mode & 0o077 or path.is_symlink() or not path.is_dir()
                    else "OK",
                    oct(mode),
                )
            )
    return rows

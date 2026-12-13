from devkit.core.status import Check


def machine(args) -> list[Check]:
    """显示系统架构及 HOME 所在磁盘可用空间。"""
    import os
    import shutil
    from pathlib import Path

    info = os.uname()
    usage = shutil.disk_usage(Path.home())
    return [
        Check(
            "OS",
            "OK" if info.sysname == "Darwin" else "SKIP",
            f"{info.sysname} {info.release} {info.machine}",
        ),
        Check(
            "disk",
            "WARN" if usage.free < usage.total / 10 else "OK",
            f"{usage.free // (1024**2)} MiB free",
        ),
    ]

from devkit.core.status import Check
from devkit.modules.package.inspect import inspect_path


def java_tools(args) -> list[Check]:
    return inspect_path(("java", "javac", "mvn", "gradle"))


def jar(args) -> list[Check]:
    """只读 JAR 目录，统计类和重复项，不解压、不执行。"""
    from pathlib import Path
    from zipfile import BadZipFile, ZipFile

    path = Path(args.path).expanduser()
    if not path.is_file():
        return [Check("jar", "ERROR", "not a file")]
    try:
        with ZipFile(path) as archive:
            files = archive.namelist()
    except BadZipFile:
        return [Check("jar", "ERROR", "invalid ZIP directory")]
    classes = [n for n in files if n.endswith(".class")]
    repeated = len(classes) - len(set(classes))
    return [
        Check(
            "classes",
            "WARN" if repeated or not classes else "OK",
            f"count={len(classes)} duplicate={repeated}",
        ),
        Check(
            "manifest",
            "OK" if "META-INF/MANIFEST.MF" in files else "WARN",
            "META-INF/MANIFEST.MF",
        ),
    ]

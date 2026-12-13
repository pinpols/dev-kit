from devkit.core.status import Check
from devkit.modules.package.inspect import inspect_path


def client_tools(args) -> list[Check]:
    """只检查客户端工具路径，不读取连接配置或连接数据库。"""
    return inspect_path(("psql", "pg_dump", "pg_restore", "pg_isready"))

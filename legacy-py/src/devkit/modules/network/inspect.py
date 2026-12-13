from devkit.core.status import Check


def proxy(args) -> list[Check]:
    """仅显示代理环境变量是否设置，不解析地址或发起网络请求。"""
    import os

    return [
        Check(
            name,
            "INFO",
            "set" if os.getenv(name) or os.getenv(name.lower()) else "unset",
        )
        for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY")
    ]

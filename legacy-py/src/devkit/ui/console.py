from devkit.core.status import Check


def show(rows: list[Check], plain: bool = False) -> None:
    if plain:
        for row in rows:
            print(f"{row.status:8} {row.name}: {row.detail}")
        return
    from rich.console import Console
    from rich.table import Table
    table = Table(title="DevKit · 环境检查", expand=False)
    for heading in ("状态", "检查项", "详情"):
        table.add_column(heading)
    from rich.text import Text
    for row in rows:
        icon, color = {"OK": ("✅", "green"), "WARN": ("⚠️", "yellow"), "ERROR": ("❌", "red")}.get(row.status, ("⏭️", "dim"))
        table.add_row(Text(f"{icon} {row.status}", style=color), Text(row.name), Text(row.detail))
    Console().print(table)

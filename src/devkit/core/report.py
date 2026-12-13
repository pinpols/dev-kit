"""Small dependency-free report starter; only accepts already sanitized rows."""

import csv
import html
import os
import tempfile
from datetime import datetime
from pathlib import Path

from devkit.core.status import Check


def md(value: str) -> str:
    return (
        html.escape(value.replace("\n", " ").replace("\r", " "))
        .replace("\\", "\\\\")
        .replace("|", "\\|")
        .replace("`", "\\`")
        .replace("[", "\\[")
        .replace("]", "\\]")
    )


def cell(value: str) -> str:
    return (
        "'" + value
        if value.lstrip().startswith(("=", "+", "-", "@"))
        or value.startswith(("\t", "\r", "\n"))
        else value
    )


def write_report(rows: list[Check], base: Path, *, module: str = "doctor") -> Path:
    if not module.isascii() or not module.isalpha():
        raise ValueError("invalid module")
    base.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().astimezone()
    target = Path(
        tempfile.mkdtemp(prefix=f"devkit-{module}-{stamp:%Y%m%d-%H%M%S}-", dir=base)
    )
    os.chmod(target, 0o700)
    with (target / "results.csv").open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["name", "status", "detail"])
        writer.writerows([cell(r.name), cell(r.status), cell(r.detail)] for r in rows)
    text = (
        "# DevKit 环境检查\n\n"
        + stamp.isoformat()
        + "\n\n只覆盖所列检查项，未检查不代表安全。\n\n| 检查项 | 状态 | 详情 |\n|---|---|---|\n"
    )
    text += "".join(
        f"| {md(r.name)} | {md(r.status)} | {md(r.detail)} |\n" for r in rows
    )
    (target / "summary.md").write_text(
        text.replace("# DevKit 环境检查", f"# DevKit {module} 环境检查", 1),
        encoding="utf-8",
    )
    e = html.escape
    body = "".join(
        f"<tr><td>{e(r.name)}</td><td>{e(r.status)}</td><td>{e(r.detail)}</td></tr>"
        for r in rows
    )
    page = (
        """<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DevKit 环境检查</title><style>html{color-scheme:light dark}body{font:15px/1.65 system-ui,sans-serif;max-width:1000px;margin:48px auto;padding:0 24px}h1{font-size:28px;letter-spacing:-.03em}small{opacity:.7}table{border-collapse:collapse;width:100%;margin-top:20px}td,th{text-align:left;padding:12px;border-bottom:1px solid #8885;overflow-wrap:anywhere}th{background:#8881}a{color:inherit}input{font:inherit;padding:8px;max-width:100%}@media print{input,nav{display:none}body{margin:0}}</style><h1>DevKit · 环境检查</h1><small>"""
        + e(stamp.isoformat())
        + """</small><p>只覆盖所列检查项，未检查不代表安全。</p><nav><a href="summary.md">Markdown</a> · <a href="results.csv">CSV</a></nav><p><label>搜索 <input id="q" type="search"></label></p><table><thead><tr><th>检查项</th><th>状态</th><th>详情</th></tr></thead><tbody>"""
        + body
        + """</tbody></table><script>document.getElementById('q').addEventListener('input',function(){for(const r of document.querySelectorAll('tbody tr'))r.hidden=!r.textContent.toLowerCase().includes(this.value.toLowerCase())})</script></html>"""
    )
    (target / "index.html").write_text(
        page.replace("DevKit 环境检查", f"DevKit {module} 环境检查", 2),
        encoding="utf-8",
    )
    return target

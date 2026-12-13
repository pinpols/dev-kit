"""Terminal presentation for a completed audit.

Status, completeness, risk and review stay visually separate.  Colour is only
an auxiliary cue; every row keeps its text label.
"""
from __future__ import annotations

import sys
from typing import Any

from devkit.modules.skills.models import (
    AuditRun,
    Disposition,
    ReviewStatus,
    SkillAudit,
)

RISK_STYLE = {
    "CRITICAL": "red",
    "HIGH": "red",
    "MEDIUM": "yellow",
    "LOW": "yellow",
    "INFO": "cyan",
    "NONE": "green",
    "UNKNOWN": "magenta",
}
COMPLETENESS_STYLE = {
    "COMPLETE": "green",
    "PARTIAL": "yellow",
    "FAILED": "red",
    "NOT_RUN": "dim",
}
RISK_ICON = {
    "CRITICAL": "⛔",
    "HIGH": "⛔",
    "MEDIUM": "⚠️",
    "LOW": "⚠️",
    "INFO": "ℹ️",
    "NONE": "✅",
    "UNKNOWN": "❓",
}
REVIEW_LABEL = {
    "UNREVIEWED": "未复核",
    "ACKNOWLEDGED": "已确认",
    "CONFIRMED_RISK": "确认风险",
    "FALSE_POSITIVE": "误报",
    "ACCEPTED_RISK": "接受风险",
    "MITIGATED": "已缓解",
}


def _engine_cell(skill: SkillAudit) -> str:
    parts = []
    for name in ("cisco", "nvidia"):
        engine = skill.engines.get(name)
        if engine is None:
            parts.append(f"{name.upper()} 未运行")
            continue
        parts.append(f"{name.upper()} {engine.risk_level.value}/{engine.status.value}")
    return "  ".join(parts)


def _review_cell(skill: SkillAudit) -> str:
    if skill.unreviewed_count:
        return f"🔎 {skill.unreviewed_count} 未复核"
    reviewable = [
        finding
        for finding in skill.findings
        if finding.effective and finding.disposition is not Disposition.ADVISORY
    ]
    if not reviewable:
        return "—"
    statuses = {finding.review_status for finding in reviewable}
    if statuses == {ReviewStatus.FALSE_POSITIVE}:
        return "误报"
    if ReviewStatus.CONFIRMED_RISK in statuses:
        return "确认风险"
    return "已复核"


def _detail_lines(skill: SkillAudit) -> list[str]:
    lines: list[str] = []
    for finding in [*skill.risk_findings, *skill.advisories]:
        location = finding.file or "（未提供文件）"
        if finding.line:
            location += f":{finding.line}"
        lines.append(
            f"    - {finding.engine}/{finding.rule_id} {finding.normalized_severity} "
            f"{location} · {finding.title} · {REVIEW_LABEL.get(finding.review_status.value, finding.review_status.value)}"
        )
        if finding.fingerprint:
            lines.append(
                f"      fingerprint {finding.fingerprint}"
                + (f" · 证据 {finding.evidence_ref}" if finding.evidence_ref else "")
            )
    for reason in skill.incomplete_reasons:
        lines.append(f"    ! 不完整：{reason}")
    for reason in skill.source.reasons:
        lines.append(f"    ! 来源：{reason}")
    for advisory in skill.source.advisories:
        lines.append(f"    ℹ 来源：{advisory}")
    for note in skill.impact.notes:
        lines.append(f"    ℹ 影响：{note}")
    return lines


def summary_lines(run: AuditRun) -> list[str]:
    counts = run.risk_counts
    risk_text = " · ".join(
        f"{level} {counts.get(level, 0)}"
        for level in ("CRITICAL", "HIGH", "MEDIUM", "LOW")
    )
    lines = [
        "DevKit / Skills · 双引擎安全审计",
        " · ".join(
            f"{name} {version}" for name, version in sorted(run.engine_versions.items())
        )
        + f" · 缓存 {'开启' if run.cache_enabled else '关闭'} 命中 {run.cache_hits}",
    ]
    if run.inventory_only:
        lines.append(
            f"仅盘点：{len(run.skills)} 个内容唯一 Skill · 未调用扫描器 · 不产生风险或复核结论"
        )
        lines.append("提示：盘点结果不是安全结论；需要风险审计时去掉 --inventory-only。")
        return lines
    lines.append(
        f"{risk_text} · 提示 INFO {run.advisory_count} · "
        f"审计完整 {run.complete_count}/{len(run.skills)} · "
        f"待复核 {run.review_count} · 不完整 {run.failed_count}"
    )
    lines.append("提示：风险等级不是恶意判定；INFO 不计入风险；审计不完整不得当作通过。")
    return lines


def show_summary(
    run: AuditRun, *, plain: bool = False, verbose: bool = False, max_rows: int = 40
) -> None:
    if plain:
        for line in summary_lines(run):
            print(line)
        for skill in run.skills[:max_rows]:
            print(
                f"{skill.risk_level.value:8} {skill.completeness.value:8} "
                f"{skill.name}: {_engine_cell(skill)} · {_review_cell(skill)} · "
                f"{', '.join(skill.agents) or '未知 Agent'}"
            )
            if verbose:
                for line in _detail_lines(skill):
                    print(line)
        if len(run.skills) > max_rows:
            print(f"... 其余 {len(run.skills) - max_rows} 个 Skill 见报告")
        if run.report_path:
            print(run.report_path)
        return

    from rich.console import Console
    from rich.table import Table
    from rich.text import Text

    console = Console()
    console.print(Text(summary_lines(run)[0], style="bold"))
    for line in summary_lines(run)[1:]:
        console.print(Text(line, style="dim"))
    table = Table(expand=False, show_lines=False)
    for heading in ("风险", "完整性", "Skill", "引擎 风险/状态", "复核", "影响 Agent"):
        table.add_column(heading)
    for skill in run.skills[:max_rows]:
        table.add_row(
            Text(
                f"{RISK_ICON.get(skill.risk_level.value, '')} {skill.risk_level.value}",
                style=RISK_STYLE.get(skill.risk_level.value, ""),
            ),
            Text(
                f"{skill.completeness.value}",
                style=COMPLETENESS_STYLE.get(skill.completeness.value, ""),
            ),
            Text(skill.name),
            Text(_engine_cell(skill)),
            Text(_review_cell(skill)),
            Text(", ".join(skill.agents) or "未知"),
        )
    console.print(table)
    if verbose:
        detail_count = 0
        for skill in run.skills[:max_rows]:
            lines = _detail_lines(skill)
            if not lines:
                continue
            console.print(Text(f"{skill.name}", style="bold"))
            for line in lines:
                if detail_count >= 200:
                    console.print(Text("... 其余详情见报告", style="dim"))
                    break
                console.print(Text(line, style="dim"))
                detail_count += 1
    if len(run.skills) > max_rows:
        console.print(
            f"[dim]其余 {len(run.skills) - max_rows} 个 Skill 见报告[/dim]"
        )
    if run.report_path:
        console.print(Text(f"📄 {run.report_path}"))


class TerminalProgress:
    """Rich progress bar; degrades to silent/plain when not wanted."""

    def __init__(self, *, plain: bool = False, quiet: bool = False) -> None:
        self.plain = plain
        self.quiet = quiet
        self.progress: Any = None
        self.task_id: Any = None
        self._started_lines = 0

    def __call__(self, event: str, payload: dict[str, Any]) -> None:
        if event == "start":
            if self.plain:
                if not self.quiet:
                    print(
                        f"开始扫描 {payload.get('skills', 0)} 个 Skill / "
                        f"{payload.get('total_tasks', 0)} 个任务", file=sys.stderr
                    )
                return
            if self.quiet:
                return
            from rich.console import Console
            from rich.progress import (
                BarColumn,
                Progress,
                TextColumn,
                TimeElapsedColumn,
            )

            self.progress = Progress(
                TextColumn("[bold]扫描中"),
                BarColumn(),
                TextColumn("{task.completed}/{task.total}"),
                TimeElapsedColumn(),
                console=Console(stderr=True),
            )
            self.progress.start()
            self.task_id = self.progress.add_task(
                "skills", total=int(payload.get("total_tasks", 0)) or 1
            )
            return
        if event == "engine_done":
            if self.progress is not None and self.task_id is not None:
                self.progress.advance(self.task_id)
            return
        if event == "finish":
            if self.progress is not None:
                self.progress.stop()
                self.progress = None
            self.quiet = True
            return

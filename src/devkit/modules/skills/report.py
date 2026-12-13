"""Markdown, HTML and CSV reports plus the evidence-ready run directory.

Only the Python standard library is used.  Raw scanner JSON lives under
``artifacts/raw`` and is referenced by hash; it is never rendered as HTML.
"""
from __future__ import annotations

import csv
import html
import json
import os
import secrets
import tempfile
from datetime import datetime
from pathlib import Path
from typing import Any

from devkit.modules.skills.models import (
    AuditRun,
    Completeness,
    Disposition,
    Finding,
    ReviewStatus,
    RiskLevel,
    SkillAudit,
)

RISK_ICON = {
    "CRITICAL": "❌",
    "HIGH": "❌",
    "MEDIUM": "⚠️",
    "LOW": "⚠️",
    "INFO": "ℹ️",
    "NONE": "✅",
    "UNKNOWN": "❓",
}
VERDICT_ICON = {
    "AUDIT_INCOMPLETE": "❌",
    "REVIEW_REQUIRED": "⚠️",
    "RISK_REPORTED": "⚠️",
    "ADVISORY_ONLY": "ℹ️",
    "NO_RISK_REPORTED": "✅",
}
COMPLETENESS_ICON = {
    "COMPLETE": "✅",
    "PARTIAL": "⚠️",
    "FAILED": "❌",
    "NOT_RUN": "⏭️",
}
REVIEW_LABEL = {
    "UNREVIEWED": "未复核",
    "ACKNOWLEDGED": "已确认",
    "CONFIRMED_RISK": "确认为风险",
    "FALSE_POSITIVE": "误报",
    "ACCEPTED_RISK": "接受风险",
    "MITIGATED": "已缓解",
}


def create_run_dir(base: Path, *, module: str = "skills") -> Path:
    base = Path(base).expanduser()
    base.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().astimezone().strftime("%Y%m%d-%H%M%S")
    for _ in range(20):
        candidate = base / f"devkit-{module}-{stamp}-{secrets.token_hex(2)}"
        try:
            candidate.mkdir(mode=0o700)
            break
        except FileExistsError:
            continue
    else:
        raise RuntimeError("could not create a unique report directory")
    (candidate / "artifacts" / "raw").mkdir(parents=True, exist_ok=True)
    (candidate / "artifacts" / "meta").mkdir(parents=True, exist_ok=True)
    (candidate / "logs").mkdir(parents=True, exist_ok=True)
    return candidate


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = tempfile.NamedTemporaryFile(
        "w", encoding="utf-8", newline="", dir=path.parent, delete=False
    )
    try:
        with tmp as handle:
            handle.write(text)
        os.replace(tmp.name, path)
        path.chmod(0o600)
    except Exception:
        try:
            os.unlink(tmp.name)
        except OSError:
            pass
        raise


def md_escape(value: Any) -> str:
    text = "" if value is None else str(value)
    text = html.escape(text.replace("\r\n", " ").replace("\r", " ").replace("\n", " "))
    return (
        text.replace("\\", "\\\\")
        .replace("|", "\\|")
        .replace("`", "\\`")
        .replace("[", "\\[")
        .replace("]", "\\]")
    )


def csv_escape(value: Any) -> str:
    text = "" if value is None else str(value)
    if text.startswith(("=", "+", "-", "@", "\t", "\r", "\n")):
        return "'" + text
    return text


def _csv(path: Path, header: list[str], rows: list[list[Any]]) -> None:
    import io

    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\r\n")
    writer.writerow(header)
    for row in rows:
        writer.writerow([csv_escape(value) for value in row])
    _write(path, "\ufeff" + buffer.getvalue())


def _rel(path: str, run_dir: Path) -> str:
    if not path:
        return ""
    try:
        return str(Path(path).relative_to(run_dir))
    except (ValueError, OSError):
        return path


def _agents(skill: SkillAudit) -> str:
    return ", ".join(skill.agents) or "（未知）"


def _reviewable(skill: SkillAudit) -> list[Finding]:
    return [
        finding
        for finding in skill.findings
        if finding.effective and finding.disposition is not Disposition.ADVISORY
    ]


def _review_label(skill: SkillAudit) -> str:
    reviewable = _reviewable(skill)
    if not reviewable:
        return "—"
    statuses = {finding.review_status for finding in reviewable}
    if statuses == {ReviewStatus.FALSE_POSITIVE}:
        return "误报"
    if ReviewStatus.CONFIRMED_RISK in statuses:
        return "确认为风险"
    if ReviewStatus.UNREVIEWED in statuses:
        return "未复核"
    return "已复核"


def _review_tokens(skill: SkillAudit) -> str:
    values = sorted({finding.review_status.value for finding in _reviewable(skill)})
    return ",".join(values) or "NONE"


def _engine_tokens(skill: SkillAudit) -> str:
    values = sorted({engine.status.value for engine in skill.engines.values()})
    return ",".join(values) or "NOT_RUN"


def _evidence_links(skill: SkillAudit, run_dir: Path) -> str:
    links = []
    for engine in skill.engines.values():
        if not engine.evidence_path:
            continue
        href = html.escape(_rel(engine.evidence_path, run_dir), quote=True)
        links.append(f'<a href="{href}">{html.escape(engine.engine)}</a>')
    return " ".join(links) or "—"


def _engine_status(skill: SkillAudit) -> str:
    parts = []
    for key in ("cisco", "nvidia"):
        engine = skill.engines.get(key)
        if engine is None:
            parts.append(f"{key.upper()} 未运行")
        else:
            parts.append(f"{key.upper()} {engine.status.value}")
    return " / ".join(parts)


def _sorted_skills(run: AuditRun) -> list[SkillAudit]:
    return sorted(
        run.skills,
        key=lambda skill: (
            -skill.risk_level.rank,
            -skill.completeness.rank,
            skill.name.lower(),
        ),
    )


def _finding_rows(run: AuditRun) -> list[list[Any]]:
    rows: list[list[Any]] = []
    for skill in _sorted_skills(run):
        for finding in skill.findings:
            rows.append(
                [
                    skill.asset_id,
                    skill.name,
                    finding.engine,
                    finding.rule_id,
                    finding.normalized_severity,
                    finding.disposition.value,
                    finding.review_status.value,
                    finding.category,
                    finding.title,
                    finding.file,
                    finding.line or "",
                    ", ".join(skill.impact.impacted_agents) or _agents(skill),
                    finding.evidence_ref,
                    finding.fingerprint,
                    finding.content_hash or "",
                    skill.engines[finding.engine].evidence_sha256
                    if finding.engine in skill.engines
                    else "",
                ]
            )
    return rows


def _suppressed_rows(run: AuditRun) -> list[list[Any]]:
    rows: list[list[Any]] = []
    for skill in _sorted_skills(run):
        for engine in skill.engines.values():
            for finding in engine.suppressed:
                rows.append(
                    [
                        skill.asset_id,
                        skill.name,
                        engine.engine,
                        finding.rule_id,
                        finding.normalized_severity,
                        finding.title,
                        finding.file,
                        finding.line or "",
                        finding.evidence_ref,
                        finding.fingerprint,
                    ]
                )
    return rows


def write_reports(run: AuditRun, run_dir: Path) -> Path:
    run_dir = Path(run_dir)
    _write(
        run_dir / "artifacts" / "audit.json",
        json.dumps(run.to_dict(), ensure_ascii=False, indent=2),
    )

    skills = _sorted_skills(run)
    risk_counts = run.risk_counts
    findings = _finding_rows(run)
    risk_findings = [row for row in findings if row[5] == Disposition.RISK.value]
    advisories = [row for row in findings if row[5] == Disposition.ADVISORY.value]
    suppressed_rows = _suppressed_rows(run)

    # ---- CSV -------------------------------------------------------------
    _csv(
        run_dir / "results.csv",
        [
            "asset_id", "skill", "path", "risk_level", "finding_max_severity",
            "completeness", "verdict", "review_required", "divergent",
            "engines", "advisory_count", "unreviewed_findings",
            "impacted_agents", "source_status", "content_hash",
        ],
        [
            [
                skill.asset_id, skill.name, skill.path, skill.risk_level.value,
                skill.finding_max_severity, skill.completeness.value,
                skill.verdict.value, "yes" if skill.review_required else "no",
                "yes" if skill.divergent else "no",
                _engine_status(skill), skill.advisory_count, skill.unreviewed_count,
                ", ".join(skill.impact.impacted_agents) or _agents(skill),
                skill.source.status.value, skill.content_hash or "",
            ]
            for skill in skills
        ],
    )
    _csv(
        run_dir / "findings.csv",
        [
            "asset_id", "skill", "engine", "rule_id", "severity", "raw_disposition",
            "review_status", "category", "title", "file", "line",
            "impacted_agents", "evidence_path", "fingerprint", "content_hash",
            "evidence_sha256",
        ],
        findings,
    )
    coverage_rows: list[list[Any]] = []
    for row in run.coverage:
        coverage_rows.append(
            [
                "directory",
                row.get("agent", ""),
                row.get("path", ""),
                row.get("status", ""),
                row.get("skills", 0),
                "; ".join(row.get("warnings") or []),
                "", "", "", "", "", "", "", "",
            ]
        )
    for skill in skills:
        for engine in skill.engines.values():
            coverage_rows.append(
                [
                    "engine",
                    "",
                    skill.path,
                    engine.status.value,
                    "",
                    engine.completeness_detail,
                    skill.name,
                    engine.engine,
                    engine.engine_version,
                    engine.exit_code if engine.exit_code is not None else "",
                    engine.elapsed_ms,
                    "yes" if engine.cache_hit else "no",
                    engine.completeness.value,
                    engine.error,
                ]
            )
    _csv(
        run_dir / "coverage.csv",
        [
            "type", "agent", "path", "status", "skills", "warnings", "skill",
            "engine", "engine_version", "exit_code", "elapsed_ms", "cache_hit",
            "completeness", "error",
        ],
        coverage_rows,
    )
    impact_rows: list[list[Any]] = []
    for skill in skills:
        impacted = ", ".join(skill.impact.impacted_agents) or _agents(skill)
        rows = skill.findings or [None]
        for finding in rows:
            impact_rows.append(
                [
                    skill.asset_id,
                    skill.name,
                    skill.content_hash or "",
                    finding.engine if finding else "",
                    finding.rule_id if finding else "",
                    finding.normalized_severity if finding else "",
                    skill.risk_level.value,
                    impacted,
                    len(skill.aliases),
                    "yes" if skill.impact.shared else "no",
                    skill.source.status.value,
                    finding.review_status.value if finding else "—",
                    "yes" if skill.review_required else "no",
                    ", ".join(skill.categories),
                ]
            )
    _csv(
        run_dir / "impact.csv",
        [
            "asset_id", "skill", "content_hash", "engine", "rule_id", "severity",
            "risk_level", "impacted_agents", "alias_count", "shared",
            "source_status", "review_status", "review_required", "categories",
        ],
        impact_rows,
    )
    review_records: list[list[Any]] = []
    for skill in skills:
        for finding in skill.findings:
            if finding.review_status is not ReviewStatus.UNREVIEWED:
                review_records.append(
                    [
                        finding.fingerprint, finding.review_status.value,
                        finding.engine, finding.rule_id, skill.name,
                        skill.content_hash or "", finding.title,
                        finding.metadata.get("review_stale_reason", ""),
                    ]
                )
    _csv(
        run_dir / "reviews.csv",
        [
            "fingerprint", "review_status", "engine", "rule_id", "skill",
            "content_hash", "title", "stale_reason",
        ],
        review_records,
    )
    _csv(
        run_dir / "suppressed.csv",
        [
            "asset_id", "skill", "engine", "rule_id", "severity", "title",
            "file", "line", "evidence_path", "fingerprint",
        ],
        suppressed_rows,
    )
    evidence_rows: list[list[Any]] = []
    for skill in skills:
        for engine in skill.engines.values():
            evidence_rows.append(
                [
                    skill.asset_id, skill.name,
                    engine.engine, engine.engine_version, engine.rules_fingerprint,
                    engine.status.value, engine.exit_code or "",
                    engine.elapsed_ms, "yes" if engine.cache_hit else "no",
                    _rel(engine.evidence_path, run_dir), engine.evidence_sha256,
                    " ".join(engine.command), engine.completeness_detail,
                ]
            )
    _csv(
        run_dir / "evidence.csv",
        [
            "asset_id", "skill", "engine", "engine_version", "rules_fingerprint",
            "status", "exit_code", "elapsed_ms", "cache_hit", "evidence_path",
            "evidence_sha256", "command", "completeness_detail",
        ],
        evidence_rows,
    )

    # ---- Markdown --------------------------------------------------------
    lines: list[str] = []
    lines.append("# DevKit Skills 安全审计")
    lines.append("")
    lines.append(f"- 运行 ID：`{md_escape(run.run_id)}`")
    lines.append(f"- 开始：{md_escape(run.started_at)}")
    lines.append(f"- 结束：{md_escape(run.finished_at or '未完成')}")
    lines.append(f"- 范围：{md_escape(run.scope)}")
    lines.append(
        "- 引擎："
        + "；".join(
            f"{md_escape(key)} {md_escape(value)}"
            for key, value in sorted(run.engine_versions.items())
        )
    )
    lines.append(
        f"- 缓存：{'开启' if run.cache_enabled else '关闭'} · 命中 {run.cache_hits}"
    )
    if run.inventory_only:
        lines.append("- 模式：仅盘点，未调用扫描器；本报告没有风险或复核结论")
    lines.append("")
    lines.append("> 风险等级是检查结果，不是恶意判定。未报告风险不代表安全；"
                 "审计不完整不得当作通过。INFO 仅作提示，不计入风险。")
    lines.append("")
    lines.append("## 审计结论")
    lines.append("")
    lines.append("| 指标 | 数量 |")
    lines.append("|---|---|")
    lines.append(f"| Skills | {len(skills)} |")
    if run.inventory_only:
        lines.append("| 扫描状态 | 未运行扫描器；无风险、完整性或复核结论 |")
    else:
        for level in ("CRITICAL", "HIGH", "MEDIUM", "LOW", "NONE", "UNKNOWN"):
            lines.append(f"| 风险 {level} | {risk_counts.get(level, 0)} |")
        lines.append(f"| 提示 INFO（非风险） | {run.advisory_count} |")
        lines.append(f"| 审计完整 | {run.complete_count} |")
        lines.append(f"| 审计部分 | {run.partial_count} |")
        lines.append(f"| 审计失败/未运行 | {run.failed_count} |")
        lines.append(f"| 双引擎分歧 | {run.divergent_count} |")
        lines.append(f"| 待复核 Skills | {run.review_count} |")
        lines.append(f"| 未复核发现 | {run.unreviewed_findings} |")
    lines.append("")
    lines.append("## 风险发现")
    lines.append("")
    if risk_findings:
        lines.append(
            "| Skill | 风险 | 完整性 | 引擎状态 | 规则 | 文件:行 | 复核 | 影响 Agent | 证据 |"
        )
        lines.append("|---|---|---|---|---|---|---|---|---|")
        by_skill: dict[str, list[list[Any]]] = {}
        for row in risk_findings:
            by_skill.setdefault(row[0], []).append(row)
        for skill in skills:
            rows = by_skill.get(skill.asset_id)
            if not rows:
                continue
            for row in rows:
                lines.append(
                    f"| {md_escape(row[1])} | {md_escape(row[4])} | "
                    f"{COMPLETENESS_ICON.get(skill.completeness.value, '')} "
                    f"{skill.completeness.value} | {md_escape(_engine_status(skill))} | "
                    f"`{md_escape(row[3])}` | {md_escape(row[9])}:{md_escape(row[10])} | "
                    f"{REVIEW_LABEL.get(row[6], row[6])} | {md_escape(row[11])} | "
                    f"[原始]({md_escape(_rel(row[12], run_dir))}) |"
                )
    elif run.inventory_only:
        lines.append("仅盘点模式未运行扫描器，因此没有风险结论。")
    else:
        lines.append("本次范围内没有 LOW 及以上的风险发现。")
    lines.append("")
    lines.append("## 提示与建议（INFO）")
    lines.append("")
    if advisories:
        lines.append("| Skill | 引擎 | 规则 | 说明 | 复核 | 证据 |")
        lines.append("|---|---|---|---|---|---|")
        for row in advisories:
            lines.append(
                f"| {md_escape(row[1])} | {md_escape(row[2])} | `{md_escape(row[3])}` | "
                f"{md_escape(row[8])} | {REVIEW_LABEL.get(row[6], row[6])} | "
                f"[原始]({md_escape(_rel(row[12], run_dir))}) |"
            )
    elif run.inventory_only:
        lines.append("仅盘点模式未运行扫描器，因此没有引擎提示。")
    else:
        lines.append("没有 INFO 提示。")
    lines.append("")
    lines.append("## 被策略抑制（仍记录，不计入风险）")
    lines.append("")
    if suppressed_rows:
        lines.append("| Skill | 引擎 | 规则 | 严重度 | 说明 | 证据 |")
        lines.append("|---|---|---|---|---|---|")
        for row in suppressed_rows:
            lines.append(
                f"| {md_escape(row[1])} | {md_escape(row[2])} | `{md_escape(row[3])}` | "
                f"{md_escape(row[4])} | {md_escape(row[5])} | "
                f"[原始]({md_escape(_rel(row[8], run_dir))}) |"
            )
    elif run.inventory_only:
        lines.append("仅盘点模式未运行扫描器，因此没有抑制记录。")
    else:
        lines.append("没有被引擎策略抑制的发现。")
    lines.append("")
    lines.append("## Skill 明细")
    lines.append("")
    lines.append(
        "| Skill | 风险 | 完整性 | 结论 | 引擎状态 | 分歧 | 提示 | 未复核 | 来源 | 影响 Agent |"
    )
    lines.append("|---|---|---|---|---|---|---|---|---|---|")
    for skill in skills:
        if run.inventory_only:
            lines.append(
                f"| {md_escape(skill.name)} | — 未扫描 | — 未运行 | 仅盘点 | "
                f"{md_escape(_engine_status(skill))} | — | — | — | "
                f"{skill.source.status.value} | {md_escape(_agents(skill))} |"
            )
            continue
        lines.append(
            f"| {md_escape(skill.name)} | {RISK_ICON.get(skill.risk_level.value, '')} "
            f"{skill.risk_level.value} | {COMPLETENESS_ICON.get(skill.completeness.value, '')} "
            f"{skill.completeness.value} | {VERDICT_ICON.get(skill.verdict.value, '')} "
            f"{skill.verdict.value} | {md_escape(_engine_status(skill))} | "
            f"{'是' if skill.divergent else '否'} | {skill.advisory_count} | "
            f"{skill.unreviewed_count} | {skill.source.status.value} | "
            f"{md_escape(_agents(skill))} |"
        )
    lines.append("")
    lines.append("## 双引擎分歧")
    lines.append("")
    divergent = [skill for skill in skills if skill.divergent]
    if divergent:
        for skill in divergent:
            detail = "；".join(
                f"{engine.display_name}: {engine.risk_level.value}/{engine.status.value}"
                for engine in skill.engines.values()
            )
            lines.append(f"- **{md_escape(skill.name)}**：{md_escape(detail)}，需人工复核。")
    elif run.inventory_only:
        lines.append("仅盘点模式未运行扫描器，因此没有双引擎分歧结论。")
    else:
        lines.append("未发现双引擎对同一内容给出高风险/低风险的对立结论。")
    lines.append("")
    lines.append("## 来源校验与影响面")
    lines.append("")
    lines.append("| Skill | 来源状态 | 原因/提示 | 影响 Agent | 别名数 | 共享 |")
    lines.append("|---|---|---|---|---|---|")
    for skill in skills:
        notes = skill.source.reasons + skill.source.advisories
        lines.append(
            f"| {md_escape(skill.name)} | {skill.source.status.value} | "
            f"{md_escape('；'.join(notes) or '无异常')} | {md_escape(_agents(skill))} | "
            f"{len(skill.aliases)} | {'是' if skill.impact.shared else '否'} |"
        )
    lines.append("")
    lines.append("## 覆盖与执行")
    lines.append("")
    lines.append("| Agent | 路径 | 状态 | Skills | 警告 |")
    lines.append("|---|---|---|---|---|")
    for row in run.coverage:
        lines.append(
            f"| {md_escape(row.get('agent', ''))} | {md_escape(row.get('path', ''))} | "
            f"{md_escape(row.get('status', ''))} | {row.get('skills', 0)} | "
            f"{md_escape('; '.join(row.get('warnings') or []) or '无')} |"
        )
    lines.append("")
    lines.append("| Skill | 引擎 | 状态 | 完整性 | 退出码 | 耗时 | 缓存 | 失败/降级原因 |")
    lines.append("|---|---|---|---|---|---|---|---|")
    for skill in skills:
        for engine in skill.engines.values():
            reason = engine.completeness_detail or engine.error or "无"
            lines.append(
                f"| {md_escape(skill.name)} | {engine.engine} | {engine.status.value} | "
                f"{engine.completeness.value} | "
                f"{engine.exit_code if engine.exit_code is not None else 'N/A'} | "
                f"{engine.elapsed_ms}ms | {'命中' if engine.cache_hit else '否'} | "
                f"{md_escape(reason)} |"
            )
    lines.append("")
    lines.append("## 证据附件")
    lines.append("")
    lines.append("| Skill | 引擎 | 版本 | 退出码 | 耗时 | 缓存 | 原始证据 | SHA-256 |")
    lines.append("|---|---|---|---|---|---|---|---|")
    for skill in skills:
        for engine in skill.engines.values():
            lines.append(
                f"| {md_escape(skill.name)} | {engine.engine} | "
                f"{md_escape(engine.engine_version)} | "
                f"{engine.exit_code if engine.exit_code is not None else 'N/A'} | "
                f"{engine.elapsed_ms}ms | {'命中' if engine.cache_hit else '否'} | "
                f"[JSON]({md_escape(_rel(engine.evidence_path, run_dir))}) | "
                f"`{md_escape(engine.evidence_sha256)}` |"
            )
    lines.append("")
    lines.append("## 处置建议")
    lines.append("")
    suggestions = _suggestions(skills)
    if suggestions:
        for item in suggestions:
            lines.append(f"- {md_escape(item)}")
    else:
        lines.append("- 无需立即处置；继续关注引擎/规则更新与未审计的插件、Hooks、MCP 配置。")
    lines.append("")
    lines.append("## 已知限制")
    lines.append("")
    lines.append("- 两个扫描器均为静态/规则分析；NVIDIA 使用 `--no-llm`，不代表完整语义审计。")
    lines.append("- 来源校验只覆盖本地文件系统与 SKILL.md 元数据，未验证发布者签名或网络信誉。")
    lines.append("- 插件配置、Hooks、MCP 与运行时网络行为不在本次完整审计范围。")
    lines.append("- 报告不包含凭据；原始 JSON 仍可能含本地路径，请按敏感数据处理。")
    lines.append("- 未报告风险不代表安全；审计不完整的 Skill 不得据此判定通过。")
    lines.append("")
    lines.append("## 附件")
    lines.append("")
    for name in (
        "results.csv", "findings.csv", "coverage.csv", "impact.csv",
        "reviews.csv", "suppressed.csv", "evidence.csv", "index.html",
    ):
        lines.append(f"- [{name}]({name})")
    lines.append("")
    _write(run_dir / "summary.md", "\n".join(lines))

    # ---- HTML ------------------------------------------------------------
    _write(
        run_dir / "index.html",
        _html_report(
            run, run_dir, skills, risk_findings, advisories, suppressed_rows
        ),
    )
    run.report_path = str(run_dir / "index.html")
    return run_dir / "index.html"


def _suggestions(skills: list[SkillAudit]) -> list[str]:
    items: list[str] = []
    for skill in skills:
        if skill.completeness in {Completeness.FAILED, Completeness.NOT_RUN}:
            items.append(
                f"{skill.name}：审计不完整，先修复引擎/超时/解析问题再判断。"
            )
        elif skill.risk_level.rank >= RiskLevel.HIGH.rank:
            items.append(
                f"{skill.name}：高风险，人工复核证据；如确认，先计划隔离，禁止直接删除。"
            )
        elif skill.divergent:
            items.append(
                f"{skill.name}：双引擎分歧，优先人工复核原始 JSON。"
            )
        elif skill.review_required:
            items.append(
                f"{skill.name}：存在需确认的发现或来源异常，进入复核队列。"
            )
    return items[:20]


def _json_attr(value: Any) -> str:
    return html.escape("" if value is None else str(value), quote=True)


def _html_report(
    run: AuditRun,
    run_dir: Path,
    skills: list[SkillAudit],
    risk_findings: list[list[Any]],
    advisories: list[list[Any]],
    suppressed_rows: list[list[Any]],
) -> str:
    counts = run.risk_counts
    incomplete_engines = sum(
        1
        for skill in skills
        for engine in skill.engines.values()
        if engine.completeness is not Completeness.COMPLETE
    )
    if run.inventory_only:
        cards = [
            ("盘点 Skills", len(skills)),
            ("扫描状态", "未运行扫描器"),
            ("缓存命中", run.cache_hits),
        ]
    else:
        cards = [
            ("CRITICAL", counts.get("CRITICAL", 0)),
            ("HIGH", counts.get("HIGH", 0)),
            ("MEDIUM", counts.get("MEDIUM", 0)),
            ("LOW", counts.get("LOW", 0)),
            ("提示 INFO", run.advisory_count),
            ("审计完整", f"{run.complete_count}/{len(skills)}"),
            ("未完成引擎", incomplete_engines),
            ("待复核", run.review_count),
            ("缓存命中", run.cache_hits),
        ]
    card_html = "".join(
        f'<div class="card"><span>{html.escape(str(label))}</span><strong>{html.escape(str(value))}</strong></div>'
        for label, value in cards
    )

    skill_rows = []
    for skill in skills:
        if run.inventory_only:
            risk_cell = "— 未扫描"
            completeness_cell = "— 未运行"
            verdict_cell = "仅盘点"
            divergence_cell = "—"
            advisory_cell = "—"
            review_cell = "—"
            risk_token = "UNSCANNED"
        else:
            risk_cell = (
                f"{RISK_ICON.get(skill.risk_level.value, '')} "
                f"{html.escape(skill.risk_level.value)}"
                f"<br><small>最高单条 "
                f"{html.escape(skill.finding_max_severity)}</small>"
            )
            completeness_cell = (
                f"{COMPLETENESS_ICON.get(skill.completeness.value, '')} "
                f"{html.escape(skill.completeness.value)}"
            )
            verdict_cell = (
                f"{VERDICT_ICON.get(skill.verdict.value, '')} "
                f"{html.escape(skill.verdict.value)}"
            )
            divergence_cell = "是" if skill.divergent else "否"
            advisory_cell = str(skill.advisory_count)
            review_cell = (
                f"{html.escape(_review_label(skill))}"
                f"<br><small>{skill.unreviewed_count} 条未复核</small>"
            )
            risk_token = skill.risk_level.value
        skill_rows.append(
            "<tr "
            f'data-risk="{_json_attr(risk_token)}" '
            f'data-completeness="{_json_attr(skill.completeness.value)}" '
            f'data-review="{"yes" if skill.review_required else "no"}" '
            f'data-review-status="{_json_attr(_review_tokens(skill))}" '
            f'data-engine="{_json_attr(_engine_tokens(skill))}" '
            f'data-source="{_json_attr(skill.source.status.value)}" '
            f'data-text="{_json_attr((skill.name + " " + " ".join(skill.agents)).lower())}">'
            f"<td><strong>{html.escape(skill.name)}</strong><br><small>{html.escape(skill.path)}</small></td>"
            f"<td>{risk_cell}</td>"
            f"<td>{completeness_cell}</td>"
            f"<td>{verdict_cell}</td>"
            f"<td>{html.escape(_engine_status(skill))}</td>"
            f"<td>{divergence_cell}</td>"
            f"<td>{advisory_cell}</td>"
            f"<td>{review_cell}</td>"
            f"<td>{html.escape(_agents(skill))}</td>"
            f"<td>{html.escape(skill.source.status.value)}</td>"
            f"<td>{_evidence_links(skill, run_dir)}</td>"
            "</tr>"
        )

    def finding_table(rows: list[list[Any]], disposition: str) -> str:
        if not rows:
            return "<p class=\"empty\">没有记录。</p>"
        body = []
        for row in rows:
            evidence = _rel(row[12], run_dir)
            body.append(
                f"<tr><td>{html.escape(str(row[1]))}</td>"
                f"<td>{html.escape(str(row[2]))}</td>"
                f"<td><code>{html.escape(str(row[3]))}</code></td>"
                f"<td>{html.escape(str(row[4]))}</td>"
                f"<td>{html.escape(str(row[6]))}</td>"
                f"<td>{html.escape(str(row[7]))}</td>"
                f"<td>{html.escape(str(row[8]))}<br><small>{html.escape(str(row[9]))}:{html.escape(str(row[10]))}</small></td>"
                f"<td>{html.escape(str(row[11]))}</td>"
                f"<td><a href=\"{html.escape(evidence, quote=True)}\">原始 JSON</a></td></tr>"
            )
        return (
            "<table class=\"findings\"><thead><tr><th>Skill</th><th>引擎</th><th>规则</th>"
            "<th>严重度</th><th>复核</th><th>类别</th><th>说明</th><th>影响 Agent</th><th>证据</th>"
            "</tr></thead><tbody>" + "".join(body) + "</tbody></table>"
        )

    suppressed_html = (
        "<table><thead><tr><th>Skill</th><th>引擎</th><th>规则</th>"
        "<th>严重度</th><th>说明</th><th>证据</th></tr></thead><tbody>"
        + "".join(
            f"<tr><td>{html.escape(str(row[1]))}</td>"
            f"<td>{html.escape(str(row[2]))}</td>"
            f"<td><code>{html.escape(str(row[3]))}</code></td>"
            f"<td>{html.escape(str(row[4]))}</td>"
            f"<td>{html.escape(str(row[5]))}</td>"
            f"<td><a href=\"{html.escape(_rel(str(row[8]), run_dir), quote=True)}\">原始 JSON</a></td></tr>"
            for row in suppressed_rows
        )
        + "</tbody></table>"
    ) if suppressed_rows else "<p class=\"empty\">没有被引擎策略抑制的发现。</p>"

    coverage_rows = "".join(
        f"<tr><td>{html.escape(str(row.get('agent', '')))}</td>"
        f"<td>{html.escape(str(row.get('path', '')))}</td>"
        f"<td>{html.escape(str(row.get('status', '')))}</td>"
        f"<td>{row.get('skills', 0)}</td>"
        f"<td>{html.escape('; '.join(row.get('warnings') or []) or '无')}</td></tr>"
        for row in run.coverage
    )

    engine_coverage_rows = "".join(
        f"<tr><td>{html.escape(skill.name)}</td>"
        f"<td>{html.escape(engine.engine)}</td>"
        f"<td>{html.escape(engine.status.value)}</td>"
        f"<td>{html.escape(engine.completeness.value)}</td>"
        f"<td>{html.escape(str(engine.exit_code if engine.exit_code is not None else 'N/A'))}</td>"
        f"<td>{engine.elapsed_ms}ms</td>"
        f"<td>{'命中' if engine.cache_hit else '否'}</td>"
        f"<td>{html.escape(engine.completeness_detail or engine.error or '无')}</td></tr>"
        for skill in skills
        for engine in skill.engines.values()
    )

    evidence_rows = "".join(
        f"<tr><td>{html.escape(skill.name)}</td>"
        f"<td>{html.escape(engine.engine)}</td>"
        f"<td>{html.escape(engine.engine_version)}</td>"
        f"<td>{html.escape(str(engine.exit_code if engine.exit_code is not None else 'N/A'))}</td>"
        f"<td>{engine.elapsed_ms}ms</td>"
        f"<td>{'命中' if engine.cache_hit else '否'}</td>"
        f"<td><a href=\"{html.escape(_rel(engine.evidence_path, run_dir), quote=True)}\">JSON</a></td>"
        f"<td><code>{html.escape(engine.evidence_sha256)}</code></td></tr>"
        for skill in skills
        for engine in skill.engines.values()
    )

    suggestion_items = "".join(f"<li>{html.escape(item)}</li>" for item in _suggestions(skills)) or "<li>无需立即处置。</li>"

    if run.inventory_only:
        notice_html = (
            "仅盘点：未调用扫描器，本报告不含风险或复核结论。"
            "风险等级是检查结果，不是恶意判定；禁止依据本报告自动删除 Skills。"
        )
    else:
        notice_html = (
            "风险等级是检查结果，不是恶意判定。未报告风险不代表安全；"
            "审计不完整不得当作通过。INFO 仅作提示，不计入风险。"
            "禁止依据本报告自动删除 Skills。"
        )

    title = f"DevKit Skills 安全审计 · {run.run_id}"
    return f"""<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{html.escape(title)}</title>
<style>
:root{{--fg:#172332;--muted:#586474;--line:#d8dee8;--bg:#fff;--card:#f6f8fb;--accent:#145c9e;--warn:#8a5a00;--bad:#a4232b;--ok:#1d6b3a}}
@media (prefers-color-scheme:dark){{:root{{--fg:#e8edf4;--muted:#a9b4c2;--line:#39424f;--bg:#11161d;--card:#1a222c;--accent:#7ab8ff;--warn:#f0c36a;--bad:#ff8790;--ok:#7ddba0}}}}
*{{box-sizing:border-box}}body{{margin:0;background:var(--bg);color:var(--fg);font:15px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}}
main{{max-width:1180px;margin:0 auto;padding:36px 22px 64px}}h1{{font-size:28px;letter-spacing:-.02em;margin:0 0 6px}}h2{{font-size:19px;margin:34px 0 12px}}small,.muted{{color:var(--muted)}}a{{color:var(--accent)}}
.meta{{display:flex;flex-wrap:wrap;gap:8px 22px;color:var(--muted);font-size:13px;margin:10px 0 18px}}
.notice{{border-left:3px solid var(--warn);background:var(--card);padding:10px 14px;margin:16px 0;color:var(--fg)}}
.cards{{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin:18px 0}}
.card{{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px}} .card span{{display:block;color:var(--muted);font-size:12px}} .card strong{{font-size:22px}}
.filters{{display:flex;flex-wrap:wrap;gap:10px;margin:14px 0}}input,select{{font:inherit;padding:7px 9px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg);max-width:100%}}
table{{border-collapse:collapse;width:100%;font-size:13px}}th,td{{text-align:left;padding:9px 8px;border-bottom:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere}}th{{color:var(--muted);font-weight:600;background:var(--card)}}
code{{font-size:12px}} .empty{{color:var(--muted)}} .scroll{{overflow:auto;border:1px solid var(--line);border-radius:8px}}
footer{{margin-top:40px;color:var(--muted);font-size:12px}} @media print{{.filters{{display:none}}body{{background:#fff;color:#000}}a{{color:#000}}}}
</style>
<main>
<h1>DevKit · Skills 安全审计</h1>
<div class="meta"><span>运行 {html.escape(run.run_id)}</span><span>{html.escape(run.started_at)}</span><span>{html.escape(run.finished_at or '未完成')}</span><span>{html.escape(run.scope)}</span></div>
<div class="notice">{html.escape(notice_html)}</div>
<div class="cards">{card_html}</div>
<p class="muted">引擎：{html.escape('；'.join(f'{k} {v}' for k, v in sorted(run.engine_versions.items())))} · 缓存 {'开启' if run.cache_enabled else '关闭'}</p>
<h2>Skills 总览</h2>
<div class="filters">
<label>搜索 <input id="q" type="search" placeholder="Skill 或 Agent"></label>
<label>风险 <select id="risk"><option value="">全部</option><option>CRITICAL</option><option>HIGH</option><option>MEDIUM</option><option>LOW</option><option>NONE</option><option>UNKNOWN</option><option value="UNSCANNED">未扫描（仅盘点）</option></select></label>
<label>完整性 <select id="completeness"><option value="">全部</option><option>COMPLETE</option><option>PARTIAL</option><option>FAILED</option><option>NOT_RUN</option></select></label>
<label>复核 <select id="review"><option value="">全部</option><option value="yes">需复核</option><option value="no">否</option></select></label>
<label>复核状态 <select id="review-status"><option value="">全部</option><option>UNREVIEWED</option><option>ACKNOWLEDGED</option><option>CONFIRMED_RISK</option><option>FALSE_POSITIVE</option><option>ACCEPTED_RISK</option><option>MITIGATED</option><option>NONE</option></select></label>
<label>引擎状态 <select id="engine-status"><option value="">全部</option><option>OK</option><option>PARTIAL</option><option>TIMEOUT</option><option>EXIT_ERROR</option><option>CONFIG_ERROR</option><option>PARSE_ERROR</option><option>SCHEMA_MISMATCH</option><option>MISSING_ENGINE</option><option>SKIPPED</option><option>INTERRUPTED</option><option>NOT_RUN</option></select></label>
<label>来源 <select id="source"><option value="">全部</option><option>VERIFIED_LOCAL</option><option>ADVISORY</option><option>SUSPICIOUS</option><option>BROKEN</option><option>UNKNOWN</option></select></label>
</div>
<div class="scroll"><table id="skills"><thead><tr><th>Skill</th><th>风险</th><th>完整性</th><th>结论</th><th>引擎状态</th><th>分歧</th><th>INFO</th><th>复核</th><th>影响 Agent</th><th>来源</th><th>证据</th></tr></thead><tbody>{''.join(skill_rows)}</tbody></table></div>
<h2>风险发现</h2>
{finding_table(risk_findings, 'RISK')}
<h2>提示与建议（INFO）</h2>
{finding_table(advisories, 'ADVISORY')}
<h2>被策略抑制（仍记录，不计入风险）</h2>
{suppressed_html}
<h2>目录覆盖</h2>
<div class="scroll"><table><thead><tr><th>Agent</th><th>路径</th><th>状态</th><th>Skills</th><th>警告</th></tr></thead><tbody>{coverage_rows}</tbody></table></div>
<h3>引擎执行覆盖</h3>
<div class="scroll"><table><thead><tr><th>Skill</th><th>引擎</th><th>状态</th><th>完整性</th><th>退出码</th><th>耗时</th><th>缓存</th><th>失败/降级原因</th></tr></thead><tbody>{engine_coverage_rows}</tbody></table></div>
<h2>证据附件</h2>
<div class="scroll"><table><thead><tr><th>Skill</th><th>引擎</th><th>版本</th><th>退出码</th><th>耗时</th><th>缓存</th><th>原始 JSON</th><th>SHA-256</th></tr></thead><tbody>{evidence_rows}</tbody></table></div>
<h2>处置建议</h2><ul>{suggestion_items}</ul>
<h2>已知限制</h2>
<ul><li>静态/规则分析不等于完整语义审计；NVIDIA 使用 <code>--no-llm</code>。</li><li>来源校验未验证发布者签名或网络信誉。</li><li>插件、Hooks、MCP 与运行时行为未完整审计。</li><li>原始 JSON 可能含本地路径，请按敏感数据处理。</li></ul>
<footer>Markdown <a href="summary.md">summary.md</a> · CSV <a href="results.csv">results</a> / <a href="findings.csv">findings</a> / <a href="coverage.csv">coverage</a> / <a href="impact.csv">impact</a> / <a href="reviews.csv">reviews</a> / <a href="suppressed.csv">suppressed</a> / <a href="evidence.csv">evidence</a></footer>
</main>
<script>
(function(){{
  const q=document.getElementById('q'), risk=document.getElementById('risk'),
    comp=document.getElementById('completeness'), rev=document.getElementById('review'),
    revStatus=document.getElementById('review-status'),
    engineStatus=document.getElementById('engine-status'),
    src=document.getElementById('source');
  const rows=[...document.querySelectorAll('#skills tbody tr')];
  function has(value, list){{ return !value || list.split(',').includes(value); }}
  function apply(){{
    const text=(q.value||'').toLowerCase();
    for(const row of rows){{
      const okText=!text||row.dataset.text.includes(text);
      const okRisk=!risk.value||row.dataset.risk===risk.value;
      const okComp=!comp.value||row.dataset.completeness===comp.value;
      const okRev=!rev.value||row.dataset.review===rev.value;
      const okRevStatus=has(revStatus.value, row.dataset.reviewStatus||'');
      const okEngine=has(engineStatus.value, row.dataset.engine||'');
      const okSrc=!src.value||row.dataset.source===src.value;
      row.hidden=!(okText&&okRisk&&okComp&&okRev&&okRevStatus&&okEngine&&okSrc);
    }}
  }}
  for(const el of [q,risk,comp,rev,revStatus,engineStatus,src]) el.addEventListener('input',apply);
}})();
</script>
</html>
"""

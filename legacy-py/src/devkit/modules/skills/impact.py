"""Cross-agent impact derived from content deduplication and source aliases."""
from __future__ import annotations

from devkit.modules.skills.inventory import Asset
from devkit.modules.skills.models import ImpactAssessment


def assess_impact(asset: Asset) -> ImpactAssessment:
    agents = sorted(set(asset.agents))
    aliases = sorted(set(asset.aliases))
    notes: list[str] = []
    if len(agents) > 1:
        notes.append("同一内容被多个 Agent 引用；修复或隔离会影响全部别名")
    if len(aliases) > 1:
        notes.append(f"存在 {len(aliases)} 个别名路径；运行上下文仍需逐一确认")
    copies = sorted(set(getattr(asset, "copies", []) or []))
    if len(copies) > 1:
        notes.append(
            f"存在 {len(copies)} 个同内容副本；隔离前必须确认目标路径，其他副本不会自动处理"
        )
    if "缓存/历史候选" in asset.categories:
        notes.append("包含缓存/历史来源，可能不是当前运行位置")
    if "插件附带候选" in asset.categories:
        notes.append("包含插件来源；插件代码、Hooks、MCP 未在本次范围完整审计")
    if "内置候选" in asset.categories:
        notes.append("包含内置来源；升级或回滚可能覆盖该内容")
    return ImpactAssessment(
        impacted_agents=agents,
        aliases=aliases,
        categories=sorted(set(asset.categories)),
        shared=len(agents) > 1 or len(aliases) > 1,
        notes=notes,
    )

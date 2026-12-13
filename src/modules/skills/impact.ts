/** Cross-agent impact derived from content deduplication and source aliases. */
import { ImpactAssessment } from "./models.ts";
import { sortedUnique } from "./pyutil.ts";

export interface ImpactAsset {
  agents: string[];
  aliases: string[];
  categories: string[];
  copies?: string[];
}

export function assessImpact(asset: ImpactAsset): ImpactAssessment {
  const agents = sortedUnique(asset.agents);
  const aliases = sortedUnique(asset.aliases);
  const notes: string[] = [];
  if (agents.length > 1) notes.push("同一内容被多个 Agent 引用；修复或隔离会影响全部别名");
  if (aliases.length > 1) notes.push(`存在 ${aliases.length} 个别名路径；运行上下文仍需逐一确认`);
  const copies = sortedUnique(asset.copies ?? []);
  if (copies.length > 1) {
    notes.push(`存在 ${copies.length} 个同内容副本；隔离前必须确认目标路径，其他副本不会自动处理`);
  }
  if (asset.categories.includes("缓存/历史候选")) {
    notes.push("包含缓存/历史来源，可能不是当前运行位置");
  }
  if (asset.categories.includes("插件附带候选")) {
    notes.push("包含插件来源；插件代码、Hooks、MCP 未在本次范围完整审计");
  }
  if (asset.categories.includes("内置候选")) {
    notes.push("包含内置来源；升级或回滚可能覆盖该内容");
  }
  return new ImpactAssessment({
    impacted_agents: agents,
    aliases,
    categories: sortedUnique(asset.categories),
    shared: agents.length > 1 || aliases.length > 1,
    notes,
  });
}

import type { Args } from "../../core/policy.ts";
import type { Check } from "../../core/status.ts";
import { inspectPath } from "../package/inspect.ts";

export const AGENTS = ["claude", "codex", "gemini", "kimi", "cursor", "opencode"] as const;

export function inspectAgents(args: Args): Check[] {
  return inspectPath(AGENTS, args.action === "duplicates");
}

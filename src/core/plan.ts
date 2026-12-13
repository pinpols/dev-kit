/**
 * Generic reversible change-plan & backup-manifest primitives.
 *
 * Implements DevKit's three-phase mutation contract:
 *   1. Pre-check & persist a checksummed PlanEnvelope (dry-run / plan).
 *   2. Verify checksum before applying (reject tampered or unknown plans).
 *   3. Move originals to a non-overlapping backup path before mutating, and
 *      automatically restore on failure.
 */
import { mkdirSync, readFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { atomicWriteFile, lexists, sha256Text } from "./fs.ts";
import { isoUtc } from "./time.ts";

export class PlanError extends Error {}

export interface PlanEnvelope<TItem = Record<string, unknown>> {
  schema_version: "1.0";
  plan_id: string;
  module: string;
  action: string;
  created_at: string;
  operator: string;
  reason: string;
  items: TItem[];
  checksum: string;
}

export interface BackupMoveResult {
  source: string;
  backup: string;
  rolledBack: boolean;
}

/** Deterministic key-sorted JSON serialization (Gemini CLI stable-stringify pattern). */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  const pairs = keys
    .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`);
  return `{${pairs.join(",")}}`;
}

function canonicalBody<TItem>(plan: Omit<PlanEnvelope<TItem>, "checksum">): string {
  return stableStringify(plan);
}

export function createPlanEnvelope<TItem>(input: {
  plan_id: string;
  module: string;
  action: string;
  operator: string;
  reason: string;
  items: TItem[];
  created_at?: string;
}): PlanEnvelope<TItem> {
  const body: Omit<PlanEnvelope<TItem>, "checksum"> = {
    schema_version: "1.0",
    plan_id: input.plan_id,
    module: input.module,
    action: input.action,
    created_at: input.created_at ?? isoUtc(),
    operator: input.operator,
    reason: input.reason,
    items: input.items,
  };
  return { ...body, checksum: sha256Text(canonicalBody(body)) };
}

export function verifyPlanEnvelope<TItem>(plan: PlanEnvelope<TItem>): boolean {
  if (plan.schema_version !== "1.0" || !plan.checksum || !Array.isArray(plan.items)) return false;
  const { checksum, ...body } = plan;
  return sha256Text(canonicalBody(body)) === checksum;
}

export function writePlanFile<TItem>(path: string, plan: PlanEnvelope<TItem>): void {
  if (!verifyPlanEnvelope(plan)) throw new PlanError("计划校验和无效，拒绝写入");
  atomicWriteFile(path, `${JSON.stringify(plan, null, 2)}\n`, { mode: 0o600 });
}

export function readPlanFile<TItem = Record<string, unknown>>(path: string): PlanEnvelope<TItem> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new PlanError(`无法读取或解析计划文件: ${path}`);
  }
  const plan = parsed as PlanEnvelope<TItem>;
  if (!plan || typeof plan !== "object" || !verifyPlanEnvelope(plan)) {
    throw new PlanError(`计划文件校验和不一致或格式无效: ${path}`);
  }
  return plan;
}

/**
 * Move `source` to `backup` (refusing to overwrite an existing backup), then
 * run `mutate()`. If `mutate()` throws and `source` is unoccupied, restore
 * `backup` back to `source` before rethrowing.
 */
export async function mutateWithBackup(
  source: string,
  backup: string,
  mutate: () => void | Promise<void>,
): Promise<BackupMoveResult> {
  if (!lexists(source)) throw new PlanError(`源路径不存在: ${source}`);
  if (lexists(backup)) throw new PlanError(`备份目标已存在，拒绝覆盖: ${backup}`);

  mkdirSync(dirname(backup), { recursive: true, mode: 0o700 });
  renameSync(source, backup);

  try {
    await mutate();
    return { source, backup, rolledBack: false };
  } catch (exc) {
    if (!lexists(source)) {
      renameSync(backup, source);
    }
    throw exc;
  }
}

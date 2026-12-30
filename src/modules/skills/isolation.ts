/**
 * Recoverable isolation: plan, move, verify, restore. Never deletes.
 * Port of devkit/modules/skills/isolation.py. The plan JSON, manifest and the
 * isolation_records rows are wire-compatible with the Python implementation.
 */
import { chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Database } from "../../core/db.ts";
import { throwIfAborted } from "../../core/interrupt.ts";
import { assertSafeWritePath } from "../../core/policy.ts";
import { isoUtc } from "../../core/time.ts";
import { pyDumps } from "./cache.ts";
import {
  cleanupPreMoveQuarantine,
  currentHash,
  exists,
  hooks,
  IsolationError,
  isSymlink,
  pyPath,
  type Row,
  readPlan,
  resolved,
  writeFileAtomic,
} from "./isolation-plan.ts";
import { pyStr } from "./models.ts";
import { sortedUnique } from "./pyutil.ts";

export {
  type CreatePlanOptions,
  createPlan,
  defaultPlansDir,
  defaultQuarantineDir,
  hooks,
  IsolationError,
  IsolationPlan,
  type IsolationPlanInit,
  listRecords,
} from "./isolation-plan.ts";
export { restore } from "./isolation-restore.ts";

export interface ValidatedIsolationPlan {
  plan: ReturnType<typeof readPlan>;
  record: Row;
  real: string;
  root: string;
  quarantine: string;
  agents: string[];
  aliases: string[];
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Shared read-only preflight validation used by both `skills isolate apply`'s
 * confirmation preview (`describeMutation`) and actual `applyPlan()` execution
 * so invalid/stale/missing plans are rejected before confirmation and the
 * displayed physical target always matches the real moved directory.
 */
export function validatePlanForApply(
  db: Database | null,
  planPath: string,
): ValidatedIsolationPlan {
  if (db === null) throw new IsolationError("database is required to apply an isolation plan");
  const plan = readPlan(planPath);
  if (plan.status !== "PLANNED") {
    throw new IsolationError(`plan status is ${plan.status}, expected PLANNED`);
  }
  const record = db.get("SELECT * FROM isolation_records WHERE plan_id = ?", [plan.plan_id]);
  if (record === undefined) {
    throw new IsolationError("plan is not recorded in the database; refusing to apply");
  }
  if (isSymlink(planPath) || resolve(record.manifest_path) !== resolve(planPath)) {
    throw new IsolationError("plan file is not the one recorded for this plan id");
  }
  if (record.status !== "PLANNED") {
    throw new IsolationError(`recorded plan status is ${record.status}, expected PLANNED`);
  }
  if (
    record.isolation_id !== plan.isolation_id ||
    record.quarantine_path !== join(pyPath(plan.quarantine_root), plan.isolation_id) ||
    record.reason !== plan.reason ||
    record.operator !== plan.operator ||
    pyStr(record.asset_id) !== plan.asset_id ||
    pyStr(record.real_path) !== plan.real_path ||
    pyStr(record.content_hash) !== pyStr(plan.expected_hash)
  ) {
    throw new IsolationError("plan contents do not match the recorded plan; refusing to apply");
  }
  const dbAgents = sortedUnique(
    db
      .all("SELECT DISTINCT agent FROM skill_sources WHERE asset_id = ?", [plan.asset_id])
      .map((item) => String(item.agent)),
  );
  const dbAliases = sortedUnique(
    db
      .all("SELECT alias_path FROM skill_sources WHERE asset_id = ?", [plan.asset_id])
      .map((item) => String(item.alias_path)),
  );
  const planAgents = sortedUnique(plan.agents);
  const planAliases = sortedUnique(plan.aliases);
  if (!sameStringList(planAgents, dbAgents) || !sameStringList(planAliases, dbAliases)) {
    throw new IsolationError(
      "plan impact scope (agents/aliases) does not match database records; regenerate the plan",
    );
  }
  const real = pyPath(plan.real_path);
  if (resolved(real) !== real || !exists(real)) throw new IsolationError("target no longer exists");
  // Re-resolve every recorded alias against the live filesystem immediately before
  // confirmation/execution: DB scope alone cannot catch a symlink retargeted after
  // the plan was generated.
  for (const alias of dbAliases) {
    let target: string;
    try {
      target = realpathSync(alias);
    } catch {
      throw new IsolationError(
        `alias entry ${alias} is missing or unresolvable; re-scan and regenerate the plan`,
      );
    }
    if (pyPath(target) !== real) {
      throw new IsolationError(
        `alias entry ${alias} now points to ${pyPath(target)} instead of ${real}; re-scan and regenerate the plan`,
      );
    }
  }
  assertSafeWritePath(real);
  if (currentHash(real) !== plan.expected_hash) {
    throw new IsolationError("target content changed after planning; refusing to move");
  }
  const root = pyPath(plan.quarantine_root);
  if (resolved(root) !== root) throw new IsolationError("quarantine path changed after planning");
  assertSafeWritePath(root);
  const quarantine = join(root, plan.isolation_id);
  assertSafeWritePath(quarantine);
  if (exists(quarantine) || isSymlink(quarantine)) {
    throw new IsolationError("quarantine destination already exists");
  }
  return { plan, record, real, root, quarantine, agents: dbAgents, aliases: dbAliases };
}

export function applyPlan(
  db: Database | null,
  planPath: string,
  options: { signal?: AbortSignal } = {},
): Row {
  if (db === null) throw new IsolationError("database is required to apply an isolation plan");
  // Refuse before any filesystem change when the caller already asked to stop.
  throwIfAborted(options.signal);
  const { plan, real, root, quarantine } = validatePlanForApply(db, planPath);
  const rootCreated = !exists(root);
  mkdirSync(root, { recursive: true });
  if (rootCreated) {
    try {
      chmodSync(root, 0o700);
    } catch {}
  }
  if (statSync(real).dev !== statSync(root).dev) {
    throw new IsolationError("quarantine is on a different filesystem; refusing non-atomic move");
  }
  throwIfAborted(options.signal);
  const originalPlanRaw = readFileSync(planPath, "utf8");
  const payload = join(quarantine, "payload");
  const manifestPath = join(quarantine, "manifest.json");
  mkdirSync(quarantine, { mode: 0o700 });
  const backup = join(quarantine, "backup");
  try {
    hooks.copyTree(real, backup);
  } catch {
    const cleaned = cleanupPreMoveQuarantine(quarantine);
    throw new IsolationError(
      cleaned
        ? "backup failed; no move attempted"
        : "backup failed; no move attempted (quarantine directory could not be cleaned; manual cleanup required before retry)",
    );
  }
  if (currentHash(backup) !== plan.expected_hash || currentHash(real) !== plan.expected_hash) {
    const cleaned = cleanupPreMoveQuarantine(quarantine);
    throw new IsolationError(
      cleaned
        ? "backup verification failed; no move attempted"
        : "backup verification failed; no move attempted (quarantine directory could not be cleaned; manual cleanup required before retry)",
    );
  }
  // Last abortable boundary: the move below is the single irreversible step.
  // Clean up the pure-copy scaffolding so an interrupted apply leaves nothing behind.
  try {
    throwIfAborted(options.signal);
  } catch (error) {
    cleanupPreMoveQuarantine(quarantine);
    throw error;
  }
  try {
    renameSync(real, payload);
  } catch (error) {
    const cleaned = cleanupPreMoveQuarantine(quarantine);
    throw new IsolationError(
      cleaned
        ? `move failed: ${(error as Error).message}`
        : `move failed (quarantine directory could not be cleaned; manual cleanup required before retry): ${(error as Error).message}`,
    );
  }
  let planUpdated = false;
  let dbUpdated = false;
  try {
    if (currentHash(payload) !== plan.expected_hash) {
      throw new IsolationError("content changed during move");
    }
    const stat = statSync(payload);
    const manifest = {
      schema_version: 1,
      backup_path: backup,
      isolation_id: plan.isolation_id,
      plan_id: plan.plan_id,
      asset_id: plan.asset_id,
      original_path: plan.real_path,
      display_path: plan.original_path,
      aliases: plan.aliases,
      agents: plan.agents,
      content_hash: plan.expected_hash,
      mode: `0o${(stat.mode & 0o7777).toString(8)}`,
      uid: stat.uid,
      gid: stat.gid,
      reason: plan.reason,
      operator: plan.operator,
      created_at: plan.created_at,
      applied_at: isoUtc(),
      type: "directory",
    };
    writeFileAtomic(manifestPath, pyDumps(manifest, { indent: 2 }), 0o600);
    plan.status = "APPLIED";
    writeFileAtomic(planPath, pyDumps(plan.toDict(), { indent: 2 }), 0o600);
    planUpdated = true;
    db.transaction(() => {
      db.run(
        "UPDATE isolation_records SET quarantine_path=?, status=?, manifest_path=?," +
          " updated_at=? WHERE isolation_id=?",
        [quarantine, "APPLIED", manifestPath, isoUtc(), plan.isolation_id],
      );
    });
    dbUpdated = true;
  } catch (error) {
    // Compensating rollback: move payload back only if original path is free,
    // restore the plan file and DB row if already updated, and clean up the
    // quarantine scaffolding only when every step rolled back cleanly.
    let payloadRestored = false;
    try {
      if (resolved(real) === real && !exists(real) && !isSymlink(real) && exists(payload)) {
        renameSync(payload, real);
        payloadRestored = exists(real) && !exists(payload);
      }
    } catch {}

    let planRestored = !planUpdated;
    if (planUpdated) {
      plan.status = "PLANNED";
      try {
        writeFileAtomic(planPath, originalPlanRaw, 0o600);
        planRestored = true;
      } catch {}
    }

    let dbRestored = !dbUpdated;
    if (dbUpdated) {
      try {
        db.transaction(() => {
          db.run(
            "UPDATE isolation_records SET status=?, manifest_path=?, updated_at=? WHERE isolation_id=?",
            ["PLANNED", planPath, isoUtc(), plan.isolation_id],
          );
        });
        dbRestored = true;
      } catch {}
    }

    if (payloadRestored && planRestored && dbRestored) {
      const quarantineCleaned = cleanupPreMoveQuarantine(quarantine);
      if (quarantineCleaned) {
        throw new IsolationError(`apply failed; rolled back cleanly: ${(error as Error).message}`);
      }
      throw new IsolationError(
        `apply failed; asset restored, but quarantine directory could not be cleaned (manual cleanup required before retry): ${(error as Error).message}`,
      );
    }
    const pending: string[] = [];
    if (!payloadRestored) pending.push("asset still in quarantine payload");
    if (!planRestored) pending.push("plan file could not be restored to PLANNED");
    if (!dbRestored) pending.push("database row could not be restored to PLANNED");
    throw new IsolationError(
      `apply failed; rollback incomplete, manual recovery required (${pending.join("; ")}): ${(error as Error).message}`,
    );
  }
  return {
    isolation_id: plan.isolation_id,
    quarantine_path: quarantine,
    manifest_path: manifestPath,
    payload_returned: real,
    status: "APPLIED",
  };
}

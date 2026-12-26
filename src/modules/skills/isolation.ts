/**
 * Recoverable isolation: plan, move, verify, restore. Never deletes.
 * Port of devkit/modules/skills/isolation.py. The plan JSON, manifest and the
 * isolation_records rows are wire-compatible with the Python implementation.
 */
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  cpSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, normalize, relative, resolve } from "node:path";
import type { Database } from "../../core/db.ts";
import { escapesRoot } from "../../core/fs.ts";
import { throwIfAborted } from "../../core/interrupt.ts";
import { assertSafeWritePath } from "../../core/policy.ts";
import { isoUtc } from "../../core/time.ts";
import { pyDumps, pySorted } from "./cache.ts";
import { fingerprintTree } from "./inventory.ts";
import { pyStr } from "./models.ts";
import { pyJsonLoads } from "./pyjson.ts";

export const defaultQuarantineDir = (): string =>
  join(process.env.HOME || homedir(), ".local", "share", "devkit", "quarantine");
export const defaultPlansDir = (): string =>
  join(process.env.HOME || homedir(), ".local", "share", "devkit", "isolation-plans");

export class IsolationError extends Error {}

type Row = Record<string, any>;

/** Seams that Python's tests monkeypatch (module attributes / shutil.copytree). */
export const hooks = {
  currentHash(path: string): string | null {
    return fingerprintTree(path)[0];
  },
  copyTree(source: string, target: string): void {
    cpSync(source, target, { recursive: true, verbatimSymlinks: true, errorOnExist: true });
  },
};

const currentHash = (path: string): string | null => hooks.currentHash(path);

/** Atomically write UTF-8 text to `targetPath` via a sibling temporary file + rename. */
function writeFileAtomic(targetPath: string, content: string, mode = 0o600): void {
  const tmpPath = `${targetPath}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(tmpPath, content, { encoding: "utf8", mode });
    try {
      chmodSync(tmpPath, mode);
    } catch {}
    renameSync(tmpPath, targetPath);
  } catch (error) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {}
    throw error;
  }
}

/** Remove scaffolding created before the original asset was moved. */
function cleanupPreMoveQuarantine(quarantine: string): void {
  try {
    rmSync(quarantine, { recursive: true, force: true });
  } catch {}
}

/** str(Path(x)): lexical normalisation, no trailing slash. */
function pyPath(path: string): string {
  const out = normalize(path);
  return out.length > 1 && out.endsWith("/") ? out.slice(0, -1) : out;
}

/** Path.resolve() (non-strict). */
function resolved(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function exists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

const suffix = (): string => randomBytes(4).toString("hex");

/** strftime("%Y%m%d-%H%M%S") in UTC. */
function stampUtc(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

export interface IsolationPlanInit {
  plan_id: string;
  isolation_id: string;
  asset_id: string;
  original_path: string;
  real_path: string;
  expected_hash: string | null;
  agents: string[];
  aliases: string[];
  reason: string;
  operator: string;
  created_at: string;
  quarantine_root: string;
  status?: string;
  notes?: string[];
}

export class IsolationPlan {
  plan_id: string;
  isolation_id: string;
  asset_id: string;
  original_path: string;
  real_path: string;
  expected_hash: string | null;
  agents: string[];
  aliases: string[];
  reason: string;
  operator: string;
  created_at: string;
  quarantine_root: string;
  status: string;
  notes: string[];

  constructor(init: IsolationPlanInit) {
    this.plan_id = init.plan_id;
    this.isolation_id = init.isolation_id;
    this.asset_id = init.asset_id;
    this.original_path = init.original_path;
    this.real_path = init.real_path;
    this.expected_hash = init.expected_hash;
    this.agents = init.agents;
    this.aliases = init.aliases;
    this.reason = init.reason;
    this.operator = init.operator;
    this.created_at = init.created_at;
    this.quarantine_root = init.quarantine_root;
    this.status = init.status ?? "PLANNED";
    this.notes = init.notes ?? [];
  }

  toDict(): Row {
    return {
      schema_version: 1,
      plan_id: this.plan_id,
      isolation_id: this.isolation_id,
      asset_id: this.asset_id,
      original_path: this.original_path,
      real_path: this.real_path,
      expected_hash: this.expected_hash,
      agents: this.agents,
      aliases: this.aliases,
      reason: this.reason,
      operator: this.operator,
      created_at: this.created_at,
      quarantine_root: this.quarantine_root,
      status: this.status,
      notes: this.notes,
    };
  }

  /** Throws exactly where Python's from_dict raises (KeyError/TypeError/...). */
  static fromDict(data: unknown): IsolationPlan {
    if (data === null || typeof data !== "object" || Array.isArray(data)) {
      throw new TypeError("plan is not an object");
    }
    const d = data as Row;
    const need = (key: string): string => {
      if (!Object.hasOwn(d, key)) throw new Error(`KeyError: ${key}`);
      return pyStr(d[key]);
    };
    const opt = (key: string, fallback: string): string =>
      pyStr(Object.hasOwn(d, key) ? d[key] : fallback);
    const list = (key: string): string[] => {
      const value = d[key];
      if (!value) return [];
      if (typeof value === "string") return [...value];
      if (Array.isArray(value)) return [...value];
      if (typeof value === "object") return Object.keys(value);
      throw new TypeError("not iterable");
    };
    return new IsolationPlan({
      plan_id: need("plan_id"),
      isolation_id: need("isolation_id"),
      asset_id: need("asset_id"),
      original_path: need("original_path"),
      real_path: need("real_path"),
      expected_hash: d.expected_hash === undefined ? null : d.expected_hash,
      agents: list("agents"),
      aliases: list("aliases"),
      reason: opt("reason", ""),
      operator: opt("operator", ""),
      created_at: opt("created_at", ""),
      quarantine_root: opt("quarantine_root", ""),
      status: opt("status", "PLANNED"),
      notes: list("notes"),
    });
  }
}

function inside(path: string, roots: string[]): boolean {
  for (const root of roots) {
    // `relative()` is separator- and drive-aware; a POSIX-only prefix check
    // never matched `C:\root\asset` against a `C:\root/` prefix.
    if (!escapesRoot(relative(pyPath(root), pyPath(path)))) return true;
  }
  return false;
}

function loadAsset(db: Database, assetId: string): Row {
  const row = db.get("SELECT * FROM skill_assets WHERE asset_id = ?", [assetId]);
  if (row === undefined) {
    throw new IsolationError(`asset ${assetId} is not recorded; run a scan first`);
  }
  const aliases = pySorted(
    new Set(
      db
        .all("SELECT alias_path FROM skill_sources WHERE asset_id = ?", [assetId])
        .map((item) => item.alias_path as string),
    ),
  );
  const distinctReals = new Set<string>();
  for (const alias of aliases) {
    try {
      distinctReals.add(realpathSync(alias));
    } catch {}
  }
  if (distinctReals.size > 1) {
    throw new IsolationError(
      "this asset has multiple independent copies; isolate one explicit path " +
        "after reviewing each copy",
    );
  }
  const agents = db
    .all("SELECT DISTINCT agent FROM skill_sources WHERE asset_id = ?", [assetId])
    .map((item) => item.agent as string);
  return {
    asset_id: row.asset_id,
    canonical_path: row.canonical_path,
    content_hash: row.content_hash,
    aliases,
    agents: pySorted(agents),
  };
}

export interface CreatePlanOptions {
  asset_id: string;
  reason: string;
  operator: string;
  roots: string[];
  quarantine_root?: string;
  plans_dir?: string;
}

export function createPlan(db: Database | null, options: CreatePlanOptions): IsolationPlan {
  if (db === null) throw new IsolationError("database is required to create an isolation plan");
  const { asset_id: assetId, reason, operator, roots } = options;
  const plansDir = options.plans_dir ?? defaultPlansDir();
  const asset = loadAsset(db, assetId);
  const real = pyPath(asset.canonical_path);
  if (!exists(real) || !isDir(real)) {
    throw new IsolationError(`canonical path is missing or not a directory: ${real}`);
  }
  if (!inside(resolved(real), roots)) {
    throw new IsolationError("canonical path is outside configured skill roots");
  }
  if (!reason.trim()) throw new IsolationError("an isolation reason is required");
  const current = currentHash(real);
  const expected = asset.content_hash || current;
  if (!current || !expected) {
    throw new IsolationError("cannot establish a stable content hash; refusing to isolate");
  }
  if (current !== expected) {
    throw new IsolationError("content changed since the scan; re-scan and review before isolating");
  }
  const quarantineRoot = resolved(options.quarantine_root ?? defaultQuarantineDir());
  if (quarantineRoot === real || quarantineRoot.startsWith(`${real}/`)) {
    throw new IsolationError("quarantine must be outside the target");
  }
  // Same write fence as every other mutating command: never plan into credentials/system roots.
  assertSafeWritePath(real);
  assertSafeWritePath(quarantineRoot);
  const now = new Date();
  const isolationId = `iso-${stampUtc(now)}-${suffix()}`;
  const plan = new IsolationPlan({
    plan_id: `plan-${suffix()}`,
    isolation_id: isolationId,
    asset_id: assetId,
    original_path: asset.aliases.length ? asset.aliases[0] : real,
    real_path: real,
    expected_hash: expected,
    agents: asset.agents,
    aliases: asset.aliases,
    reason: reason.split(/\s+/u).filter(Boolean).join(" "),
    operator,
    created_at: isoUtc(now),
    quarantine_root: quarantineRoot,
    notes: [
      "plan only; nothing has been moved",
      "shared aliases will become unresolved after the real directory moves",
    ],
  });
  const plansCreated = !exists(plansDir);
  mkdirSync(plansDir, { recursive: true });
  if (plansCreated) {
    try {
      chmodSync(plansDir, 0o700);
    } catch {}
  }
  const planPath = join(plansDir, `${plan.plan_id}.json`);
  writeFileSync(planPath, pyDumps(plan.toDict(), { indent: 2 }), "utf8");
  try {
    chmodSync(planPath, 0o600);
  } catch {}
  db.transaction(() => {
    db.run(
      "INSERT INTO isolation_records(" +
        "isolation_id, plan_id, asset_id, original_path, real_path, quarantine_path," +
        "content_hash, status, reason, operator, manifest_path, created_at, updated_at)" +
        " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [
        isolationId,
        plan.plan_id,
        assetId,
        plan.original_path,
        plan.real_path,
        join(quarantineRoot, isolationId),
        expected,
        "PLANNED",
        plan.reason,
        operator,
        planPath,
        plan.created_at,
        plan.created_at,
      ],
    );
  });
  return plan;
}

function readPlan(planPath: string): IsolationPlan {
  let data: unknown;
  try {
    data = pyJsonLoads(readFileSync(planPath, "utf8"));
  } catch (error) {
    throw new IsolationError(`cannot read plan: ${(error as Error).message}`);
  }
  try {
    return IsolationPlan.fromDict(data);
  } catch {
    throw new IsolationError("malformed isolation plan");
  }
}

export function applyPlan(
  db: Database | null,
  planPath: string,
  options: { signal?: AbortSignal } = {},
): Row {
  if (db === null) throw new IsolationError("database is required to apply an isolation plan");
  // Refuse before any filesystem change when the caller already asked to stop.
  throwIfAborted(options.signal);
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
  const real = pyPath(plan.real_path);
  if (resolved(real) !== real || !exists(real)) throw new IsolationError("target no longer exists");
  assertSafeWritePath(real);
  if (currentHash(real) !== plan.expected_hash) {
    throw new IsolationError("target content changed after planning; refusing to move");
  }
  const root = pyPath(plan.quarantine_root);
  if (resolved(root) !== root) throw new IsolationError("quarantine path changed after planning");
  assertSafeWritePath(root);
  assertSafeWritePath(join(root, plan.isolation_id));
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
  const quarantine = join(root, plan.isolation_id);
  if (exists(quarantine) || isSymlink(quarantine)) {
    throw new IsolationError("quarantine destination already exists");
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
    cleanupPreMoveQuarantine(quarantine);
    throw new IsolationError("backup failed; no move attempted");
  }
  if (currentHash(backup) !== plan.expected_hash || currentHash(real) !== plan.expected_hash) {
    cleanupPreMoveQuarantine(quarantine);
    throw new IsolationError("backup verification failed; no move attempted");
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
    cleanupPreMoveQuarantine(quarantine);
    throw new IsolationError(`move failed: ${(error as Error).message}`);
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
      cleanupPreMoveQuarantine(quarantine);
      throw new IsolationError(`apply failed; rolled back cleanly: ${(error as Error).message}`);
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

export function restore(
  db: Database | null,
  isolationId: string,
  options: { operator: string; signal?: AbortSignal },
): Row {
  if (db === null) throw new IsolationError("database is required to restore an isolation record");
  throwIfAborted(options.signal);
  const row = db.get("SELECT * FROM isolation_records WHERE isolation_id = ?", [isolationId]);
  if (row === undefined) throw new IsolationError(`isolation record ${isolationId} not found`);
  if (row.status !== "APPLIED") {
    throw new IsolationError(`status is ${row.status}, expected APPLIED`);
  }
  const quarantine = pyPath(row.quarantine_path);
  const payload = join(quarantine, "payload");
  const manifestPath = join(quarantine, "manifest.json");
  let manifest: any;
  try {
    manifest = pyJsonLoads(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    throw new IsolationError(`cannot read manifest: ${(error as Error).message}`);
  }
  if (
    manifest === null ||
    typeof manifest !== "object" ||
    Array.isArray(manifest) ||
    String(manifest.isolation_id || "") !== isolationId
  ) {
    throw new IsolationError("manifest does not belong to this isolation record");
  }
  if (typeof manifest.original_path !== "string") throw new IsolationError("invalid original path");
  const original = pyPath(manifest.original_path);
  if (original !== row.real_path || resolved(original) !== original) {
    throw new IsolationError("manifest original path does not match the recorded path");
  }
  assertSafeWritePath(original);
  assertSafeWritePath(payload);
  if (exists(original) || isSymlink(original)) {
    throw new IsolationError(
      "original path already exists; refusing to overwrite. Resolve manually.",
    );
  }
  if (resolved(payload) !== payload || !exists(payload)) {
    throw new IsolationError("quarantined payload is missing");
  }
  if (
    row.content_hash !== (manifest.content_hash ?? null) ||
    currentHash(payload) !== row.content_hash
  ) {
    throw new IsolationError("quarantined payload hash does not match manifest");
  }
  if (!exists(resolve(original, ".."))) {
    throw new IsolationError("original parent directory is missing");
  }
  throwIfAborted(options.signal);
  try {
    renameSync(payload, original);
  } catch (error) {
    throw new IsolationError(`restore move failed: ${(error as Error).message}`);
  }
  let restoredHash: string | null = null;
  try {
    restoredHash = currentHash(original);
    if (restoredHash !== (manifest.content_hash ?? null)) {
      throw new IsolationError("restored content hash mismatch");
    }
    db.transaction(() => {
      db.run("UPDATE isolation_records SET status=?, updated_at=? WHERE isolation_id=?", [
        "RESTORED",
        isoUtc(),
        isolationId,
      ]);
      db.run(
        "INSERT INTO review_events(review_id, action, payload_json, created_at) VALUES(?,?,?,?)",
        [isolationId, "restore", pyDumps({ operator: options.operator, path: original }), isoUtc()],
      );
    });
  } catch {
    if (exists(payload) || isSymlink(payload)) {
      throw new IsolationError("restore failed; manual reconciliation required");
    }
    renameSync(original, payload);
    throw new IsolationError("restore failed; moved back to quarantine");
  }
  return {
    isolation_id: isolationId,
    restored_path: original,
    content_hash: restoredHash,
    status: "RESTORED",
    manifest_path: manifestPath,
  };
}

export function listRecords(db: Database | null): Row[] {
  if (db === null) return [];
  return db.all("SELECT * FROM isolation_records ORDER BY created_at DESC");
}

/**
 * Isolation plan model, filesystem helpers, test hooks, plan creation, and DB listing.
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

export type Row = Record<string, any>;

/** Seams that Python's tests monkeypatch (module attributes / shutil.copytree). */
export const hooks = {
  currentHash(path: string): string | null {
    return fingerprintTree(path)[0];
  },
  copyTree(source: string, target: string): void {
    cpSync(source, target, { recursive: true, verbatimSymlinks: true, errorOnExist: true });
  },
};

export const currentHash = (path: string): string | null => hooks.currentHash(path);

/** Atomically write UTF-8 text to `targetPath` via a sibling temporary file + rename. */
export function writeFileAtomic(targetPath: string, content: string, mode = 0o600): void {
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

/**
 * Remove scaffolding created before the original asset was moved.
 * Returns true ONLY when `lstatSync` explicitly confirms `ENOENT`; permission
 * (`EACCES`/`EPERM`) or I/O errors return false so residual directories are
 * never misreported as cleanly removed.
 */
export function cleanupPreMoveQuarantine(quarantine: string): boolean {
  try {
    rmSync(quarantine, { recursive: true, force: true });
  } catch {}
  try {
    lstatSync(quarantine);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "ENOENT";
  }
}

/** str(Path(x)): lexical normalisation, no trailing slash. */
export function pyPath(path: string): string {
  const out = normalize(path);
  return out.length > 1 && out.endsWith("/") ? out.slice(0, -1) : out;
}

/** Path.resolve() (non-strict). */
export function resolved(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

export function exists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

export function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

export function isDir(path: string): boolean {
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

export function readPlan(planPath: string): IsolationPlan {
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

function inside(path: string, roots: string[]): boolean {
  for (const root of roots) {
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
  writeFileAtomic(planPath, pyDumps(plan.toDict(), { indent: 2 }), 0o600);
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

export function listRecords(db: Database | null): Row[] {
  if (db === null) return [];
  return db.all("SELECT * FROM isolation_records ORDER BY created_at DESC");
}

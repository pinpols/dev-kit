/**
 * Unified, read-only, fail-closed purge safety inspector for DevKit data dirs.
 *
 * Single source of truth shared by `devctl storage purge-check`, `scripts/uninstall.sh`,
 * and `scripts/uninstall.ps1` so Shell/PowerShell never duplicate SQLite or isolation
 * business logic.
 *
 * Invariants:
 *   - Checks default `devkit.db`, `isolation-plans/*.json`, default `quarantine/`,
 *     AND recursively scans `dataDir` for any custom quarantine directory containing
 *     both `manifest.json` and `payload` (catches `--db-path` + `--quarantine-dir`).
 *   - Any unreadable directory, unreadable/corrupt DB, unreadable/invalid plan, or
 *     active `APPLIED` isolation fails closed (`safe: false`).
 */
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openRawReadonly } from "../../core/db.ts";

export interface ActiveIsolationFinding {
  source: "db" | "plan" | "quarantine" | "custom-quarantine" | "unreadable";
  path: string;
  detail: string;
}

export interface PurgeSafetyReport {
  safe: boolean;
  data_dir: string;
  reasons: string[];
  findings: ActiveIsolationFinding[];
}

const MAX_SCAN_DEPTH = 5;

function probeStat(path: string): {
  state: "present" | "missing" | "unreadable";
  stat?: ReturnType<typeof lstatSync>;
  code?: string;
} {
  try {
    return { state: "present", stat: lstatSync(path) };
  } catch (exc) {
    const code = (exc as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return { state: "missing", code };
    return { state: "unreadable", code: code ?? "STAT_ERROR" };
  }
}

function checkDefaultDb(dbPath: string, findings: ActiveIsolationFinding[]): Set<string> | null {
  const probed = probeStat(dbPath);
  if (probed.state === "missing") return new Set();
  if (probed.state === "unreadable") {
    findings.push({
      source: "unreadable",
      path: dbPath,
      detail: `无法访问隔离数据库（${probed.code}）`,
    });
    return null;
  }
  if (probed.stat?.isSymbolicLink()) {
    findings.push({
      source: "unreadable",
      path: dbPath,
      detail: "隔离数据库为符号链接，无法确认隔离状态",
    });
    return null;
  }

  let db: ReturnType<typeof openRawReadonly> | null = null;
  try {
    db = openRawReadonly(dbPath);
    const hasTable = Boolean(
      db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='isolation_records'").get(),
    );
    if (!hasTable) return new Set();
    const applied = db
      .query("SELECT isolation_id, quarantine_path FROM isolation_records WHERE status = 'APPLIED'")
      .all() as Array<{ isolation_id: string; quarantine_path: string }>;
    for (const row of applied) {
      findings.push({
        source: "db",
        path: row.quarantine_path || dbPath,
        detail: `数据库存在 APPLIED 隔离记录 ${row.isolation_id}`,
      });
    }
    const restored = db
      .query("SELECT isolation_id FROM isolation_records WHERE status = 'RESTORED'")
      .all() as Array<{ isolation_id: string }>;
    return new Set(restored.map((r) => r.isolation_id));
  } catch (exc) {
    const code = (exc as NodeJS.ErrnoException)?.code ?? "SQLITE_ERROR";
    findings.push({
      source: "unreadable",
      path: dbPath,
      detail: `无法只读校验隔离数据库（${code}）`,
    });
    return null;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

function checkIsolationPlans(
  plansDir: string,
  restoredIds: Set<string> | null,
  findings: ActiveIsolationFinding[],
): void {
  const probed = probeStat(plansDir);
  if (probed.state === "missing") return;
  if (probed.state === "unreadable" || !probed.stat?.isDirectory()) {
    findings.push({
      source: "unreadable",
      path: plansDir,
      detail: `无法读取隔离计划目录（${probed.code ?? "NOT_DIR"}）`,
    });
    return;
  }
  let entries: string[];
  try {
    entries = readdirSync(plansDir).sort();
  } catch (exc) {
    findings.push({
      source: "unreadable",
      path: plansDir,
      detail: `无法列举隔离计划目录（${(exc as NodeJS.ErrnoException)?.code ?? "READ_ERROR"}）`,
    });
    return;
  }
  for (const name of entries) {
    if (!name.endsWith(".json")) continue;
    const planPath = join(plansDir, name);
    let raw: string;
    try {
      raw = readFileSync(planPath, "utf8");
    } catch (exc) {
      findings.push({
        source: "unreadable",
        path: planPath,
        detail: `无法读取隔离计划（${(exc as NodeJS.ErrnoException)?.code ?? "READ_ERROR"}）`,
      });
      continue;
    }
    let parsed: Record<string, unknown>;
    try {
      const val = JSON.parse(raw);
      if (!val || typeof val !== "object" || Array.isArray(val)) throw new Error("not object");
      parsed = val as Record<string, unknown>;
    } catch {
      findings.push({
        source: "unreadable",
        path: planPath,
        detail: "隔离计划 JSON 损坏，无法确认隔离状态",
      });
      continue;
    }
    if (parsed.status !== "APPLIED") continue;
    const isolationId = typeof parsed.isolation_id === "string" ? parsed.isolation_id : "";
    const qPath =
      typeof parsed.quarantine_path === "string"
        ? parsed.quarantine_path
        : typeof parsed.quarantine_root === "string" && isolationId
          ? join(parsed.quarantine_root, isolationId)
          : "";
    const payloadProbe = qPath ? probeStat(join(qPath, "payload")) : { state: "missing" as const };
    const manifestPath = qPath ? join(qPath, "manifest.json") : "";
    const manifestProbe = manifestPath ? probeStat(manifestPath) : { state: "missing" as const };

    // Confirm restored either via default DB RESTORED record OR via manifest.json status === "RESTORED",
    // AND always require payload to be confirmed absent.
    let manifestRestored = false;
    if (manifestProbe.state === "present") {
      try {
        const m = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
        if (m?.status === "RESTORED" && (!isolationId || m.isolation_id === isolationId)) {
          manifestRestored = true;
        }
      } catch {
        manifestRestored = false;
      }
    }
    const confirmedRestored =
      payloadProbe.state === "missing" &&
      (manifestRestored || (Boolean(isolationId) && Boolean(restoredIds?.has(isolationId))));
    if (confirmedRestored) continue;

    findings.push({
      source: "plan",
      path: qPath || planPath,
      detail: `隔离计划 ${name} 处于 APPLIED 状态（可能位于自定义隔离目录或自定义数据库）`,
    });
  }
}

function scanCustomQuarantines(
  dir: string,
  depth: number,
  findings: ActiveIsolationFinding[],
): void {
  if (depth > MAX_SCAN_DEPTH) return;
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch (exc) {
    findings.push({
      source: "unreadable",
      path: dir,
      detail: `无法读取数据子目录（${(exc as NodeJS.ErrnoException)?.code ?? "READ_ERROR"}）`,
    });
    return;
  }
  const nameSet = new Set(names);
  if (nameSet.has("manifest.json") && nameSet.has("payload")) {
    findings.push({
      source: "custom-quarantine",
      path: dir,
      detail: "检测到未恢复的隔离资产目录（含 manifest.json 与 payload）",
    });
    return;
  }
  for (const name of names) {
    const child = join(dir, name);
    const probed = probeStat(child);
    if (probed.state === "missing") continue;
    if (probed.state === "unreadable") {
      findings.push({
        source: "unreadable",
        path: child,
        detail: `无法访问数据子路径（${probed.code}）`,
      });
      continue;
    }
    if (probed.stat?.isSymbolicLink() || !probed.stat?.isDirectory()) continue;
    scanCustomQuarantines(child, depth + 1, findings);
  }
}

export function inspectPurgeSafety(dataDirInput: string): PurgeSafetyReport {
  const dataDir = resolve(dataDirInput);
  const findings: ActiveIsolationFinding[] = [];
  const rootProbe = probeStat(dataDir);

  if (rootProbe.state === "missing") {
    return { safe: true, data_dir: dataDir, reasons: [], findings: [] };
  }
  if (rootProbe.state === "unreadable") {
    const detail = `无法读取数据目录（${rootProbe.code}）`;
    return {
      safe: false,
      data_dir: dataDir,
      reasons: [detail],
      findings: [{ source: "unreadable", path: dataDir, detail }],
    };
  }
  if (rootProbe.stat?.isSymbolicLink()) {
    // Symlink dataDir is skipped by uninstall scripts and never deleted.
    return { safe: true, data_dir: dataDir, reasons: [], findings: [] };
  }
  if (!rootProbe.stat?.isDirectory()) {
    const detail = "数据目录路径不是有效目录，拒绝自动清理";
    return {
      safe: false,
      data_dir: dataDir,
      reasons: [detail],
      findings: [{ source: "unreadable", path: dataDir, detail }],
    };
  }

  // 1. Default quarantine/ directory (must be empty or absent).
  const defaultQuarantine = join(dataDir, "quarantine");
  const qProbe = probeStat(defaultQuarantine);
  if (qProbe.state === "unreadable") {
    findings.push({
      source: "unreadable",
      path: defaultQuarantine,
      detail: `无法读取默认隔离目录（${qProbe.code}）`,
    });
  } else if (qProbe.state === "present" && qProbe.stat?.isDirectory()) {
    try {
      const qEntries = readdirSync(defaultQuarantine);
      if (qEntries.length > 0) {
        findings.push({
          source: "quarantine",
          path: defaultQuarantine,
          detail: `默认隔离区非空（${qEntries.length} 项）`,
        });
      }
    } catch (exc) {
      findings.push({
        source: "unreadable",
        path: defaultQuarantine,
        detail: `无法列举默认隔离目录（${(exc as NodeJS.ErrnoException)?.code ?? "READ_ERROR"}）`,
      });
    }
  }

  // 2. Default devkit.db (read-only query; never short-circuits plans/dir scan!).
  const restoredIds = checkDefaultDb(join(dataDir, "devkit.db"), findings);

  // 3. Isolation plans (catches multi-DB `--db-path` + custom `--quarantine-dir`!).
  checkIsolationPlans(join(dataDir, "isolation-plans"), restoredIds, findings);

  // 4. Recursive scan of dataDir for any custom quarantine payload+manifest pair.
  scanCustomQuarantines(dataDir, 0, findings);

  const reasons = [...new Set(findings.map((f) => `${f.detail}: ${f.path}`))];
  return {
    safe: findings.length === 0,
    data_dir: dataDir,
    reasons,
    findings,
  };
}

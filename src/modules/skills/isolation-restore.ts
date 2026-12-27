/** Recoverable isolation restore workflow with manifest & SHA-256 verification. */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Database } from "../../core/db.ts";
import { throwIfAborted } from "../../core/interrupt.ts";
import { assertSafeWritePath } from "../../core/policy.ts";
import { isoUtc } from "../../core/time.ts";
import { pyDumps } from "./cache.ts";
import {
  currentHash,
  exists,
  IsolationError,
  isSymlink,
  pyPath,
  type Row,
  resolved,
} from "./isolation-plan.ts";
import { pyJsonLoads } from "./pyjson.ts";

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
  // Best-effort sync of manifest.json in quarantine so purge-check can verify RESTORED even across custom --db-path.
  try {
    manifest.status = "RESTORED";
    manifest.restored_at = isoUtc();
    const tmpManifest = `${manifestPath}.tmp.${process.pid}`;
    writeFileSync(tmpManifest, `${pyDumps(manifest)}\n`, "utf8");
    renameSync(tmpManifest, manifestPath);
  } catch {
    // Non-fatal: DB is already RESTORED and payload has been moved back.
  }
  return {
    isolation_id: isolationId,
    restored_path: original,
    content_hash: restoredHash,
    status: "RESTORED",
    manifest_path: manifestPath,
  };
}

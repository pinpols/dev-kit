import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "../src/core/db.ts";
import { fingerprintTree } from "../src/modules/skills/inventory.ts";
import {
  applyPlan,
  createPlan,
  hooks,
  IsolationError,
  listRecords,
  restore,
} from "../src/modules/skills/isolation.ts";
import { posixModes } from "./helpers/platform.ts";
import { makeSkillTree } from "./skills-helpers.ts";

let tmp: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "iso-")));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const hashOf = (path: string) => fingerprintTree(path)[0];

function seedAsset(db: Database, skill: string): string {
  const [digest, status] = fingerprintTree(skill);
  const assetId = "asset-1";
  db.run(
    "INSERT INTO skill_assets(asset_id, canonical_path, display_name, content_hash," +
      " fingerprint_status, source_status, last_seen_at) VALUES(?,?,?,?,?,?,?)",
    [assetId, skill, skill.split("/").pop(), digest, status, "VERIFIED_LOCAL", "now"],
  );
  for (const agent of ["A", "B"]) {
    db.run(
      "INSERT INTO skill_sources(asset_id, agent, alias_path, category, last_seen_at) VALUES(?,?,?,?,?)",
      [assetId, agent, skill, "用户目录候选", "now"],
    );
  }
  return assetId;
}

function setup(body?: string) {
  const root = join(tmp, "root");
  const skill = makeSkillTree(root, "demo", body);
  const db = new Database(join(tmp, "db.sqlite")).open();
  const assetId = seedAsset(db, skill);
  const plan = () =>
    createPlan(db, {
      asset_id: assetId,
      reason: "review",
      operator: "tester",
      roots: [root],
      quarantine_root: join(tmp, "q"),
      plans_dir: join(tmp, "plans"),
    });
  return { root, skill, db, assetId, plan };
}

const planFile = (id: string) => join(tmp, "plans", `${id}.json`);
const exists = (p: string) => existsSync(p);

test("plan does not move; apply/restore roundtrip", () => {
  const { skill, db, plan: make } = setup("payload\n");
  const plan = make();
  expect(existsSync(skill)).toBe(true);
  expect(plan.status).toBe("PLANNED");
  expect(existsSync(planFile(plan.plan_id))).toBe(true);
  const original = hashOf(skill);

  const applied = applyPlan(db, planFile(plan.plan_id));
  expect(existsSync(skill)).toBe(false);
  expect(applied.status).toBe("APPLIED");
  expect(statSync(join(applied.quarantine_path, "payload")).isDirectory()).toBe(true);
  const manifest = JSON.parse(readFileSync(applied.manifest_path, "utf8"));
  expect(hashOf(manifest.backup_path)).toBe(original);
  expect(manifest.content_hash).toBe(original);
  expect(manifest.original_path).toBe(skill);
  expect(manifest.aliases).toEqual([skill]);
  // Windows reports libuv's synthetic 0o666 for every directory.
  if (posixModes) expect(manifest.mode).toMatch(/^0o7[0-7]{2}$/);
  expect(listRecords(db)[0]?.status).toBe("APPLIED");

  const restored = restore(db, plan.isolation_id, { operator: "tester" });
  expect(statSync(skill).isDirectory()).toBe(true);
  expect(hashOf(skill)).toBe(original);
  expect(restored.status).toBe("RESTORED");
  expect(listRecords(db)[0]?.status).toBe("RESTORED");
  const events = db.all("SELECT * FROM review_events WHERE action='restore'");
  expect(events.length).toBe(1);
  expect(JSON.parse(events[0]?.payload_json)).toEqual({ operator: "tester", path: skill });
  db.close();
});

test("plan file is private JSON with Python-style layout", () => {
  const { db, plan: make } = setup();
  const plan = make();
  const text = readFileSync(planFile(plan.plan_id), "utf8");
  expect(text.startsWith('{\n  "schema_version": 1,\n  "plan_id": ')).toBe(true);
  if (posixModes) expect(statSync(planFile(plan.plan_id)).mode & 0o777).toBe(0o600);
  expect(plan.isolation_id).toMatch(/^iso-\d{8}-\d{6}-[0-9a-f]{8}$/);
  expect(plan.plan_id).toMatch(/^plan-[0-9a-f]{8}$/);
  expect(plan.created_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?\+00:00$/);
  db.close();
});

test("apply refuses when content changed after plan", () => {
  const { skill, db, plan: make } = setup();
  const plan = make();
  writeFileSync(join(skill, "notes.txt"), "changed");
  expect(() => applyPlan(db, planFile(plan.plan_id))).toThrow(/changed/);
  expect(existsSync(skill)).toBe(true);
  db.close();
});

test("restore refuses to overwrite an existing path", () => {
  const { skill, db, plan: make } = setup();
  const plan = make();
  applyPlan(db, planFile(plan.plan_id));
  mkdirSync(skill);
  writeFileSync(join(skill, "new.txt"), "new");
  expect(() => restore(db, plan.isolation_id, { operator: "tester" })).toThrow(/already exists/);
  expect(readFileSync(join(skill, "new.txt"), "utf8")).toBe("new");
  db.close();
});

test("multiple independent copies refuse isolation", () => {
  const root = join(tmp, "root");
  const first = makeSkillTree(join(root, "a"), "demo");
  const second = makeSkillTree(join(root, "b"), "demo");
  const db = new Database(join(tmp, "db.sqlite")).open();
  const assetId = seedAsset(db, first);
  db.run(
    "INSERT INTO skill_sources(asset_id, agent, alias_path, category, last_seen_at) VALUES(?,?,?,?,?)",
    [assetId, "C", second, "用户目录候选", "now"],
  );
  expect(() =>
    createPlan(db, {
      asset_id: assetId,
      reason: "review",
      operator: "tester",
      roots: [root],
      quarantine_root: join(tmp, "q"),
      plans_dir: join(tmp, "plans"),
    }),
  ).toThrow(/multiple independent copies/);
  expect(exists(first) && exists(second)).toBe(true);
  db.close();
});

test("unrecorded or tampered plan is refused", () => {
  const { skill, db, plan: make } = setup();
  const plan = make();
  const file = planFile(plan.plan_id);
  const payload = JSON.parse(readFileSync(file, "utf8"));
  payload.real_path = join(tmp, "somewhere-else");
  writeFileSync(file, JSON.stringify(payload));
  expect(() => applyPlan(db, file)).toThrow(/do not match/);
  expect(exists(skill)).toBe(true);

  const fake = join(tmp, "plans", "plan-fake.json");
  writeFileSync(fake, JSON.stringify({ ...payload, plan_id: "plan-fake" }));
  expect(() => applyPlan(db, fake)).toThrow(/not recorded/);
  expect(exists(skill)).toBe(true);
  db.close();
});

test("malformed plan files are reported", () => {
  const { db, plan: make } = setup();
  const plan = make();
  const file = planFile(plan.plan_id);
  writeFileSync(file, "not json");
  expect(() => applyPlan(db, file)).toThrow(/cannot read plan/);
  writeFileSync(file, "[1]");
  expect(() => applyPlan(db, file)).toThrow(/malformed isolation plan/);
  writeFileSync(file, '{"plan_id": "x"}');
  expect(() => applyPlan(db, file)).toThrow(/malformed isolation plan/);
  db.close();
});

test("restore rejects tampered manifest path", () => {
  const { db, plan: make } = setup();
  const plan = make();
  const applied = applyPlan(db, planFile(plan.plan_id));
  const manifest = JSON.parse(readFileSync(applied.manifest_path, "utf8"));
  manifest.original_path = join(tmp, "elsewhere");
  writeFileSync(applied.manifest_path, JSON.stringify(manifest));
  expect(() => restore(db, plan.isolation_id, { operator: "tester" })).toThrow(
    /does not match the recorded path/,
  );
  expect(exists(join(tmp, "elsewhere"))).toBe(false);
  db.close();
});

test("restore hash mismatch moves payload back", () => {
  const { skill, db, plan: make } = setup();
  const plan = make();
  const applied = applyPlan(db, planFile(plan.plan_id));
  const real = hooks.currentHash;
  let calls = 0;
  hooks.currentHash = () => {
    calls += 1;
    return calls === 1 ? plan.expected_hash : "mismatch";
  };
  try {
    expect(() => restore(db, plan.isolation_id, { operator: "tester" })).toThrow(/moved back/);
  } finally {
    hooks.currentHash = real;
  }
  expect(exists(skill)).toBe(false);
  expect(statSync(join(applied.quarantine_path, "payload")).isDirectory()).toBe(true);
  db.close();
});

test("isolation outside roots is refused", () => {
  const { skill, db, assetId } = setup();
  expect(() =>
    createPlan(db, {
      asset_id: assetId,
      reason: "review",
      operator: "tester",
      roots: [join(tmp, "elsewhere")],
      quarantine_root: join(tmp, "q"),
      plans_dir: join(tmp, "plans"),
    }),
  ).toThrow(IsolationError);
  expect(exists(skill)).toBe(true);
  db.close();
});

test("changed quarantine root and backup failure are refused", () => {
  const { skill, db, plan: make } = setup();
  const plan = make();
  const file = planFile(plan.plan_id);
  const doc = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...doc, quarantine_root: join(tmp, "changed") }));
  expect(() => applyPlan(db, file)).toThrow(/do not match/);
  writeFileSync(file, JSON.stringify(doc));

  const real = hooks.copyTree;
  hooks.copyTree = () => {
    throw new Error("disk full");
  };
  try {
    expect(() => applyPlan(db, file)).toThrow(/backup failed/);
  } finally {
    hooks.copyTree = real;
  }
  expect(statSync(skill).isDirectory()).toBe(true);
  db.close();
});

test("never deletes: apply keeps backup and payload", () => {
  const { db, plan: make } = setup();
  const plan = make();
  const applied = applyPlan(db, planFile(plan.plan_id));
  const entries = readdirSync(applied.quarantine_path).sort();
  expect(entries).toEqual(["backup", "manifest.json", "payload"]);
  expect(JSON.parse(readFileSync(planFile(plan.plan_id), "utf8")).status).toBe("APPLIED");
  db.close();
});

test("a second apply of the same plan is refused", () => {
  const { db, plan: make } = setup();
  const plan = make();
  applyPlan(db, planFile(plan.plan_id));
  expect(() => applyPlan(db, planFile(plan.plan_id))).toThrow(/expected PLANNED/);
  db.close();
});

test("backup failure cleans up quarantine scaffolding so the same plan can be retried", () => {
  const { skill, db, plan: make } = setup();
  const plan = make();
  const file = planFile(plan.plan_id);
  const quarantine = join(tmp, "q", plan.isolation_id);

  const realCopy = hooks.copyTree;
  hooks.copyTree = () => {
    throw new Error("ENOSPC: disk full");
  };
  try {
    expect(() => applyPlan(db, file)).toThrow(/backup failed/);
  } finally {
    hooks.copyTree = realCopy;
  }
  expect(existsSync(skill)).toBe(true);
  expect(existsSync(quarantine)).toBe(false);
  expect(JSON.parse(readFileSync(file, "utf8")).status).toBe("PLANNED");

  // Retry succeeds cleanly once disk space recovers.
  const applied = applyPlan(db, file);
  expect(applied.status).toBe("APPLIED");
  expect(existsSync(skill)).toBe(false);
  expect(statSync(join(applied.quarantine_path, "payload")).isDirectory()).toBe(true);
  db.close();
});

test("backup hash verification failure cleans up quarantine dir and allows retry", () => {
  const { skill, db, plan: make } = setup();
  const plan = make();
  const file = planFile(plan.plan_id);
  const quarantine = join(tmp, "q", plan.isolation_id);

  const realHash = hooks.currentHash;
  let calls = 0;
  hooks.currentHash = (p: string) => {
    calls++;
    // First call validates `real` before backup; second validates `backup`.
    return calls === 2 ? "0".repeat(64) : realHash(p);
  };
  try {
    expect(() => applyPlan(db, file)).toThrow(/backup verification failed/);
  } finally {
    hooks.currentHash = realHash;
  }
  expect(existsSync(skill)).toBe(true);
  expect(existsSync(quarantine)).toBe(false);

  const applied = applyPlan(db, file);
  expect(applied.status).toBe("APPLIED");
  db.close();
});

test("SQLite failure during apply rolls back asset, plan file and quarantine so retry succeeds", () => {
  const { skill, db, plan: make } = setup();
  const plan = make();
  const file = planFile(plan.plan_id);
  const quarantine = join(tmp, "q", plan.isolation_id);

  // Inject a SQLite write failure on UPDATE isolation_records.
  db.exec(
    "CREATE TRIGGER fail_iso_update BEFORE UPDATE ON isolation_records BEGIN SELECT RAISE(ABORT, 'injected sqlite failure'); END;",
  );
  try {
    expect(() => applyPlan(db, file)).toThrow(/rolled back cleanly.*injected sqlite failure/);
  } finally {
    db.exec("DROP TRIGGER IF EXISTS fail_iso_update;");
  }

  // Asset, plan file, DB row, and quarantine dir must all be consistent (PLANNED).
  expect(statSync(skill).isDirectory()).toBe(true);
  expect(existsSync(quarantine)).toBe(false);
  expect(JSON.parse(readFileSync(file, "utf8")).status).toBe("PLANNED");
  const row = db.get<{ status: string }>("SELECT status FROM isolation_records WHERE plan_id = ?", [
    plan.plan_id,
  ]);
  expect(row?.status).toBe("PLANNED");

  // Re-applying the same plan succeeds after the transient DB failure clears.
  const applied = applyPlan(db, file);
  expect(applied.status).toBe("APPLIED");
  expect(existsSync(skill)).toBe(false);
  db.close();
});

test("incomplete rollback reports manual recovery required and preserves quarantine manifest", () => {
  const { skill, db, plan: make } = setup();
  const plan = make();
  const file = planFile(plan.plan_id);
  const quarantine = join(tmp, "q", plan.isolation_id);

  // Simulate another process recreating `skill` after move, right before DB failure triggers rollback.
  const realTx = db.transaction.bind(db);
  db.transaction = ((_fn: () => unknown) => {
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "new.txt"), "occupied");
    throw new Error("db unavailable");
  }) as typeof db.transaction;
  try {
    expect(() => applyPlan(db, file)).toThrow(/rollback incomplete, manual recovery required/);
  } finally {
    db.transaction = realTx;
  }

  // Quarantine payload and manifest must be preserved for manual recovery.
  expect(existsSync(join(quarantine, "payload"))).toBe(true);
  expect(existsSync(join(quarantine, "manifest.json"))).toBe(true);
  // Plan file itself was compensated back to PLANNED.
  expect(JSON.parse(readFileSync(file, "utf8")).status).toBe("PLANNED");
  db.close();
});

test("quarantine cleanup failure after rollback does not claim rolled back cleanly", () => {
  if (process.platform === "win32" || process.getuid?.() === 0) return;
  const { skill, db, plan: make } = setup();
  const plan = make();
  const file = planFile(plan.plan_id);
  const qRoot = join(tmp, "q");
  const quarantine = join(qRoot, plan.isolation_id);

  // Inject DB failure AND make quarantine root read-only right before rollback cleanup.
  const realTx = db.transaction.bind(db);
  db.transaction = ((_fn: () => unknown) => {
    chmodSync(qRoot, 0o500);
    throw new Error("simulated db failure");
  }) as typeof db.transaction;
  try {
    expect(() => applyPlan(db, file)).toThrow(/quarantine directory could not be cleaned/);
  } finally {
    chmodSync(qRoot, 0o700);
    db.transaction = realTx;
  }

  expect(statSync(skill).isDirectory()).toBe(true);
  expect(existsSync(quarantine)).toBe(true);
  expect(JSON.parse(readFileSync(file, "utf8")).status).toBe("PLANNED");
  db.close();
});

test("inaccessible quarantine parent (EACCES) during backup failure is not misreported as cleanly cleaned", () => {
  if (process.platform === "win32" || process.getuid?.() === 0) return;
  const { skill, db, plan: make } = setup();
  const plan = make();
  const file = planFile(plan.plan_id);
  const qRoot = join(tmp, "q");
  const quarantine = join(qRoot, plan.isolation_id);

  const realCopy = hooks.copyTree;
  hooks.copyTree = () => {
    // Strip all permissions on parent so both rmSync and lstatSync fail with EACCES.
    chmodSync(qRoot, 0o000);
    throw new Error("disk full");
  };
  try {
    expect(() => applyPlan(db, file)).toThrow(/quarantine directory could not be cleaned/);
  } finally {
    chmodSync(qRoot, 0o700);
    hooks.copyTree = realCopy;
  }

  expect(statSync(skill).isDirectory()).toBe(true);
  expect(existsSync(quarantine)).toBe(true);
  db.close();
});

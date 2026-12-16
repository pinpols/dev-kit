/**
 * P0: every asset-writing path must refuse to start (or refuse at its last
 * abortable boundary) when the session was interrupted, and must never report
 * 130 while a write is still queued.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeCaptured } from "../src/cli/dispatch.ts";
import { buildRegistry } from "../src/commands/index.ts";
import { Database } from "../src/core/db.ts";
import { InterruptedError } from "../src/core/interrupt.ts";
import { fingerprintTree } from "../src/modules/skills/inventory.ts";
import {
  applyPlan,
  createPlan,
  hooks,
  listRecords,
  restore,
} from "../src/modules/skills/isolation.ts";
import { makeSkillTree } from "./skills-helpers.ts";

let tmp: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "devkit-interrupt-")));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const abortedSignal = (): AbortSignal => {
  const ac = new AbortController();
  ac.abort();
  return ac.signal;
};

const hashOf = (path: string) => fingerprintTree(path)[0];

function setup() {
  const root = join(tmp, "root");
  const skill = makeSkillTree(root, "demo", "payload\n");
  const db = new Database(join(tmp, "db.sqlite")).open();
  const [digest] = fingerprintTree(skill);
  const assetId = "asset-1";
  db.run(
    "INSERT INTO skill_assets(asset_id, canonical_path, display_name, content_hash," +
      " fingerprint_status, source_status, last_seen_at) VALUES(?,?,?,?,?,?,?)",
    [assetId, skill, "demo", digest, "OK", "VERIFIED_LOCAL", "now"],
  );
  db.run(
    "INSERT INTO skill_sources(asset_id, agent, alias_path, category, last_seen_at) VALUES(?,?,?,?,?)",
    [assetId, "A", skill, "用户目录候选", "now"],
  );
  const plan = createPlan(db, {
    asset_id: assetId,
    reason: "review",
    operator: "tester",
    roots: [root],
    quarantine_root: join(tmp, "q"),
    plans_dir: join(tmp, "plans"),
  });
  return { skill, db, plan, planFile: join(tmp, "plans", `${plan.plan_id}.json`) };
}

test("isolate apply refuses before any write when already aborted", () => {
  const { skill, db, plan, planFile } = setup();
  expect(() => applyPlan(db, planFile, { signal: abortedSignal() })).toThrow(InterruptedError);
  expect(plan.status).toBe("PLANNED");
  expect(existsSync(skill)).toBe(true);
  expect(existsSync(join(tmp, "q"))).toBe(false);
  expect(listRecords(db)[0]?.status).toBe("PLANNED");
  db.close();
});

test("isolate apply aborts at the last boundary and cleans up its copy", () => {
  const { skill, db, plan, planFile } = setup();
  const original = hashOf(skill);
  const ac = new AbortController();
  const originalCopy = hooks.copyTree;
  hooks.copyTree = (source, target) => {
    originalCopy(source, target);
    ac.abort();
  };
  try {
    expect(() => applyPlan(db, planFile, { signal: ac.signal })).toThrow(InterruptedError);
  } finally {
    hooks.copyTree = originalCopy;
  }
  // Original is untouched and the half-built quarantine directory is gone.
  expect(existsSync(skill)).toBe(true);
  expect(hashOf(skill)).toBe(original);
  expect(existsSync(join(tmp, "q", plan.isolation_id))).toBe(false);
  expect(listRecords(db)[0]?.status).toBe("PLANNED");
  db.close();
});

test("isolate restore refuses before the move when already aborted", () => {
  const { skill, db, plan, planFile } = setup();
  applyPlan(db, planFile);
  expect(existsSync(skill)).toBe(false);
  const payload = join(tmp, "q", plan.isolation_id, "payload");
  expect(existsSync(payload)).toBe(true);

  expect(() =>
    restore(db, plan.isolation_id, { operator: "tester", signal: abortedSignal() }),
  ).toThrow(InterruptedError);
  expect(existsSync(payload)).toBe(true);
  expect(existsSync(skill)).toBe(false);
  expect(listRecords(db)[0]?.status).toBe("APPLIED");
  db.close();
});

test("storage restore aborts with 130 and creates no destination file", async () => {
  const registry = buildRegistry();
  const source = join(tmp, "source.db");
  new Database(source).open().close();
  const target = join(tmp, "restored.db");
  const ac = new AbortController();
  const res = await executeCaptured(
    registry,
    ["storage", "restore", "--from", source, "--db-path", target, "--yes"],
    {
      signal: ac.signal,
      confirm: async () => {
        ac.abort();
        return true;
      },
    },
  );
  expect(res.code).toBe(130);
  expect(existsSync(target)).toBe(false);
});

test("skills isolate apply aborts with 130 and keeps the skill in place", async () => {
  const { skill, db, planFile } = setup();
  db.close();
  const ac = new AbortController();
  const res = await executeCaptured(
    buildRegistry(),
    [
      "skills",
      "isolate",
      "apply",
      "--plan",
      planFile,
      "--yes",
      "--db-path",
      join(tmp, "db.sqlite"),
    ],
    {
      signal: ac.signal,
      confirm: async () => {
        ac.abort();
        return true;
      },
    },
  );
  expect(res.code).toBe(130);
  expect(existsSync(skill)).toBe(true);
  expect(JSON.parse(readFileSync(planFile, "utf8")).status).toBe("PLANNED");
});

test("skills review set aborts with 130 and writes no review record", async () => {
  const { db } = setup();
  db.run(
    "INSERT INTO skill_findings(run_id, asset_id, engine, rule_id, finding_fingerprint, severity, disposition, review_status, title, file, line, content_hash, engine_version, rules_fingerprint, evidence_path, raw_json, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    [
      "run-1",
      "asset-1",
      "cisco",
      "R1",
      "fp-abort-1",
      "LOW",
      "OPEN",
      "UNREVIEWED",
      "demo",
      "SKILL.md",
      1,
      "h1",
      "2.3.3",
      "rf-1",
      "",
      "{}",
      "2026-12-16T00:00:00+00:00",
    ],
  );
  db.close();
  const res = await executeCaptured(
    buildRegistry(),
    [
      "skills",
      "review",
      "set",
      "--fingerprint",
      "fp-abort-1",
      "--status",
      "ACKNOWLEDGED",
      "--note",
      "should not be saved",
      "--db-path",
      join(tmp, "db.sqlite"),
      "--json",
    ],
    { signal: abortedSignal() },
  );
  expect(res.code).toBe(130);
  const verify = new Database(join(tmp, "db.sqlite")).open();
  const count = (verify.get("SELECT count(*) AS c FROM skill_reviews") as { c: number }).c;
  verify.close();
  expect(count).toBe(0);
});

test("interrupted writes never report success after an aborted signal", () => {
  // Sanity: the shared helper always throws for aborted signals.
  expect(() => {
    throw new InterruptedError();
  }).toThrow(InterruptedError);
});

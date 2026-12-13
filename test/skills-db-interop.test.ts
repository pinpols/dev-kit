/**
 * Cross-implementation checks: a database written by the Python implementation
 * must be readable/operable by TS and vice versa (review, isolation, cache).
 * Skipped when `uv` / the Python environment is unavailable.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "../src/core/db.ts";
import { CacheKeyInputs, ScanCache } from "../src/modules/skills/cache.ts";
import { hashFiles } from "../src/modules/skills/engines.ts";
import { fingerprintTree } from "../src/modules/skills/inventory.ts";
import { applyPlan, createPlan, listRecords, restore } from "../src/modules/skills/isolation.ts";
import {
  Completeness,
  EngineResult,
  Finding,
  ReviewStatus,
  TaskStatus,
} from "../src/modules/skills/models.ts";
import { findFinding, latestReviews, ReviewStore } from "../src/modules/skills/review.ts";
import { makeSkillTree } from "./skills-helpers.ts";

const REPO = join(import.meta.dir, "..");

const probe = Bun.spawnSync(
  ["uv", "run", "--no-sync", "python", "-c", "import devkit.modules.skills.review"],
  { cwd: REPO, stdout: "ignore", stderr: "ignore" },
);
const pythonAvailable = probe.exitCode === 0;
const pyTest = pythonAvailable ? test : test.skip;

function py(code: string, args: unknown): any {
  const proc = Bun.spawnSync(
    ["uv", "run", "--no-sync", "python", "-c", code, JSON.stringify(args)],
    { cwd: REPO, stdout: "pipe", stderr: "pipe" },
  );
  if (proc.exitCode !== 0) {
    throw new Error(`python failed: ${proc.stderr.toString()}\n${proc.stdout.toString()}`);
  }
  const text = proc.stdout.toString().trim();
  return text ? JSON.parse(text.split("\n").pop() as string) : null;
}

const PRELUDE = `
import sys, json, hashlib
from pathlib import Path
from types import SimpleNamespace
sys.path.insert(0, "legacy-py/tests")
from devkit.core.db import Database
from devkit.modules.skills import cache as C, isolation as I, review as R
from devkit.modules.skills.audit import _record_findings
from devkit.modules.skills.inventory import fingerprint_tree
from devkit.modules.skills.models import *
A = json.loads(sys.argv[1])

def make_result(content_hash="content"):
    f = Finding(engine="cisco", rule_id="R1", category="cat", severity="HIGH",
        title="Suspicious thing", file="SKILL.md", line=7, snippet="match text",
        evidence_ref="raw.json")
    f.ensure_fingerprint(content_hash)
    return EngineResult(engine="cisco", display_name="Cisco", engine_version="2.3.3",
        rules_fingerprint="rules-1", status=TaskStatus.OK, exit_code=0,
        completeness=Completeness.COMPLETE, findings=[f],
        evidence_path="/tmp/raw.json", evidence_sha256="sha")

def key_inputs(canonical):
    return C.CacheKeyInputs(engine="cisco", engine_version="2.3.3", executable_sha256="exe",
        rules_fingerprint="rules-1", argv=["skill-scanner", "scan"],
        scan_depth={"behavioral": True, "name": "é"}, content_hash="content",
        canonical_path=canonical, source_context_hash="ctx", timeout_seconds=180)
`;

const PY_CREATE = `${PRELUDE}
root = Path(A["tmp"]) / "root"
skill = root / "demo"
db = Database(Path(A["tmp"]) / "db.sqlite").open()
digest, status, _ = fingerprint_tree(skill)
db.execute("INSERT INTO skill_assets(asset_id, canonical_path, display_name, content_hash, fingerprint_status, source_status, last_seen_at) VALUES(?,?,?,?,?,?,?)", ("asset", str(skill), "demo", digest, status, "VERIFIED_LOCAL", "now"))
for agent in ("A", "B"):
    db.execute("INSERT INTO skill_sources(asset_id, agent, alias_path, category, last_seen_at) VALUES(?,?,?,?,?)", ("asset", agent, str(skill), "cat", "now"))
db.commit()
result = make_result()
_record_findings(db, "run-1", SimpleNamespace(asset_id="asset"), result, "2026-01-01T00:00:00+00:00")
fp = result.findings[0].fingerprint
rec = R.ReviewStore(db).set_review(finding_fingerprint=fp, status=ReviewStatus.FALSE_POSITIVE,
    note="py note", reviewer="py", asset_id="asset", content_hash="content", engine="cisco",
    rule_id="R1", engine_version="2.3.3", rules_fingerprint="rules-1", expires_days=30)
plan = I.create_plan(db, asset_id="asset", reason="py reason", operator="py", roots=[root],
    quarantine_root=Path(A["tmp"]) / "q", plans_dir=Path(A["tmp"]) / "plans")
ev = Path(A["tmp"]) / "ev"; ev.mkdir()
evidence = ev / "e.json"; evidence.write_bytes(b'{"ok": 1}')
key = key_inputs(str(skill)).key()
cache = C.ScanCache(db, ttl_days=7, evidence_dir=ev)
assert cache.put(key, result, evidence_path=evidence, evidence_sha256=hashlib.sha256(evidence.read_bytes()).hexdigest(),
    engine_version="2.3.3", rules_fingerprint="rules-1", content_hash="content", context_hash="ctx")
db.close()
print(json.dumps({"fp": fp, "review_id": rec.review_id, "plan_id": plan.plan_id,
  "isolation_id": plan.isolation_id, "plan_path": str(Path(A["tmp"]) / "plans" / (plan.plan_id + ".json")),
  "skill": str(skill), "key": key, "ev": str(ev), "digest": digest}))
`;

const PY_RESTORE = `${PRELUDE}
db = Database(Path(A["tmp"]) / "db.sqlite").open()
out = I.restore(db, A["isolation_id"], operator="py")
db.close()
print(json.dumps(out))
`;

const PY_INSPECT = `${PRELUDE}
db = Database(Path(A["tmp"]) / "db.sqlite").open()
recs = R.ReviewStore(db).load()
result = make_result()
skill = SkillAudit(asset_id="asset", name="demo", path="/tmp/demo", content_hash="content",
    agents=["A"], aliases=["/tmp/demo"], categories=["c"],
    source=SourceAssessment(status=SourceStatus.VERIFIED_LOCAL), impact=ImpactAssessment(),
    engines={"cisco": result})
R.ReviewStore(db).apply(skill)
out = {
  "reviews": {k: [v.status.value, v.reviewer, v.note, v.expires_at is not None] for k, v in recs.items()},
  "applied": skill.findings[0].review_status.value,
  "isolation": [[r["isolation_id"], r["status"], r["plan_id"]] for r in I.list_records(db)],
  "latest": [r["status"] for r in R.latest_reviews(db)],
  "events": [[e["review_id"], e["action"], json.loads(e["payload_json"])] for e in db.execute("SELECT * FROM review_events ORDER BY event_id").fetchall()],
  "finding": R.find_finding(db, A.get("fp", ""))["rule_id"] if A.get("fp") else None,
  "fingerprint": result.findings[0].fingerprint,
}
if A.get("key"):
    ev = Path(A["ev"])
    hit = C.ScanCache(db, ttl_days=7, evidence_dir=ev).get(A["key"])
    out["cache_hit"] = None if hit is None else [hit.cache_hit, hit.findings[0].rule_id, hit.evidence_path]
    out["py_key"] = key_inputs(A["canonical"]).key()
db.close()
print(json.dumps(out))
`;

const PY_RULES = `${PRELUDE}
from devkit.modules.skills.engines import hash_files
fp, n, info = hash_files(Path(A["root"]), A["patterns"])
print(json.dumps([fp, n, info]))
`;

let tmp: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "interop-")));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function tsResult(): EngineResult {
  const f = new Finding({
    engine: "cisco",
    rule_id: "R1",
    category: "cat",
    severity: "HIGH",
    title: "Suspicious thing",
    file: "SKILL.md",
    line: 7,
    snippet: "match text",
    evidence_ref: "raw.json",
  });
  f.ensureFingerprint("content");
  return new EngineResult({
    engine: "cisco",
    display_name: "Cisco",
    engine_version: "2.3.3",
    rules_fingerprint: "rules-1",
    status: TaskStatus.OK,
    exit_code: 0,
    completeness: Completeness.COMPLETE,
    findings: [f],
    evidence_path: "/tmp/raw.json",
    evidence_sha256: "sha",
  });
}

const tsKey = (canonical: string) =>
  new CacheKeyInputs({
    engine: "cisco",
    engine_version: "2.3.3",
    executable_sha256: "exe",
    rules_fingerprint: "rules-1",
    argv: ["skill-scanner", "scan"],
    scan_depth: { behavioral: true, name: "é" },
    content_hash: "content",
    canonical_path: canonical,
    source_context_hash: "ctx",
    timeout_seconds: 180,
  }).key();

pyTest("Python writes review + plan + cache; TS reads and operates; Python reads back", () => {
  makeSkillTree(join(tmp, "root"), "demo", "payload\n");
  const made = py(PY_CREATE, { tmp });

  const db = new Database(join(tmp, "db.sqlite")).open();
  // fingerprints agree between implementations
  expect(tsResult().findings[0]?.fingerprint).toBe(made.fp);
  expect(fingerprintTree(made.skill)[0]).toBe(made.digest);
  expect(findFinding(db, made.fp)?.rule_id).toBe("R1");
  const reviews = latestReviews(db);
  expect(reviews.length).toBe(1);
  expect(reviews[0]?.status).toBe("FALSE_POSITIVE");
  expect(reviews[0]?.finding_title).toBe("Suspicious thing");
  const loaded = new ReviewStore(db).load().get(made.fp);
  expect(loaded?.reviewer).toBe("py");
  expect(loaded?.expires_at).not.toBeNull();
  const recs = listRecords(db);
  expect(recs[0]?.status).toBe("PLANNED");
  expect(recs[0]?.plan_id).toBe(made.plan_id);

  // cache key and stored entry written by Python are a TS hit
  expect(tsKey(made.skill)).toBe(made.key);
  const hit = new ScanCache(db, { ttlDays: 7, evidenceDir: made.ev }).get(made.key);
  expect(hit?.cache_hit).toBe(true);
  expect(hit?.findings[0]?.fingerprint).toBe(made.fp);

  // TS applies the Python plan; Python restores; TS sees RESTORED
  const applied = applyPlan(db, made.plan_path);
  expect(applied.status).toBe("APPLIED");
  expect(existsSync(made.skill)).toBe(false);
  db.close();

  const restored = py(PY_RESTORE, { tmp, isolation_id: made.isolation_id });
  expect(restored.status).toBe("RESTORED");
  expect(fingerprintTree(made.skill)[0]).toBe(made.digest);

  const db2 = new Database(join(tmp, "db.sqlite")).open();
  expect(listRecords(db2)[0]?.status).toBe("RESTORED");
  db2.close();
});

pyTest("TS writes review + plan + cache; Python reads and operates; TS reads back", () => {
  const root = join(tmp, "root");
  const skill = makeSkillTree(root, "demo", "payload\n");
  const db = new Database(join(tmp, "db.sqlite")).open();
  const [digest, status] = fingerprintTree(skill);
  db.run(
    "INSERT INTO skill_assets(asset_id, canonical_path, display_name, content_hash," +
      " fingerprint_status, source_status, last_seen_at) VALUES(?,?,?,?,?,?,?)",
    ["asset", skill, "demo", digest, status, "VERIFIED_LOCAL", "now"],
  );
  for (const agent of ["A", "B"]) {
    db.run(
      "INSERT INTO skill_sources(asset_id, agent, alias_path, category, last_seen_at) VALUES(?,?,?,?,?)",
      ["asset", agent, skill, "cat", "now"],
    );
  }
  const result = tsResult();
  const f = result.findings[0] as Finding;
  db.run(
    "INSERT INTO skill_findings(run_id, asset_id, engine, rule_id, finding_fingerprint, severity," +
      "disposition, review_status, title, file, line, content_hash, engine_version, rules_fingerprint," +
      "evidence_path, raw_json, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    [
      "run-1",
      "asset",
      "cisco",
      f.rule_id,
      f.fingerprint,
      f.normalizedSeverity,
      f.disposition,
      f.review_status,
      f.title,
      f.file,
      f.line,
      f.content_hash,
      "2.3.3",
      "rules-1",
      "/tmp/raw.json",
      JSON.stringify(f.toDict()),
      "2026-01-01T00:00:00+00:00",
    ],
  );
  const store = new ReviewStore(db);
  store.setReview({
    finding_fingerprint: f.fingerprint,
    status: ReviewStatus.FALSE_POSITIVE,
    note: "ts note",
    reviewer: "ts",
    asset_id: "asset",
    content_hash: "content",
    engine: "cisco",
    rule_id: "R1",
    engine_version: "2.3.3",
    rules_fingerprint: "rules-1",
    expires_days: 30,
  });
  const plan = createPlan(db, {
    asset_id: "asset",
    reason: "ts reason",
    operator: "ts",
    roots: [root],
    quarantine_root: join(tmp, "q"),
    plans_dir: join(tmp, "plans"),
  });
  const ev = join(tmp, "ev");
  mkdirSync(ev);
  const evidence = join(ev, "e.json");
  writeFileSync(evidence, '{"ok": 1}');
  const key = tsKey(skill);
  expect(
    new ScanCache(db, { ttlDays: 7, evidenceDir: ev }).put(key, result, {
      evidencePath: evidence,
      evidenceSha256: createHash("sha256").update('{"ok": 1}').digest("hex"),
      engineVersion: "2.3.3",
      rulesFingerprint: "rules-1",
      contentHash: "content",
      contextHash: "ctx",
    }),
  ).toBe(true);
  db.close();

  const seen = py(PY_INSPECT, { tmp, fp: f.fingerprint, key, ev, canonical: skill });
  expect(seen.fingerprint).toBe(f.fingerprint);
  expect(seen.reviews[f.fingerprint]).toEqual(["FALSE_POSITIVE", "ts", "ts note", true]);
  expect(seen.applied).toBe("FALSE_POSITIVE");
  expect(seen.isolation).toEqual([[plan.isolation_id, "PLANNED", plan.plan_id]]);
  expect(seen.latest).toEqual(["FALSE_POSITIVE"]);
  expect(seen.events[0][1]).toBe("set");
  expect(seen.events[0][2].fingerprint).toBe(f.fingerprint);
  expect(seen.finding).toBe("R1");
  expect(seen.py_key).toBe(key);
  expect(seen.cache_hit).toEqual([true, "R1", evidence]);

  // Python applies nothing here (no python apply helper in PY_*), so TS applies,
  // Python restores, TS verifies.
  const db2 = new Database(join(tmp, "db.sqlite")).open();
  applyPlan(db2, join(tmp, "plans", `${plan.plan_id}.json`));
  db2.close();
  const restored = py(PY_RESTORE, { tmp, isolation_id: plan.isolation_id });
  expect(restored.status).toBe("RESTORED");
  const after = py(PY_INSPECT, { tmp });
  expect(after.isolation[0][1]).toBe("RESTORED");
  expect(after.events.at(-1)[1]).toBe("restore");
  expect(after.events.at(-1)[2].operator).toBe("py");

  // And TS restore of a Python-applied record
  const db3 = new Database(join(tmp, "db.sqlite")).open();
  const again = createPlan(db3, {
    asset_id: "asset",
    reason: "second",
    operator: "ts",
    roots: [root],
    quarantine_root: join(tmp, "q"),
    plans_dir: join(tmp, "plans"),
  });
  db3.close();
  py(
    `${PRELUDE}
db = Database(Path(A["tmp"]) / "db.sqlite").open()
I.apply_plan(db, Path(A["plan"]))
db.close()
print("null")`,
    { tmp, plan: join(tmp, "plans", `${again.plan_id}.json`) },
  );
  const db4 = new Database(join(tmp, "db.sqlite")).open();
  const out = restore(db4, again.isolation_id, { operator: "ts" });
  expect(out.status).toBe("RESTORED");
  expect(existsSync(skill)).toBe(true);
  db4.close();
});

pyTest("rules fingerprint equals Python hash_files", () => {
  const pkg = join(tmp, "pkg");
  const files: Record<string, string> = {
    "data/a_policy.yaml": "a: 1",
    "data/packs/x/rule.yaml": "r: é",
    "data/packs/y/z/rule.yar": "rule x {}",
    "data/taxonomy/t/one.txt": "one",
    "data/taxonomy/t/.hidden": "no",
    "scan_policy.py": "p",
  };
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(pkg, rel, ".."), { recursive: true });
    writeFileSync(join(pkg, rel), text);
  }
  const patterns = [
    "data/*_policy.yaml",
    "data/packs/**/*.yaml",
    "data/packs/**/*.yar",
    "data/taxonomy/**/*",
    "scan_policy.py",
  ];
  expect(hashFiles(pkg, patterns)).toEqual(py(PY_RULES, { root: pkg, patterns }));
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "../src/core/db.ts";
import {
  Completeness,
  EngineResult,
  Finding,
  ImpactAssessment,
  ReviewStatus,
  SkillAudit,
  SourceAssessment,
  SourceStatus,
  TaskStatus,
} from "../src/modules/skills/models.ts";
import {
  findFinding,
  latestReviews,
  ReviewStore,
  reviewSummary,
  type SetReviewOptions,
  ValueError,
} from "../src/modules/skills/review.ts";

let tmp: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "review-")));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function makeResult(contentHash = "content"): EngineResult {
  const finding = new Finding({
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
  finding.ensureFingerprint(contentHash);
  return new EngineResult({
    engine: "cisco",
    display_name: "Cisco",
    engine_version: "2.3.3",
    rules_fingerprint: "rules-1",
    status: TaskStatus.OK,
    exit_code: 0,
    completeness: Completeness.COMPLETE,
    findings: [finding],
    evidence_path: "/tmp/raw.json",
    evidence_sha256: "sha",
  });
}

function makeSkill(result: EngineResult, contentHash = "content"): SkillAudit {
  return new SkillAudit({
    asset_id: "asset",
    name: "demo",
    path: "/tmp/demo",
    content_hash: contentHash,
    agents: ["A"],
    aliases: ["/tmp/demo"],
    categories: ["用户目录候选"],
    source: new SourceAssessment({ status: SourceStatus.VERIFIED_LOCAL }),
    impact: new ImpactAssessment(),
    engines: { cisco: result },
  });
}

/** Same row audit._record_findings writes for each finding. */
function recordFindings(db: Database, runId: string, result: EngineResult, createdAt: string) {
  for (const f of [...result.findings, ...result.suppressed]) {
    if (!f.fingerprint) continue;
    db.run(
      "INSERT OR REPLACE INTO skill_findings(" +
        "run_id, asset_id, engine, rule_id, finding_fingerprint, severity," +
        "disposition, review_status, title, file, line, content_hash," +
        "engine_version, rules_fingerprint, evidence_path, raw_json, created_at)" +
        " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [
        runId,
        "asset",
        result.engine,
        f.rule_id,
        f.fingerprint,
        f.normalizedSeverity,
        f.disposition,
        f.review_status,
        f.title,
        f.file,
        f.line,
        f.content_hash,
        result.engine_version,
        result.rules_fingerprint,
        result.evidence_path,
        JSON.stringify(f.toDict()),
        createdAt,
      ],
    );
  }
}

function seeded() {
  const db = new Database(join(tmp, "db.sqlite")).open();
  const result = makeResult();
  recordFindings(db, "run-1", result, "2026-01-01T00:00:00+00:00");
  return { db, result };
}

const base = (fp: string, status: ReviewStatus | string, note = "reviewed"): SetReviewOptions => ({
  finding_fingerprint: fp,
  status,
  note,
  reviewer: "tester",
  asset_id: "asset",
  content_hash: "content",
  engine: "cisco",
  rule_id: "R1",
  engine_version: "2.3.3",
  rules_fingerprint: "rules-1",
});

test("find_finding and latest_reviews share storage", () => {
  const { db, result } = seeded();
  const finding = result.findings[0] as Finding;
  const row = findFinding(db, finding.fingerprint);
  expect(row?.asset_id).toBe("asset");
  expect(row?.engine_version).toBe("2.3.3");
  expect(findFinding(db, "")).toBeNull();
  expect(findFinding(null, finding.fingerprint)).toBeNull();
  expect(findFinding(db, "nope")).toBeNull();

  const store = new ReviewStore(db);
  store.setReview(
    base(finding.fingerprint, ReviewStatus.FALSE_POSITIVE, "manual check: expected pattern"),
  );
  const records = latestReviews(db);
  expect(records.length).toBe(1);
  expect(records[0]?.status).toBe("FALSE_POSITIVE");
  expect(records[0]?.finding_title).toBe("Suspicious thing");
  expect(latestReviews(null)).toEqual([]);
  const events = db.all("SELECT * FROM review_events");
  expect(events.length).toBe(1);
  expect(events[0]?.action).toBe("set");
  expect(Object.keys(JSON.parse(events[0]?.payload_json))).toEqual([
    "status",
    "reviewer",
    "note",
    "asset_id",
    "engine",
    "rule_id",
    "fingerprint",
  ]);
  db.close();
});

test("false positive keeps raw finding and hides effective risk", () => {
  const { db, result } = seeded();
  const store = new ReviewStore(db);
  store.setReview(base((result.findings[0] as Finding).fingerprint, ReviewStatus.FALSE_POSITIVE));
  const skill = makeSkill(result);
  store.apply(skill);
  expect(skill.findings[0]?.review_status).toBe(ReviewStatus.FALSE_POSITIVE);
  expect(skill.riskFindings).toEqual([]);
  expect(skill.advisoryCount).toBe(0);
  expect(reviewSummary(skill).false_positive_risk_findings).toBe(1);
  expect(reviewSummary(skill).counts.FALSE_POSITIVE).toBe(1);
  db.close();
});

test("content change expires false positive", () => {
  const { db, result } = seeded();
  const store = new ReviewStore(db);
  const finding = result.findings[0] as Finding;
  store.setReview(base(finding.fingerprint, ReviewStatus.FALSE_POSITIVE));
  const changed = makeResult("content-v2");
  expect(changed.findings[0]?.fingerprint).not.toBe(finding.fingerprint);
  const skill = makeSkill(changed, "content-v2");
  store.apply(skill);
  expect(skill.findings[0]?.review_status).toBe(ReviewStatus.UNREVIEWED);
  db.close();
});

test("same fingerprint but different content hash is stale", () => {
  const { db, result } = seeded();
  const store = new ReviewStore(db);
  store.setReview(base((result.findings[0] as Finding).fingerprint, ReviewStatus.FALSE_POSITIVE));
  const skill = makeSkill(result, "content-other");
  store.apply(skill);
  expect(skill.findings[0]?.review_status).toBe(ReviewStatus.UNREVIEWED);
  expect(skill.findings[0]?.metadata.review_stale_reason).toBe("content hash changed");
  expect(store.stale_reasons).toEqual(["demo/cisco/R1: content hash changed"]);
  db.close();
});

test("engine or rule change expires review", () => {
  const { db, result } = seeded();
  const store = new ReviewStore(db);
  store.setReview(base((result.findings[0] as Finding).fingerprint, ReviewStatus.ACKNOWLEDGED));
  result.engine_version = "2.3.4";
  const skill = makeSkill(result);
  store.apply(skill);
  expect(skill.findings[0]?.review_status).toBe(ReviewStatus.UNREVIEWED);
  expect(String(skill.findings[0]?.metadata.review_stale_reason)).toContain(
    "engine version changed",
  );
  result.engine_version = "2.3.3";
  result.rules_fingerprint = "rules-2";
  const again = makeSkill(result);
  store.apply(again);
  expect(again.findings[0]?.metadata.review_stale_reason).toBe("rules fingerprint changed");
  db.close();
});

test("review requires note and rejects unreviewed", () => {
  const { db, result } = seeded();
  const store = new ReviewStore(db);
  const fp = (result.findings[0] as Finding).fingerprint;
  expect(() => store.setReview(base(fp, ReviewStatus.ACKNOWLEDGED, "   "))).toThrow(ValueError);
  expect(() => store.setReview(base(fp, ReviewStatus.UNREVIEWED, "x"))).toThrow(ValueError);
  expect(() => store.setReview(base(fp, "BOGUS", "x"))).toThrow(/unknown review status/);
  expect(() => store.setReview(base("", ReviewStatus.ACKNOWLEDGED, "x"))).toThrow(ValueError);
  expect(() => new ReviewStore(null).setReview(base(fp, ReviewStatus.ACKNOWLEDGED))).toThrow(
    /unavailable/,
  );
  expect(db.all("SELECT * FROM skill_reviews").length).toBe(0);
  db.close();
});

test("note whitespace is squashed and ids look like Python's", () => {
  const { db, result } = seeded();
  const store = new ReviewStore(db);
  const record = store.setReview(
    base((result.findings[0] as Finding).fingerprint, ReviewStatus.ACKNOWLEDGED, "  a \n b\t c "),
  );
  expect(record.note).toBe("a b c");
  expect(record.review_id).toMatch(/^rev-[0-9a-f]{16}$/);
  expect(record.created_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?\+00:00$/);
  expect(record.expires_at).toBeNull();
  db.close();
});

test("newest review for a fingerprint wins", () => {
  const { db, result } = seeded();
  const store = new ReviewStore(db);
  const fp = (result.findings[0] as Finding).fingerprint;
  store.setReview(base(fp, ReviewStatus.ACKNOWLEDGED, "first look"));
  store.setReview(base(fp, ReviewStatus.CONFIRMED_RISK, "second look"));
  const skill = makeSkill(result);
  store.apply(skill);
  expect(skill.findings[0]?.review_status).toBe(ReviewStatus.CONFIRMED_RISK);
  expect(store.list()[0]?.status).toBe(ReviewStatus.CONFIRMED_RISK);
  db.close();
});

test("review expiry expires record", () => {
  const { db, result } = seeded();
  const store = new ReviewStore(db);
  const fp = (result.findings[0] as Finding).fingerprint;
  const record = store.setReview({
    ...base(fp, ReviewStatus.FALSE_POSITIVE),
    expires_days: 30,
  });
  expect(record.expires_at).not.toBeNull();
  const live = makeSkill(result);
  store.apply(live);
  expect(live.findings[0]?.review_status).toBe(ReviewStatus.FALSE_POSITIVE);

  db.run("UPDATE skill_reviews SET expires_at = ? WHERE finding_fingerprint = ?", [
    "2000-01-01T00:00:00+00:00",
    fp,
  ]);
  const skill = makeSkill(makeResult());
  store.apply(skill);
  expect(skill.findings[0]?.review_status).toBe(ReviewStatus.UNREVIEWED);
  expect(skill.findings[0]?.metadata.review_stale_reason).toBe("review expired");

  db.run("UPDATE skill_reviews SET expires_at = 'garbage' WHERE finding_fingerprint = ?", [fp]);
  const bad = makeSkill(makeResult());
  store.apply(bad);
  expect(bad.findings[0]?.metadata.review_stale_reason).toBe("invalid review expiry");
  db.close();
});

test("rows with an unknown status are ignored and a disabled store is inert", () => {
  const { db, result } = seeded();
  const store = new ReviewStore(db);
  store.setReview(base((result.findings[0] as Finding).fingerprint, ReviewStatus.ACKNOWLEDGED));
  db.run("UPDATE skill_reviews SET status = 'WEIRD'");
  expect(store.load().size).toBe(0);
  expect(new ReviewStore(null).load().size).toBe(0);
  expect(new ReviewStore(null).enabled).toBe(false);
  db.close();
});

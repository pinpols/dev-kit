/**
 * Human review state and precise false-positive handling.
 * Port of devkit/modules/skills/review.py. A review applies only to the exact
 * finding fingerprint and is invalidated when content, engine version, rules or
 * expiry change.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "../../core/db.ts";
import { isoUtc } from "../../core/time.ts";
import { parseIso, pyDumps } from "./cache.ts";
import {
  Disposition,
  type EngineResult,
  type Finding,
  ReviewStatus,
  type SkillAudit,
} from "./models.ts";

/** Python ValueError equivalent for argument validation. */
export class ValueError extends Error {}

export interface ReviewRecordInit {
  review_id: string;
  asset_id: string;
  content_hash: string;
  engine: string;
  rule_id: string;
  finding_fingerprint: string;
  status: ReviewStatus;
  reviewer: string;
  note: string;
  engine_version: string;
  rules_fingerprint: string;
  created_at: string;
  expires_at?: string | null;
  stale_reason?: string;
}

export class ReviewRecord {
  review_id: string;
  asset_id: string;
  content_hash: string;
  engine: string;
  rule_id: string;
  finding_fingerprint: string;
  status: ReviewStatus;
  reviewer: string;
  note: string;
  engine_version: string;
  rules_fingerprint: string;
  created_at: string;
  expires_at: string | null;
  stale_reason: string;

  constructor(init: ReviewRecordInit) {
    this.review_id = init.review_id;
    this.asset_id = init.asset_id;
    this.content_hash = init.content_hash;
    this.engine = init.engine;
    this.rule_id = init.rule_id;
    this.finding_fingerprint = init.finding_fingerprint;
    this.status = init.status;
    this.reviewer = init.reviewer;
    this.note = init.note;
    this.engine_version = init.engine_version;
    this.rules_fingerprint = init.rules_fingerprint;
    this.created_at = init.created_at;
    this.expires_at = init.expires_at ?? null;
    this.stale_reason = init.stale_reason ?? "";
  }

  appliesTo(
    finding: Finding,
    engineResult: EngineResult,
    contentHash: string | null | undefined,
  ): boolean {
    if (this.finding_fingerprint !== finding.fingerprint) return false;
    if (!contentHash || this.content_hash !== contentHash) {
      this.stale_reason = "content hash changed";
      return false;
    }
    if (this.engine_version !== engineResult.engine_version) {
      this.stale_reason = "engine version changed";
      return false;
    }
    if (this.rules_fingerprint !== engineResult.rules_fingerprint) {
      this.stale_reason = "rules fingerprint changed";
      return false;
    }
    if (this.expires_at) {
      const expiry = parseIso(this.expires_at);
      // A naive timestamp cannot be compared with an aware clock (Python raises
      // TypeError there); treat it like any other invalid expiry.
      if (expiry === null || !expiry.aware) {
        this.stale_reason = "invalid review expiry";
        return false;
      }
      if (expiry.ms <= Date.now()) {
        this.stale_reason = "review expired";
        return false;
      }
    }
    return true;
  }
}

let lastStamp = 0;

/** Strictly increasing wall clock so that "newest review wins" is stable. */
function nextNow(): Date {
  let ms = Date.now();
  if (ms <= lastStamp) ms = lastStamp + 1;
  lastStamp = ms;
  return new Date(ms);
}

const REVIEW_STATUSES: ReadonlySet<string> = new Set(Object.values(ReviewStatus));

export interface SetReviewOptions {
  finding_fingerprint: string;
  status: ReviewStatus | string;
  note: string;
  reviewer: string;
  asset_id: string;
  content_hash: string;
  engine: string;
  rule_id: string;
  engine_version: string;
  rules_fingerprint: string;
  expires_days?: number | null;
}

/** " ".join(text.split()) */
const squash = (text: string): string => text.split(/\s+/u).filter(Boolean).join(" ");

export class ReviewStore {
  readonly db: Database | null;
  stale_reasons: string[] = [];

  constructor(db: Database | null) {
    this.db = db;
  }

  get enabled(): boolean {
    return this.db !== null;
  }

  load(): Map<string, ReviewRecord> {
    const records = new Map<string, ReviewRecord>();
    if (!this.db) return records;
    let rows: Record<string, any>[];
    try {
      // Ascending order means the newest record for a fingerprint wins when we
      // assign into the map below.
      rows = this.db.all("SELECT * FROM skill_reviews ORDER BY created_at ASC");
    } catch {
      return new Map();
    }
    for (const row of rows) {
      if (!REVIEW_STATUSES.has(row.status)) continue;
      const record = new ReviewRecord({
        review_id: row.review_id,
        asset_id: row.asset_id,
        content_hash: row.content_hash,
        engine: row.engine,
        rule_id: row.rule_id,
        finding_fingerprint: row.finding_fingerprint,
        status: row.status as ReviewStatus,
        reviewer: row.reviewer,
        note: row.note,
        engine_version: row.engine_version,
        rules_fingerprint: row.rules_fingerprint,
        created_at: row.created_at,
        expires_at: row.expires_at,
      });
      records.set(record.finding_fingerprint, record);
    }
    return records;
  }

  apply(skill: SkillAudit, records?: Map<string, ReviewRecord>): void {
    const loaded = records ?? this.load();
    if (loaded.size === 0) return;
    for (const [engineName, engine] of Object.entries(skill.engines)) {
      for (const finding of engine.findings) {
        const record = loaded.get(finding.fingerprint);
        if (record === undefined) continue;
        if (record.appliesTo(finding, engine, skill.content_hash)) {
          finding.review_status = record.status;
        } else if (record.stale_reason) {
          finding.metadata.review_stale_reason = record.stale_reason;
          this.stale_reasons.push(
            `${skill.name}/${engineName}/${finding.rule_id}: ${record.stale_reason}`,
          );
        }
      }
    }
  }

  setReview(options: SetReviewOptions): ReviewRecord {
    const db = this.db;
    if (!db) throw new Error("review storage is unavailable");
    if (!REVIEW_STATUSES.has(String(options.status))) {
      throw new ValueError(`unknown review status: ${options.status}`);
    }
    const status = options.status as ReviewStatus;
    if (status === ReviewStatus.UNREVIEWED) {
      throw new ValueError("use a concrete review status, not UNREVIEWED");
    }
    const note = squash(options.note || "");
    if (!note) throw new ValueError("a review note is required");
    if (!options.finding_fingerprint) throw new ValueError("finding fingerprint is required");
    const now = nextNow();
    const reviewId = `rev-${randomBytes(8).toString("hex")}`;
    const expires =
      options.expires_days !== undefined && options.expires_days !== null
        ? new Date(now.getTime() + options.expires_days * 86_400_000)
        : null;
    const record = new ReviewRecord({
      review_id: reviewId,
      asset_id: options.asset_id,
      content_hash: options.content_hash,
      engine: options.engine,
      rule_id: options.rule_id,
      finding_fingerprint: options.finding_fingerprint,
      status,
      reviewer: options.reviewer,
      note,
      engine_version: options.engine_version,
      rules_fingerprint: options.rules_fingerprint,
      created_at: isoUtc(now),
      expires_at: expires ? isoUtc(expires) : null,
    });
    try {
      db.transaction(() => {
        db.run(
          "INSERT INTO skill_reviews(" +
            "review_id, asset_id, content_hash, engine, rule_id, finding_fingerprint," +
            "status, reviewer, note, engine_version, rules_fingerprint, created_at, expires_at)" +
            " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
          [
            record.review_id,
            record.asset_id,
            record.content_hash,
            record.engine,
            record.rule_id,
            record.finding_fingerprint,
            record.status,
            record.reviewer,
            record.note,
            record.engine_version,
            record.rules_fingerprint,
            record.created_at,
            record.expires_at,
          ],
        );
        db.run(
          "INSERT INTO review_events(review_id, action, payload_json, created_at)" +
            " VALUES(?,?,?,?)",
          [
            reviewId,
            "set",
            pyDumps({
              status: record.status,
              reviewer: options.reviewer,
              note,
              asset_id: options.asset_id,
              engine: options.engine,
              rule_id: options.rule_id,
              fingerprint: options.finding_fingerprint,
            }),
            record.created_at,
          ],
        );
      });
    } catch (error) {
      throw new Error(`review could not be saved: ${(error as Error).message}`);
    }
    return record;
  }

  list(): ReviewRecord[] {
    return [...this.load().values()].sort((a, b) =>
      a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0,
    );
  }
}

/** Latest stored raw finding for a fingerprint, across runs. */
export function findFinding(db: Database | null, fingerprint: string): Record<string, any> | null {
  if (db === null || !fingerprint) return null;
  try {
    const row = db.get(
      "SELECT * FROM skill_findings WHERE finding_fingerprint = ?" +
        " ORDER BY created_at DESC LIMIT 1",
      [fingerprint],
    );
    return row === undefined ? null : { ...row };
  } catch {
    return null;
  }
}

export function latestReviews(db: Database | null): Record<string, any>[] {
  if (db === null) return [];
  return db.all(
    "SELECT r.*, f.title AS finding_title, f.severity AS finding_severity," +
      " f.file AS finding_file, f.line AS finding_line" +
      " FROM skill_reviews r" +
      " LEFT JOIN skill_findings f ON f.finding_fingerprint = r.finding_fingerprint" +
      " ORDER BY r.created_at DESC",
  );
}

export function reviewSummary(skill: SkillAudit): Record<string, any> {
  const counts: Record<string, number> = {};
  for (const status of Object.values(ReviewStatus)) counts[status] = 0;
  for (const finding of skill.findings) {
    counts[finding.review_status] = (counts[finding.review_status] ?? 0) + 1;
  }
  return {
    counts,
    unreviewed_risk_findings: skill.findings.filter(
      (f) => f.disposition === Disposition.RISK && f.review_status === ReviewStatus.UNREVIEWED,
    ).length,
    false_positive_risk_findings: skill.findings.filter(
      (f) => f.disposition === Disposition.RISK && f.review_status === ReviewStatus.FALSE_POSITIVE,
    ).length,
  };
}

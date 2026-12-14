/**
 * A single engine finding and its stable cross-run fingerprint.
 */
import { createHash } from "node:crypto";
import { getDict, getOpt, getStr } from "./models-coerce.ts";
import { Disposition, ReviewStatus, reviewStatusOf } from "./models-enums.ts";
import type { Dict } from "./models-primitives.ts";
import { pySplit, severityFrom } from "./models-primitives.ts";

export function findingFingerprint(opts: {
  engine: string;
  rule_id: string;
  file: string;
  line: number | null;
  match: string;
  content_hash: string | null;
}): string {
  const normalizedMatch = Array.from(pySplit(opts.match || "").join(" "))
    .slice(0, 2000)
    .join("");
  // json.dumps(payload, ensure_ascii=False, sort_keys=True): keys sorted,
  // separators ", " and ": ".
  const payload =
    `{"content_hash": ${JSON.stringify(opts.content_hash || "")}, ` +
    `"engine": ${JSON.stringify(opts.engine)}, ` +
    `"file": ${JSON.stringify(opts.file.replaceAll("\\", "/"))}, ` +
    `"line": ${opts.line === null || opts.line === undefined ? "null" : JSON.stringify(opts.line)}, ` +
    `"match": ${JSON.stringify(normalizedMatch)}, ` +
    `"rule_id": ${JSON.stringify(opts.rule_id)}}`;
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

export interface FindingInit {
  engine: string;
  rule_id: string;
  category: string;
  severity: string;
  title: string;
  description?: string;
  file?: string;
  line?: number | null;
  snippet?: string;
  remediation?: string;
  confidence?: number | null;
  analyzer?: string;
  fingerprint?: string;
  content_hash?: string | null;
  evidence_ref?: string;
  review_status?: ReviewStatus;
  metadata?: Dict;
}

export class Finding {
  engine: string;
  rule_id: string;
  category: string;
  severity: string;
  title: string;
  description: string;
  file: string;
  line: number | null;
  snippet: string;
  remediation: string;
  confidence: number | null;
  analyzer: string;
  fingerprint: string;
  content_hash: string | null;
  evidence_ref: string;
  review_status: ReviewStatus;
  metadata: Dict;

  constructor(init: FindingInit) {
    this.engine = init.engine;
    this.rule_id = init.rule_id;
    this.category = init.category;
    this.severity = init.severity;
    this.title = init.title;
    this.description = init.description ?? "";
    this.file = init.file ?? "";
    this.line = init.line ?? null;
    this.snippet = init.snippet ?? "";
    this.remediation = init.remediation ?? "";
    this.confidence = init.confidence ?? null;
    this.analyzer = init.analyzer ?? "";
    this.fingerprint = init.fingerprint ?? "";
    this.content_hash = init.content_hash ?? null;
    this.evidence_ref = init.evidence_ref ?? "";
    this.review_status = init.review_status ?? ReviewStatus.UNREVIEWED;
    this.metadata = init.metadata ?? {};
  }

  get normalizedSeverity(): string {
    return severityFrom(this.severity) ?? "UNKNOWN";
  }

  get isAdvisory(): boolean {
    return this.normalizedSeverity === "INFO";
  }

  get disposition(): Disposition {
    if (this.normalizedSeverity === "UNKNOWN") return Disposition.UNKNOWN;
    if (this.isAdvisory) return Disposition.ADVISORY;
    return Disposition.RISK;
  }

  /**
   * Whether this finding still counts toward the review queue. A human
   * FALSE_POSITIVE keeps the raw finding and evidence but leaves effective risk.
   */
  get effective(): boolean {
    return this.review_status !== ReviewStatus.FALSE_POSITIVE;
  }

  ensureFingerprint(contentHash: string | null): void {
    if (!this.fingerprint) {
      this.content_hash = contentHash;
      this.fingerprint = findingFingerprint({
        engine: this.engine,
        rule_id: this.rule_id,
        file: this.file,
        line: this.line,
        match: this.snippet || this.title,
        content_hash: contentHash,
      });
    }
  }

  toDict(): Dict {
    return {
      engine: this.engine,
      rule_id: this.rule_id,
      category: this.category,
      severity: this.normalizedSeverity,
      disposition: this.disposition,
      title: this.title,
      description: this.description,
      file: this.file,
      line: this.line,
      snippet: this.snippet,
      remediation: this.remediation,
      confidence: this.confidence,
      analyzer: this.analyzer,
      fingerprint: this.fingerprint,
      content_hash: this.content_hash,
      evidence_ref: this.evidence_ref,
      review_status: this.review_status,
      metadata: this.metadata,
    };
  }

  static fromDict(data: Dict): Finding {
    return new Finding({
      engine: getStr(data, "engine", ""),
      rule_id: getStr(data, "rule_id", ""),
      category: getStr(data, "category", ""),
      severity: getStr(data, "severity", "UNKNOWN"),
      title: getStr(data, "title", ""),
      description: getStr(data, "description", ""),
      file: getStr(data, "file", ""),
      line: getOpt<number>(data, "line"),
      snippet: getStr(data, "snippet", ""),
      remediation: getStr(data, "remediation", ""),
      confidence: getOpt<number>(data, "confidence"),
      analyzer: getStr(data, "analyzer", ""),
      fingerprint: getStr(data, "fingerprint", ""),
      content_hash: getOpt<string>(data, "content_hash"),
      evidence_ref: getStr(data, "evidence_ref", ""),
      review_status: reviewStatusOf(data.review_status ?? "UNREVIEWED"),
      metadata: getDict(data, "metadata"),
    });
  }
}

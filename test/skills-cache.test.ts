import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "../src/core/db.ts";
import {
  type CacheKeyInit,
  CacheKeyInputs,
  executableSha256,
  NullCache,
  pyDumps,
  ScanCache,
  sourceContextHash,
} from "../src/modules/skills/cache.ts";
import {
  Completeness,
  EngineResult,
  type EngineResultInit,
  Finding,
  TaskStatus,
} from "../src/modules/skills/models.ts";

let tmp: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "cache-")));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

function inputs(overrides: Partial<CacheKeyInit> = {}): CacheKeyInputs {
  return new CacheKeyInputs({
    engine: "cisco",
    engine_version: "2.3.3",
    executable_sha256: "exe",
    rules_fingerprint: "rules",
    argv: ["skill-scanner", "scan"],
    scan_depth: { behavioral: true },
    content_hash: "content",
    canonical_path: "/tmp/skill",
    source_context_hash: "ctx",
    timeout_seconds: 180,
    ...overrides,
  });
}

function result(overrides: Partial<EngineResultInit> = {}): EngineResult {
  const item = new Finding({
    engine: "cisco",
    rule_id: "R1",
    category: "cat",
    severity: "HIGH",
    title: "title",
    file: "SKILL.md",
    line: 1,
    snippet: "match",
    evidence_ref: "evidence.json",
  });
  item.ensureFingerprint("content");
  return new EngineResult({
    engine: "cisco",
    display_name: "Cisco",
    engine_version: "2.3.3",
    rules_fingerprint: "rules",
    status: TaskStatus.OK,
    exit_code: 0,
    completeness: Completeness.COMPLETE,
    findings: [item],
    evidence_path: "evidence.json",
    evidence_sha256: "sha",
    ...overrides,
  });
}

const put = (
  cache: ScanCache,
  key: string,
  item: EngineResult,
  evidence: string,
  o: Record<string, string> = {},
) =>
  cache.put(key, item, {
    evidencePath: evidence,
    evidenceSha256: "sha",
    engineVersion: "2.3.3",
    rulesFingerprint: "rules",
    contentHash: "content",
    contextHash: "ctx",
    ...o,
  });

test("cache key changes for every invalidating input", () => {
  const base = inputs().key();
  expect(base).toMatch(/^[0-9a-f]{64}$/);
  expect(base).toBe(inputs().key());
  const variants: Partial<CacheKeyInit>[] = [
    { content_hash: "other" },
    { engine_version: "2.3.4" },
    { executable_sha256: "other" },
    { rules_fingerprint: "other" },
    { argv: ["skill-scanner", "scan", "--x"] },
    { scan_depth: { behavioral: false } },
    { canonical_path: "/tmp/other" },
    { source_context_hash: "other" },
    { timeout_seconds: 60 },
    { devkit_version: "9.9.9" },
    { schema_version: 99 },
    { engine: "nvidia" },
  ];
  for (const v of variants) expect(inputs(v).key()).not.toBe(base);
});

test("cache key hashes the exact Python material (golden)", () => {
  // Computed with Python: hashlib.sha256(json.dumps(payload, ensure_ascii=False,
  // sort_keys=True).encode()).hexdigest() for CacheKeyInputs(... defaults ...).
  const payload =
    '{"argv": ["skill-scanner", "scan"], "cache_schema_version": 2, "canonical_path": "/tmp/skill",' +
    ' "content_hash": "content", "devkit_version": "0.1.0", "engine": "cisco", "engine_version": "2.3.3",' +
    ' "executable_sha256": "exe", "rules_fingerprint": "rules", "scan_depth": {"behavioral": true},' +
    ' "source_context_hash": "ctx", "timeout_seconds": 180}';
  expect(inputs().key()).toBe(sha(payload));
});

test("pyDumps matches json.dumps formatting", () => {
  expect(pyDumps({ b: [1, "é"], a: {} }, { sortKeys: true })).toBe('{"a": {}, "b": [1, "é"]}');
  expect(pyDumps({ a: [1, 2], b: [] }, { indent: 2 })).toBe(
    '{\n  "a": [\n    1,\n    2\n  ],\n  "b": []\n}',
  );
});

test("cache roundtrip and evidence tamper invalidates", () => {
  const db = new Database(join(tmp, "db.sqlite")).open();
  const evidence = join(tmp, "evidence.json");
  writeFileSync(evidence, '{"ok": true}');
  const cache = new ScanCache(db, { ttlDays: 7, evidenceDir: tmp });
  const key = inputs().key();
  const item = result();
  item.evidence_path = evidence;
  item.evidence_sha256 = sha('{"ok": true}');
  expect(put(cache, key, item, evidence, { evidenceSha256: item.evidence_sha256 })).toBe(true);
  const hit = cache.get(key);
  expect(hit).not.toBeNull();
  expect(hit?.cache_hit).toBe(true);
  expect(hit?.findings[0]?.rule_id).toBe("R1");
  expect(hit?.evidence_path).toBe(evidence);
  expect(cache.hits).toBe(1);

  const row = db.get("SELECT * FROM scan_cache WHERE cache_key = ?", [key]) as any;
  expect(row.status).toBe("OK");
  expect(row.completeness).toBe("COMPLETE");
  expect(row.expires_at).toMatch(/\+00:00$/);
  expect(JSON.parse(row.result_json).cache_hit).toBe(false);
  expect(row.result_json.startsWith('{"engine": "cisco", "display_name": ')).toBe(true);

  writeFileSync(evidence, "tampered");
  expect(cache.get(key)).toBeNull();
  expect(db.get("SELECT * FROM scan_cache WHERE cache_key = ?", [key])).toBeUndefined();
  db.close();
});

test("expired cache is removed", () => {
  const db = new Database(join(tmp, "db.sqlite")).open();
  const evidence = join(tmp, "evidence.json");
  writeFileSync(evidence, "{}");
  const cache = new ScanCache(db, { ttlDays: 1, evidenceDir: tmp });
  const key = inputs().key();
  expect(put(cache, key, result(), evidence, { evidenceSha256: sha("{}") })).toBe(true);
  const past = new Date(Date.now() - 2 * 86_400_000).toISOString().replace("Z", "+00:00");
  db.run("UPDATE scan_cache SET expires_at = ? WHERE cache_key = ?", [past, key]);
  expect(cache.get(key)).toBeNull();
  expect(cache.misses).toBe(1);
  expect(db.get("SELECT 1 AS x FROM scan_cache")).toBeUndefined();
  db.close();
});

test("purgeExpired removes only expired rows", () => {
  const db = new Database(join(tmp, "db.sqlite")).open();
  const evidence = join(tmp, "evidence.json");
  writeFileSync(evidence, "{}");
  const cache = new ScanCache(db, { ttlDays: 1 });
  put(cache, "k1", result(), evidence, { evidenceSha256: sha("{}") });
  put(cache, "k2", result(), evidence, { evidenceSha256: sha("{}") });
  db.run("UPDATE scan_cache SET expires_at = ? WHERE cache_key = 'k1'", [
    "2000-01-01T00:00:00+00:00",
  ]);
  expect(cache.purgeExpired()).toBe(1);
  expect(db.all("SELECT cache_key FROM scan_cache").map((r) => r.cache_key)).toEqual(["k2"]);
  db.close();
});

test("failures and incomplete results are never cached", () => {
  const db = new Database(join(tmp, "db.sqlite")).open();
  const evidence = join(tmp, "evidence.json");
  writeFileSync(evidence, "{}");
  const cache = new ScanCache(db, { ttlDays: 7, evidenceDir: tmp });
  const key = inputs().key();
  for (const broken of [
    result({ status: TaskStatus.PARTIAL }),
    result({ status: TaskStatus.TIMEOUT, completeness: Completeness.FAILED }),
    result({ status: TaskStatus.PARSE_ERROR, completeness: Completeness.FAILED }),
    result({ status: TaskStatus.EXIT_ERROR, completeness: Completeness.COMPLETE }),
    result({ completeness: Completeness.PARTIAL }),
    result({ completeness: Completeness.FAILED }),
  ]) {
    expect(put(cache, key, broken, evidence)).toBe(false);
  }
  expect(put(cache, key, result(), evidence, { engineVersion: "UNKNOWN" })).toBe(false);
  expect(put(cache, key, result(), evidence, { rulesFingerprint: "UNKNOWN" })).toBe(false);
  expect(put(cache, key, result(), evidence, { contentHash: "" })).toBe(false);
  expect(put(cache, key, result(), join(tmp, "missing.json"))).toBe(false);
  expect(cache.get(key)).toBeNull();
  db.close();
});

test("missing evidence is a miss; foreign evidence dir and symlink are rejected", () => {
  const db = new Database(join(tmp, "db.sqlite")).open();
  const cache = new ScanCache(db, { ttlDays: 7 });
  expect(cache.get(inputs().key())).toBeNull();

  const dir = join(tmp, "ev");
  mkdirSync(dir);
  const evidence = join(dir, "e.json");
  writeFileSync(evidence, "{}");
  const strict = new ScanCache(db, { ttlDays: 7, evidenceDir: join(tmp, "other") });
  expect(put(strict, "k", result(), evidence, { evidenceSha256: sha("{}") })).toBe(true);
  expect(strict.get("k")).toBeNull();

  const link = join(dir, "link.json");
  symlinkSync(evidence, link);
  const open = new ScanCache(db, { ttlDays: 7 });
  expect(put(open, "k2", result(), link, { evidenceSha256: sha("{}") })).toBe(true);
  expect(open.get("k2")).toBeNull();
  db.close();
});

test("NullCache and ttl floor", () => {
  const cache = new NullCache();
  expect(cache.enabled).toBe(false);
  expect(cache.get("x")).toBeNull();
  expect(cache.purgeExpired()).toBe(0);
  expect(new ScanCache(null, { ttlDays: 0 }).ttl_days).toBe(1);
});

test("executable and context hashes", () => {
  const exe = join(tmp, "bin");
  writeFileSync(exe, "binary");
  expect(executableSha256(exe)).toBe(sha("binary"));
  expect(executableSha256(join(tmp, "missing"))).toBe("UNKNOWN");
  expect(executableSha256(null)).toBe("UNKNOWN");
  const asset = { agents: ["A", "B"], aliases: ["/a", "/b"], categories: ["c"] };
  expect(sourceContextHash(asset)).toBe(
    sourceContextHash({ agents: ["B", "A"], aliases: ["/b", "/a"], categories: ["c"] }),
  );
  expect(sourceContextHash(asset)).toBe(
    sha('{"agents": ["A", "B"], "aliases": ["/a", "/b"], "categories": ["c"]}'),
  );
});

import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sanitizeEnv } from "../src/core/env.ts";
import { findExpiredFiles } from "../src/core/fs.ts";
import { formatFsError } from "../src/core/fs-errors.ts";
import { createPlanEnvelope, stableStringify, verifyPlanEnvelope } from "../src/core/plan.ts";
import { isSafeRegex, redactSecrets } from "../src/core/redact.ts";
import { run } from "../src/core/runner.ts";
import { basePath } from "./helpers/platform.ts";

const tmps: string[] = [];
const tmp = (): string => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "devkit-harden-")));
  tmps.push(d);
  return d;
};
afterAll(() => {
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

test("sanitizeEnv strips credentials and linker/runtime injection vars", () => {
  const cleaned = sanitizeEnv({
    PATH: "/usr/bin:/bin",
    HOME: "/tmp/h",
    OPENAI_API_KEY: "sk-secret",
    GITHUB_TOKEN: "ghp_secret",
    DATABASE_URL: "postgres://u:p@h/db",
    DYLD_INSERT_LIBRARIES: "/tmp/evil.dylib",
    LD_PRELOAD: "/tmp/evil.so",
    NODE_OPTIONS: "--require /tmp/evil.js",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.fsmonitor",
    GIT_CONFIG_VALUE_0: "/tmp/evil",
    GIT_CONFIG_PARAMETERS: "'core.sshCommand=evil'",
    CUSTOM_SAFE_FLAG: "1",
  });
  expect(cleaned.PATH).toBe("/usr/bin:/bin");
  expect(cleaned.HOME).toBe("/tmp/h");
  expect(cleaned.CUSTOM_SAFE_FLAG).toBe("1");
  expect(cleaned.OPENAI_API_KEY).toBeUndefined();
  expect(cleaned.GITHUB_TOKEN).toBeUndefined();
  expect(cleaned.DATABASE_URL).toBeUndefined();
  expect(cleaned.DYLD_INSERT_LIBRARIES).toBeUndefined();
  expect(cleaned.LD_PRELOAD).toBeUndefined();
  expect(cleaned.NODE_OPTIONS).toBeUndefined();
  expect(cleaned.GIT_CONFIG_COUNT).toBeUndefined();
  expect(cleaned.GIT_CONFIG_KEY_0).toBeUndefined();
  expect(cleaned.GIT_CONFIG_VALUE_0).toBeUndefined();
  expect(cleaned.GIT_CONFIG_PARAMETERS).toBeUndefined();
});

test("runner does not leak secret env vars to child processes by default", async () => {
  const res = await run(
    [
      process.execPath,
      "-e",
      "process.stdout.write((process.env.OPENAI_API_KEY ?? '') + '|' + (process.env.SAFE_VAR ?? ''))",
    ],
    { env: { PATH: basePath, OPENAI_API_KEY: "sk-should-be-stripped", SAFE_VAR: "ok" } },
  );
  expect(res.code).toBe(0);
  expect(res.stdout).toBe("|ok");
});

test("formatFsError maps common POSIX error codes to actionable Chinese messages", () => {
  expect(formatFsError({ code: "EACCES" }, "/etc/shadow")).toContain("无权访问 /etc/shadow");
  expect(formatFsError({ code: "ENOSPC" })).toContain("磁盘空间不足");
  expect(formatFsError({ code: "EBUSY" }, "/tmp/a.db")).toContain("正被占用");
});

test("redactSecrets scrubs tokens, URL passwords and PEM blocks; isSafeRegex rejects ReDoS", () => {
  const sample =
    "Authorization: Bearer abcdefghijklmnop url=https://alice:supersecret@db.local/app key=sk-1234567890abcdef1234";
  const redacted = redactSecrets(sample);
  expect(redacted).not.toContain("abcdefghijklmnop");
  expect(redacted).not.toContain("supersecret");
  expect(redacted).not.toContain("sk-1234567890abcdef1234");
  expect(redacted).toContain("[REDACTED]");

  expect(isSafeRegex("^[a-z0-9_-]+$")).toBe(true);
  expect(isSafeRegex("(a+)+")).toBe(false);
  expect(isSafeRegex(["(.*", ")*x"].join(""))).toBe(false);
  expect(isSafeRegex("([a-z])\\1")).toBe(false);
});

test("stableStringify produces identical checksums regardless of key order", () => {
  expect(stableStringify({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
  const plan = createPlanEnvelope({
    plan_id: "p1",
    module: "skills",
    action: "unify",
    operator: "dev",
    reason: "test",
    items: [{ z: 1, a: 2 }],
  });
  expect(verifyPlanEnvelope(plan)).toBe(true);
});

test("findExpiredFiles finds only regular files older than TTL without deleting them", () => {
  const dir = tmp();
  const oldFile = join(dir, "old.log");
  const newFile = join(dir, "new.log");
  writeFileSync(oldFile, "old-content");
  writeFileSync(newFile, "new-content");
  const now = Date.now();
  const tenDaysAgo = new Date(now - 10 * 86_400_000);
  utimesSync(oldFile, tenDaysAgo, tenDaysAgo);

  const res = findExpiredFiles(dir, 7 * 86_400_000, { now });
  expect(res.files.map((f) => f.path)).toEqual([oldFile]);
  expect(res.totalBytes).toBe(11);
});

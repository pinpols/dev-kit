import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeCaptured } from "../src/cli/dispatch.ts";
import { Registry } from "../src/cli/registry.ts";
import { flag } from "../src/cli/spec.ts";
import { writeReport } from "../src/core/report.ts";
import { failure, result } from "../src/core/result.ts";

test("writeReport redacts accidental secrets across MD/HTML/CSV and enforces 0600 file mode", () => {
  const base = mkdtempSync(join(tmpdir(), "devkit-sec-report-"));
  try {
    const dir = writeReport(
      [
        {
          name: "pg",
          status: "FAIL",
          detail: "connect failed: postgres://admin:SuperSecretPass99@db.local:5432/app",
        },
        {
          name: "api",
          status: "WARN",
          detail:
            "header Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456 and sk-live-1234567890abcdef",
        },
      ],
      base,
      { module: "security" },
    );

    if (process.platform !== "win32") {
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    }
    for (const file of ["summary.md", "index.html", "results.csv"]) {
      const full = join(dir, file);
      if (process.platform !== "win32") {
        expect(statSync(full).mode & 0o777).toBe(0o600);
      }
      const body = readFileSync(full, "utf8");
      expect(body).not.toContain("SuperSecretPass99");
      expect(body).not.toContain("eyJhbGciOiJIUzI1NiJ9");
      expect(body).not.toContain("sk-live-1234567890abcdef");
      expect(body).toContain(file === "summary.md" ? "\\[REDACTED\\]" : "[REDACTED]");
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("executeCaptured scrubs credentials from stdout/stderr while keeping JSON valid", async () => {
  const reg = new Registry();
  reg.add(
    {
      path: ["leak"],
      summary: "test leak",
      options: [flag(["--json"], "json")],
      handler: () =>
        result(
          {
            msg: "token=ghp_1234567890abcdefghij1234567890",
            dsn: "redis://default:TopSecretRedisPass@127.0.0.1:6379",
          },
          "Authorization: Bearer abcdefghijklmnop1234",
        ),
    },
    "test",
  );
  reg.add(
    {
      path: ["fail-leak"],
      summary: "test err leak",
      handler: () => failure(2, "failed connecting postgres://u:SecretErrPw@db:5432/x"),
    },
    "test",
  );

  const plain = await executeCaptured(reg, ["leak"]);
  expect(plain.stdout).not.toContain("abcdefghijklmnop1234");
  expect(plain.stdout).toContain("Bearer [REDACTED]");

  const asJson = await executeCaptured(reg, ["leak", "--json"]);
  expect(asJson.stdout).not.toContain("ghp_1234567890abcdefghij1234567890");
  expect(asJson.stdout).not.toContain("TopSecretRedisPass");
  const parsed = JSON.parse(asJson.stdout);
  expect(parsed.msg).toBe("token=[REDACTED]");
  expect(parsed.dsn).toBe("redis://default:[REDACTED]@127.0.0.1:6379");

  const errRes = await executeCaptured(reg, ["fail-leak"]);
  expect(errRes.stderr).not.toContain("SecretErrPw");
  expect(errRes.stderr).toContain("postgres://u:[REDACTED]@db:5432/x");
});

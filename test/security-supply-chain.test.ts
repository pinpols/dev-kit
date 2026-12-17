import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { safeGitEnv } from "../src/adapters/git.ts";
import { isWindows } from "../src/core/platform.ts";
import { projectAudit } from "../src/modules/project/inspect.ts";
import { dotfiles, scanStagedDiffText, stagedSecrets } from "../src/modules/security/inspect.ts";

const dirs: string[] = [];
function tmp(prefix = "devkit-ext2-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("Direction 2: local secrets & supply-chain protection", () => {
  test("scanStagedDiffText flags staged secrets by file:line without leaking raw token", () => {
    const token = "ghp_1234567890abcdefghij1234567890";
    const diff = [
      "diff --git a/config.env b/config.env",
      "--- a/config.env",
      "+++ b/config.env",
      "@@ -1,0 +1,2 @@",
      "+NORMAL_KEY=hello",
      `+GH_TOKEN=${token}`,
    ].join("\n");
    const res = scanStagedDiffText(diff);
    expect(res.addedLines).toBe(2);
    expect(res.findings).toEqual([{ file: "config.env", line: 2, kind: "github-token" }]);
    expect(JSON.stringify(res)).not.toContain(token);
  });

  test("stagedSecrets scans real git staged changes and omits secret values", async () => {
    const repo = tmp("devkit-staged-");
    const env = safeGitEnv();
    Bun.spawnSync(["git", "init", "-q"], { cwd: repo, env });
    const fakeSecret = "sk-proj1234567890abcdefghij9999";
    writeFileSync(join(repo, "app.env"), `API_KEY=${fakeSecret}\n`);
    Bun.spawnSync(["git", "add", "app.env"], { cwd: repo, env });

    const checks = await stagedSecrets({ root: repo });
    expect(checks.some((c) => c.status === "WARN" && c.name === "app.env:1")).toBe(true);
    expect(JSON.stringify(checks)).not.toContain(fakeSecret);
  });

  test("dotfiles detects wide permissions and plaintext tokens without leaking values", async () => {
    const home = tmp("devkit-dot-");
    const token = "sk-ant-abcdef1234567890abcdef1234";
    const npmrc = join(home, ".npmrc");
    writeFileSync(npmrc, `//registry.npmjs.org/:_authToken=${token}\n`);
    if (!isWindows()) chmodSync(npmrc, 0o644);
    mkdirSync(join(home, ".ssh"), { recursive: true });
    if (!isWindows()) chmodSync(join(home, ".ssh"), 0o700);

    const checks = await dotfiles(home);
    const npmRow = checks.find((c) => c.name === ".npmrc");
    expect(npmRow?.status).toBe("WARN");
    expect(npmRow?.detail).toContain("疑似明文凭据");
    expect(JSON.stringify(checks)).not.toContain(token);
  });

  test("projectAudit flags unpinned dependencies and surfaces install lifecycle hooks", () => {
    const dir = tmp("devkit-proj-");
    writeFileSync(join(dir, ".gitignore"), ".env*\n*.pem\n*.key\n");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "demo",
        scripts: { postinstall: "echo hi" },
        dependencies: { evil: "latest", safe: "^1.2.3" },
      }),
    );
    const checks = projectAudit({ root: dir });
    expect(checks.some((c) => c.name === "deps/unpinned" && c.status === "WARN")).toBe(true);
    expect(checks.some((c) => c.name === "deps/hooks" && c.status === "INFO")).toBe(true);
  });

  test("projectAudit flags supply-chain risks in pyproject.toml and pom.xml", () => {
    const dir = tmp("devkit-poly-");
    writeFileSync(join(dir, ".gitignore"), ".env*\n*.pem\n*.key\n");
    writeFileSync(
      join(dir, "pyproject.toml"),
      '[project]\ndependencies = ["requests==*"]\nurl = "http://insecure.example.org/simple"\n',
    );
    writeFileSync(
      join(dir, "pom.xml"),
      "<project><dependencies><dependency><version>LATEST</version></dependency></dependencies></project>\n",
    );
    const checks = projectAudit({ root: dir });
    expect(checks.some((c) => c.name === "pyproject/deps" && c.status === "WARN")).toBe(true);
    expect(checks.some((c) => c.name === "pom/deps" && c.status === "WARN")).toBe(true);
  });
});

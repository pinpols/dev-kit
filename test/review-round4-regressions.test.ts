import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectAgentAuth } from "../src/modules/agent/auth.ts";
import { inspectAgentWorkspaces, isBroadOrConfigDir } from "../src/modules/agent/workspaces.ts";
import { inspectSkillCollisions } from "../src/modules/skills/collisions.ts";

const IS_WIN = process.platform === "win32";
const IS_ROOT = process.getuid?.() === 0;
const tmpDirs: string[] = [];
const chmodRestore: Array<{ path: string; mode: number }> = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const item of chmodRestore.splice(0).reverse()) {
    try {
      chmodSync(item.path, item.mode);
    } catch {}
  }
  for (const d of tmpDirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {}
  }
});

describe("Round-4 regression guards (P1-02, P2-01, P2-02)", () => {
  test("P1-02: malformed JSON/TOML agent configs emit WARN without leaking raw config tokens", () => {
    const home = makeTempDir("devkit-r4-parse-");
    const marker = "MARKER_NOT_A_SECRET_TOKEN_98765";
    writeFileSync(join(home, ".claude.json"), `{ "projects": ${marker} }`);
    mkdirSync(join(home, ".codex"), { recursive: true });
    writeFileSync(join(home, ".codex", "config.toml"), `api_token = ${marker}\n`);

    const checks = inspectAgentWorkspaces({ home });
    const serialized = JSON.stringify(checks);
    expect(checks[0]?.status).toBe("WARN");
    expect(checks.some((c) => c.name === "Claude Code" && c.status === "WARN")).toBe(true);
    expect(checks.some((c) => c.name === "Codex" && c.status === "WARN")).toBe(true);
    expect(serialized).not.toContain(marker);
    // R5-04: never emit JS stack line numbers from workspaces.ts as fake config line numbers.
    expect(serialized).not.toMatch(/行 \d+/);
  });

  test.skipIf(IS_WIN)(
    "R5-03: dangling symlinks, regular files, and symlink loops are flagged as WARN (never active)",
    () => {
      const home = makeTempDir("devkit-r5-ws-");
      const regularFile = join(home, "not-a-dir.txt");
      const danglingLink = join(home, "dangling-project");
      const loopA = join(home, "loop-a");
      const loopB = join(home, "loop-b");
      writeFileSync(regularFile, "hello\n");
      symlinkSync(join(home, "does-not-exist"), danglingLink);
      symlinkSync(loopB, loopA);
      symlinkSync(loopA, loopB);

      writeFileSync(
        join(home, ".claude.json"),
        JSON.stringify({
          projects: {
            [regularFile]: {},
            [danglingLink]: {},
            [loopA]: {},
          },
        }),
      );

      const checks = inspectAgentWorkspaces({ home });
      expect(checks[0]?.status).toBe("WARN");
      expect(checks[0]?.detail).toContain("活跃 0");
      expect(checks.some((c) => c.name === "Claude Code:invalid" && c.status === "WARN")).toBe(
        true,
      );
      expect(checks.some((c) => c.name === "Claude Code:missing" && c.status === "WARN")).toBe(
        true,
      );
      expect(checks.some((c) => c.name === "Claude Code:unreadable" && c.status === "WARN")).toBe(
        true,
      );
    },
  );

  test.skipIf(IS_WIN || IS_ROOT)(
    "P2-01: unreadable skill subdirectory produces WARN instead of silent OK",
    () => {
      const home = makeTempDir("devkit-r4-collisions-");
      const rootA = join(home, "root-a");
      const rootB = join(home, "root-b");
      const skillA = join(rootA, "dup-skill");
      const skillB = join(rootB, "dup-skill");
      mkdirSync(skillA, { recursive: true });
      mkdirSync(skillB, { recursive: true });
      writeFileSync(join(skillA, "SKILL.md"), "# version A\n");
      writeFileSync(join(skillB, "SKILL.md"), "# version B\n");

      chmodSync(skillB, 0o000);
      chmodRestore.push({ path: skillB, mode: 0o755 });

      const checks = inspectSkillCollisions({
        roots: [
          { agent: "AgentA", path: rootA, declared: rootA },
          { agent: "AgentB", path: rootB, declared: rootB },
        ],
      });
      expect(checks[0]?.status).toBe("WARN");
      expect(checks.some((c) => c.name === "unreadable:AgentB" && c.status === "WARN")).toBe(true);
    },
  );

  test.skipIf(IS_WIN || IS_ROOT)(
    "P2-02: unreadable .codex parent dir emits WARN in both agent auth and agent workspaces",
    () => {
      const home = makeTempDir("devkit-r4-perm-");
      const codexDir = join(home, ".codex");
      mkdirSync(codexDir, { recursive: true });
      writeFileSync(join(codexDir, "auth.json"), '{"openai":{"type":"api"}}\n');
      writeFileSync(join(codexDir, "config.toml"), '[projects."/tmp"]\ntrust_level = "trusted"\n');

      chmodSync(codexDir, 0o000);
      chmodRestore.push({ path: codexDir, mode: 0o755 });

      const authChecks = inspectAgentAuth({ home });
      expect(authChecks[0]?.status).toBe("WARN");
      expect(
        authChecks.some((c) => c.name.includes(".codex/auth.json") && c.status === "WARN"),
      ).toBe(true);

      const wsChecks = inspectAgentWorkspaces({ home });
      expect(wsChecks[0]?.status).toBe("WARN");
      expect(wsChecks.some((c) => c.name === "Codex" && c.status === "WARN")).toBe(true);
    },
  );

  test("P2-02: filesystem root, .codex, and .claude are flagged as broad/config directories", () => {
    const home = makeTempDir("devkit-r4-broad-");
    mkdirSync(join(home, ".codex"), { recursive: true });
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(
      join(home, ".claude.json"),
      JSON.stringify({
        projects: {
          "/": {},
          [join(home, ".codex")]: {},
          [join(home, ".claude")]: {},
        },
      }),
    );

    expect(isBroadOrConfigDir("/", home)).toBe(true);
    expect(isBroadOrConfigDir(join(home, ".codex"), home)).toBe(true);
    expect(isBroadOrConfigDir(join(home, ".claude"), home)).toBe(true);

    const checks = inspectAgentWorkspaces({ home });
    const broadChecks = checks.filter((c) => c.name === "Claude Code:broad");
    expect(broadChecks.length).toBe(3);
    expect(checks[0]?.status).toBe("WARN");
  });
});

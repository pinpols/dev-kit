import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeCaptured } from "../src/cli/dispatch.ts";
import { buildRegistry } from "../src/commands/index.ts";
import { Database } from "../src/core/db.ts";
import { inspectAgentAuth } from "../src/modules/agent/auth.ts";
import { inspectAgentWorkspaces } from "../src/modules/agent/workspaces.ts";
import { inspectSkillCollisions } from "../src/modules/skills/collisions.ts";
import { AgentRoot } from "../src/modules/skills/inventory-roots.ts";

let tmp: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "devkit-painpoints-")));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

test("inspectAgentAuth inventories shell and agent credential names without ever leaking secret values", () => {
  const secretValue = "sk-SUPER-SECRET-NEVER-LEAK-9876543210";
  writeFileSync(
    join(tmp, ".zshrc"),
    `# comment\nexport OPENAI_API_KEY="${secretValue}"\nexport GITHUB_PERSONAL_ACCESS_TOKEN="ghp_${secretValue}"\n`,
  );
  mkdirSync(join(tmp, ".local", "share", "opencode"), { recursive: true });
  writeFileSync(
    join(tmp, ".local", "share", "opencode", "auth.json"),
    JSON.stringify({ opencode: { type: "api", key: secretValue } }),
  );
  mkdirSync(join(tmp, ".pi", "agent"), { recursive: true });
  writeFileSync(
    join(tmp, ".pi", "agent", "auth.json"),
    JSON.stringify({ "google-ai-ultra": { type: "oauth", access: secretValue } }),
  );
  mkdirSync(join(tmp, ".dsh"), { recursive: true });
  writeFileSync(join(tmp, ".dsh", ".credentials.yaml"), `token: ${secretValue}\n`);

  const checks = inspectAgentAuth({ home: tmp });
  const serialized = JSON.stringify(checks);
  expect(serialized).not.toContain(secretValue);
  expect(checks[0]?.name).toBe("agent-auth");
  expect(checks[0]?.status).toBe("WARN"); // global OPENAI_API_KEY in .zshrc
  expect(checks.some((c) => c.name === "shell:.zshrc" && c.detail.includes("OPENAI_API_KEY"))).toBe(
    true,
  );
  expect(
    checks.some((c) => c.name.includes("OpenCode") && c.detail.includes("opencode(api)")),
  ).toBe(true);
  expect(
    checks.some((c) => c.name.includes("Pi") && c.detail.includes("google-ai-ultra(oauth)")),
  ).toBe(true);
  expect(checks.some((c) => c.name.includes("DeepSeek") && c.detail.includes("token"))).toBe(true);
});

test("inspectSkillCollisions distinguishes aligned symlinks, duplicate copies, and drifted copies", () => {
  const master = join(tmp, "master");
  const agentA = join(tmp, "agent-a");
  const agentB = join(tmp, "agent-b");
  mkdirSync(join(master, "aligned-skill"), { recursive: true });
  writeFileSync(join(master, "aligned-skill", "SKILL.md"), "# aligned\n");

  mkdirSync(agentA, { recursive: true });
  mkdirSync(agentB, { recursive: true });
  // 1. Aligned via symlinks to the same realpath
  symlinkSync(join(master, "aligned-skill"), join(agentA, "aligned-skill"));
  symlinkSync(join(master, "aligned-skill"), join(agentB, "aligned-skill"));

  // 2. Duplicate identical physical copies
  mkdirSync(join(agentA, "dup-skill"), { recursive: true });
  mkdirSync(join(agentB, "dup-skill"), { recursive: true });
  writeFileSync(join(agentA, "dup-skill", "SKILL.md"), "# identical\n");
  writeFileSync(join(agentB, "dup-skill", "SKILL.md"), "# identical\n");

  // 3. Drifted physical copies
  mkdirSync(join(agentA, "drift-skill"), { recursive: true });
  mkdirSync(join(agentB, "drift-skill"), { recursive: true });
  writeFileSync(join(agentA, "drift-skill", "SKILL.md"), "# version 1\n");
  writeFileSync(join(agentB, "drift-skill", "SKILL.md"), "# version 2\n");

  const checks = inspectSkillCollisions({
    roots: [new AgentRoot("AgentA", agentA, "a"), new AgentRoot("AgentB", agentB, "b")],
  });
  expect(checks[0]?.status).toBe("WARN");
  expect(checks[0]?.detail).toContain("1 个内容漂移");
  expect(checks[0]?.detail).toContain("1 个重复物理副本");
  expect(checks[0]?.detail).toContain("1 个已软链对齐");
  expect(checks.some((c) => c.name === "drift:drift-skill" && c.status === "WARN")).toBe(true);
  expect(checks.some((c) => c.name === "duplicate:dup-skill" && c.status === "WARN")).toBe(true);
  expect(checks.some((c) => c.name.includes("aligned-skill"))).toBe(false);
});

test("inspectAgentWorkspaces flags missing dirs, broad home/config dirs, and duplicates across Agents", () => {
  const activeProj = join(tmp, "my-app");
  const cfgProj = join(tmp, ".config", "opencode");
  const missingProj = join(tmp, "deleted-proj");
  mkdirSync(activeProj, { recursive: true });
  mkdirSync(cfgProj, { recursive: true });

  // Create synthetic OpenCode SQLite DB
  const ocDbPath = join(tmp, ".local", "share", "opencode", "opencode.db");
  const db = new Database(ocDbPath).open();
  db.exec(
    "CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT NOT NULL, time_archived INTEGER);",
  );
  db.exec("CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT NOT NULL);");
  db.run("INSERT INTO project VALUES ('global', '/', NULL)");
  db.run("INSERT INTO project VALUES ('p1', ?, NULL)", [activeProj]);
  db.run("INSERT INTO project VALUES ('p2', ?, NULL)", [missingProj]);
  db.run("INSERT INTO project VALUES ('p3', ?, 12345)", [missingProj]);
  db.run("INSERT INTO project VALUES ('p4', ?, NULL)", [tmp]);
  db.run("INSERT INTO project VALUES ('p5', ?, NULL)", [cfgProj]);
  db.close();

  // Synthetic Claude Code & Codex configs
  writeFileSync(
    join(tmp, ".claude.json"),
    JSON.stringify({ projects: { [activeProj]: {}, [missingProj]: {} } }),
  );
  mkdirSync(join(tmp, ".codex"), { recursive: true });
  writeFileSync(
    join(tmp, ".codex", "config.toml"),
    `[projects."${activeProj}"]\ntrust_level = "trusted"\n`,
  );

  const checks = inspectAgentWorkspaces({ home: tmp });
  expect(checks[0]?.name).toBe("agent-workspaces");
  expect(checks[0]?.status).toBe("WARN");
  expect(
    checks.some((c) => c.name === "OpenCode:missing" && c.detail.includes("deleted-proj")),
  ).toBe(true);
  expect(checks.some((c) => c.name === "OpenCode:duplicate")).toBe(true);
  expect(checks.some((c) => c.name === "OpenCode:broad" && c.detail.includes(tmp))).toBe(true);
  expect(checks.some((c) => c.name === "Claude Code:missing")).toBe(true);
});

test("CLI dispatch supports agent auth, agent workspaces, and skills collisions with --json", async () => {
  const reg = buildRegistry();
  for (const argv of [
    ["agent", "auth", "--json"],
    ["agent", "workspaces", "--json"],
    ["skills", "collisions", "--extra", tmp, "--json"],
  ]) {
    const res = await executeCaptured(reg, argv);
    expect([0, 1]).toContain(res.code);
    const parsed = JSON.parse(res.stdout);
    expect(Array.isArray(parsed.checks)).toBe(true);
  }
});

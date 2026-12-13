import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverAgentRules } from "../src/adapters/agent-rules.ts";
import { formatBytes, parseDuSkBytes } from "../src/adapters/disk.ts";
import { discoverGitRepos } from "../src/adapters/git.ts";
import { discoverMcpServers, extractMcpServers } from "../src/adapters/mcp.ts";
import { parseLsofListen } from "../src/adapters/ports.ts";
import { scanDirectoryForSecrets } from "../src/adapters/secrets.ts";
import { run } from "../src/core/runner.ts";
import { overview } from "../src/modules/git/inspect.ts";
import { parseJavaMajor, parsePomJavaVersion } from "../src/modules/java/inspect.ts";
import { parseDockerPs } from "../src/modules/mac/inspect.ts";

const tmps: string[] = [];
const tmp = (): string => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "devkit-devmod-")));
  tmps.push(d);
  return d;
};
afterAll(() => {
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

test("parseLsofListen extracts ports, PIDs, commands and detects wildcard exposure", () => {
  const sample = [
    "COMMAND     PID   USER   FD   TYPE DEVICE SIZE/OFF NODE NAME",
    "java      12345   dev   42u  IPv6  0x123      0t0  TCP *:8080 (LISTEN)",
    "postgres  23456   dev    8u  IPv4  0x456      0t0  TCP 127.0.0.1:5432 (LISTEN)",
    "node      34567   dev   11u  IPv6  0x789      0t0  TCP [::1]:3000 (LISTEN)",
  ].join("\n");

  const parsed = parseLsofListen(sample);
  expect(parsed).toEqual([
    {
      port: 3000,
      pid: 34567,
      command: "node",
      bind: "[::1]",
      exposed: false,
      serviceHint: "Web/Node",
    },
    {
      port: 5432,
      pid: 23456,
      command: "postgres",
      bind: "127.0.0.1",
      exposed: false,
      serviceHint: "PostgreSQL",
    },
    {
      port: 8080,
      pid: 12345,
      command: "java",
      bind: "*",
      exposed: true,
      serviceHint: "Spring/HTTP",
    },
  ]);
});

test("extractMcpServers & discoverMcpServers audit stdio/http MCPs without leaking secret values", () => {
  const home = tmp();
  mkdirSync(join(home, ".cursor"), { recursive: true });
  mkdirSync(join(home, ".codex"), { recursive: true });

  writeFileSync(
    join(home, ".cursor", "mcp.json"),
    JSON.stringify({
      mcpServers: {
        context7: {
          command: "npx",
          args: ["-y", "@upstash/context7-mcp"],
          env: { CONTEXT7_API_KEY: "sk-super-secret-value-1234567890", SAFE_ENV: "$MY_TOKEN" },
        },
        broken: { command: "/nonexistent/mcp-bin" },
        remote: { url: "https://mcp.example.com/sse?token=secret123" },
      },
    }),
  );
  writeFileSync(join(home, ".codex", "config.toml"), `[mcp_servers.context7]\ncommand = "npx"\n`);

  const found = discoverMcpServers(home, { checkCommand: (c) => c === "npx" });
  expect(found.length).toBe(4);

  const c7Cursor = found.find((e) => e.agent === "Cursor" && e.name === "context7")!;
  expect(c7Cursor.commandAvailable).toBe(true);
  expect(c7Cursor.hardcodedSecretKeys).toEqual(["CONTEXT7_API_KEY"]);
  // Secret VALUE must never appear anywhere in the returned entry
  expect(JSON.stringify(found)).not.toContain("sk-super-secret-value");
  expect(JSON.stringify(found)).not.toContain("secret123");

  const broken = found.find((e) => e.name === "broken")!;
  expect(broken.commandAvailable).toBe(false);

  const remote = found.find((e) => e.name === "remote")!;
  expect(remote.transport).toBe("http");
  expect(remote.target).toBe("https://mcp.example.com/sse");

  // Direct extract handles array commands (OpenCode format)
  const arr = extractMcpServers(
    "OpenCode",
    "/tmp/opencode.json",
    { mcp: { demo: { command: ["bun", "run", "server.ts"] } } },
    { checkCommand: () => true },
  );
  expect(arr[0]?.target).toBe("bun");
});

test("discoverGitRepos and git overview detect clean vs dirty repos", async () => {
  const workspace = tmp();
  const repoA = join(workspace, "repo-clean");
  const repoB = join(workspace, "repo-dirty");
  const gitEnv = {
    PATH: "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin",
    GIT_AUTHOR_NAME: "DevKit",
    GIT_AUTHOR_EMAIL: "dev@local",
    GIT_COMMITTER_NAME: "DevKit",
    GIT_COMMITTER_EMAIL: "dev@local",
  };
  for (const r of [repoA, repoB]) {
    await run(["git", "init", "-b", "main", r], { env: gitEnv });
    writeFileSync(join(r, "README.md"), "# demo\n");
    await run(["git", "-C", r, "add", "README.md"], { env: gitEnv });
    await run(["git", "-C", r, "commit", "-m", "init"], { env: gitEnv });
  }
  writeFileSync(join(repoB, "untracked.txt"), "wip\n");

  expect(discoverGitRepos(workspace)).toEqual([repoA, repoB]);

  const rows = await overview({ root: workspace });
  expect(rows.length).toBe(2);
  expect(rows.find((r) => r.name === "repo-clean")?.status).toBe("OK");
  const dirtyRow = rows.find((r) => r.name === "repo-dirty");
  expect(dirtyRow?.status).toBe("WARN");
  expect(dirtyRow?.detail).toContain("未提交 1");
});

test("discoverAgentRules audits instructions, hooks and risky permission modes", () => {
  const home = tmp();
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(join(home, ".claude", "CLAUDE.md"), "# rules\n");
  writeFileSync(
    join(home, ".claude", "settings.json"),
    JSON.stringify({
      hooks: { PreToolUse: [] },
      permissions: { defaultMode: "bypassPermissions", allow: ["Bash(*)"] },
    }),
  );
  writeFileSync(
    join(home, ".codex", "config.toml"),
    `approval_policy = "never"\nsandbox_mode = "danger-full-access"\n`,
  );

  const found = discoverAgentRules(home);
  expect(found.some((f) => f.agent === "Claude Code" && f.kind === "instructions")).toBe(true);
  expect(found.find((f) => f.agent === "Claude Code" && f.kind === "policy")?.risk).toBe("WARN");
  expect(found.find((f) => f.agent === "Codex" && f.kind === "policy")?.risk).toBe("WARN");
});

test("disk helpers, java version parsers, docker ps parser and secret scanner work accurately", () => {
  expect(parseDuSkBytes("2048\t/tmp/cache\n")).toBe(2048 * 1024);
  expect(formatBytes(2.5 * 1024 ** 3)).toBe("2.50 GB");

  expect(parseJavaMajor('openjdk version "21.0.4" 2024-07-16')).toBe(21);
  expect(parseJavaMajor('java version "1.8.0_401"')).toBe(8);
  expect(parsePomJavaVersion("<properties><java.version>17</java.version></properties>")).toBe(17);

  const dockerChecks = parseDockerPs(
    [
      "pg-main\tpostgres:16\tUp 3 days\t0.0.0.0:15432->5432/tcp",
      "valkey-dev\tvalkey/valkey:8\tUp 2 hours\t0.0.0.0:16379->6379/tcp",
      "kafka-local\tbitnami/kafka:3.8\tExited (0) 1 day ago\t",
      "minio-dev\tminio/minio:latest\tUp 1 hour (unhealthy)\t0.0.0.0:9000->9000/tcp",
    ].join("\n"),
  );
  expect(dockerChecks.find((c) => c.name === "pg-main")?.status).toBe("OK");
  expect(dockerChecks.find((c) => c.name === "pg-main")?.detail).toContain("[PostgreSQL]");
  expect(dockerChecks.find((c) => c.name === "valkey-dev")?.detail).toContain("[Valkey/Redis]");
  expect(dockerChecks.find((c) => c.name === "kafka-local")?.status).toBe("WARN");
  expect(dockerChecks.find((c) => c.name === "kafka-local")?.detail).toContain("[Kafka]");
  expect(dockerChecks[0]).toMatchObject({ name: "minio-dev", status: "ERROR" });
  expect(dockerChecks[0]?.detail).toContain("[MinIO]");

  const dir = tmp();
  writeFileSync(
    join(dir, "leak.env"),
    "OPENAI_API_KEY=sk-1234567890abcdefghij1234\nDB=postgres://admin:secretpass123@localhost:5432/app\n",
  );
  writeFileSync(join(dir, "clean.txt"), "hello world\n");
  const scanned = scanDirectoryForSecrets(dir);
  expect(scanned.filesScanned).toBe(2);
  expect(scanned.findings.length).toBe(2);
  expect(JSON.stringify(scanned.findings)).not.toContain("1234567890abcdefghij1234");
  expect(JSON.stringify(scanned.findings)).not.toContain("secretpass123");
});

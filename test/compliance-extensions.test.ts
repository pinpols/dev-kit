import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeCaptured } from "../src/cli/dispatch.ts";
import { buildRegistry } from "../src/commands/index.ts";
import { evaluatePolicy, parsePolicyFile } from "../src/modules/security/policy-eval.ts";

const dirs: string[] = [];
function tmp(prefix = "devkit-ext4-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("Direction 4: declarative policy baseline & diagnostic bundle", () => {
  test("evaluatePolicy enforces forbidden exposed ports and unpinned/secret MCP rules", async () => {
    const home = tmp("devkit-pol-");
    mkdirSync(join(home, ".cursor"), { recursive: true });
    writeFileSync(
      join(home, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          bad: {
            command: "npx",
            args: ["-y", "some-mcp-pkg"],
            env: { OPENAI_API_KEY: "sk-1234567890abcdefghij1234" },
          },
        },
      }),
    );

    const policyPath = join(home, "policy.toml");
    writeFileSync(
      policyPath,
      [
        "[security]",
        "forbid_exposed_ports = [5432, 6379]",
        "",
        "[agent]",
        "forbid_unpinned_mcp = true",
        "forbid_hardcoded_mcp_secrets = true",
        "forbid_risky_rules = true",
      ].join("\n"),
    );

    const cfg = parsePolicyFile(policyPath);
    const checks = await evaluatePolicy(cfg, {
      home,
      ports: [
        {
          command: "postgres",
          pid: 123,
          bind: "0.0.0.0",
          port: 5432,
          exposed: true,
          serviceHint: "PostgreSQL",
        },
      ],
    });
    expect(checks.find((c) => c.name === "policy/ports")?.status).toBe("ERROR");
    expect(checks.find((c) => c.name === "policy/mcp-pinned")?.status).toBe("ERROR");
    expect(checks.find((c) => c.name === "policy/mcp-secrets")?.status).toBe("ERROR");
    expect(checks.find((c) => c.name === "policy/agent-rules")?.status).toBe("OK");
  });

  test("CLI doctor --policy fails closed with exit 3 on violation and --bundle aggregates checks", async () => {
    const home = tmp("devkit-bundle-");
    const policyPath = join(home, "policy.toml");
    writeFileSync(policyPath, "[agent]\nforbid_unpinned_mcp = true\n");
    mkdirSync(join(home, ".cursor"), { recursive: true });
    writeFileSync(
      join(home, ".cursor", "mcp.json"),
      JSON.stringify({ mcpServers: { bad: { command: "uvx", args: ["mcp-git"] } } }),
    );

    const prevHome = process.env.HOME;
    process.env.HOME = home;
    try {
      const reg = buildRegistry();
      const polRes = await executeCaptured(reg, ["doctor", "--policy", policyPath, "--json"]);
      expect(polRes.code).toBe(3);
      const polJson = JSON.parse(polRes.stdout) as {
        checks: Array<{ name: string; status: string }>;
      };
      expect(
        polJson.checks.some((c) => c.name === "policy/mcp-pinned" && c.status === "ERROR"),
      ).toBe(true);

      const bundleRes = await executeCaptured(reg, ["doctor", "--bundle", "--json"]);
      const bundleJson = JSON.parse(bundleRes.stdout) as {
        checks: Array<{ name: string; status: string }>;
      };
      expect(bundleJson.checks.some((c) => c.name.startsWith("security/"))).toBe(true);
      expect(bundleJson.checks.some((c) => c.name.startsWith("mcp/"))).toBe(true);

      // Compliant policy returns exit 0 regardless of missing optional tools on PATH
      const cleanPolicy = join(home, "clean-policy.toml");
      writeFileSync(cleanPolicy, "[agent]\nforbid_risky_rules = true\n");
      const okPol = await executeCaptured(reg, ["doctor", "--policy", cleanPolicy, "--json"]);
      expect(okPol.code).toBe(0);

      // agent drift --snapshot exports valid JSON usable by --baseline
      const snapRes = await executeCaptured(reg, ["agent", "drift", "--snapshot"]);
      expect(snapRes.code).toBe(0);
      const snapFile = join(home, "snap.json");
      writeFileSync(snapFile, snapRes.stdout);
      const driftRes = await executeCaptured(reg, [
        "agent",
        "drift",
        "--baseline",
        snapFile,
        "--json",
      ]);
      expect(driftRes.code).toBe(0);
    } finally {
      process.env.HOME = prevHome;
    }
  }, 15_000);
});

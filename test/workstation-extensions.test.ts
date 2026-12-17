import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeCaptured } from "../src/cli/dispatch.ts";
import { buildRegistry } from "../src/commands/index.ts";
import { cleanCaches, previewCleanCaches } from "../src/modules/mac/clean.ts";
import { inspectRuntimes } from "../src/modules/package/runtimes.ts";
import { ports } from "../src/modules/security/inspect.ts";

const dirs: string[] = [];
function tmp(prefix = "devkit-ext3-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("Direction 3: workstation diagnostics & conservative cleanup", () => {
  test("ports({ port }) returns OK when unused port is queried", async () => {
    const checks = await ports({ port: 59997 });
    expect(checks.length).toBe(1);
    expect(["OK", "SKIP"]).toContain(String(checks[0]?.status));
  });

  test("cleanCaches removes allowlisted cache dir, skips symlinks, and requires --yes in CLI", async () => {
    const home = tmp("devkit-clean-");
    const bunCache = join(home, ".bun", "install", "cache");
    mkdirSync(bunCache, { recursive: true });
    writeFileSync(join(bunCache, "pkg.tgz"), "x".repeat(2048));

    // Symlinked npm cache must be skipped (not followed or deleted)
    const outside = tmp("devkit-outside-");
    writeFileSync(join(outside, "keep.txt"), "important");
    mkdirSync(join(home, ".npm"), { recursive: true });
    symlinkSync(outside, join(home, ".npm", "_cacache"));

    // CLI without --yes is rejected
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    try {
      const denied = await executeCaptured(buildRegistry(), ["mac", "clean", "--target", "bun"], {
        signal: new AbortController().signal,
        confirm: async () => true,
      });
      expect(denied.code).toBe(2);
      expect(existsSync(bunCache)).toBe(true);
    } finally {
      process.env.HOME = prevHome;
    }

    // Read-only preview reports reclaimable bytes without deleting anything
    const preview = previewCleanCaches("bun", { home });
    expect(preview.some((c) => c.name === "bun" && c.detail.includes("预计可释放"))).toBe(true);
    expect(existsSync(bunCache)).toBe(true);

    // Direct cleanCaches on bun -> removes cache
    const resBun = cleanCaches("bun", { home });
    expect(resBun[0]?.status).toBe("OK");
    expect(resBun[0]?.detail).toContain("已释放");
    expect(existsSync(bunCache)).toBe(false);

    // Direct cleanCaches on npm -> refuses symlink and preserves outside target
    const resNpm = cleanCaches("npm", { home });
    expect(resNpm[0]?.status).toBe("WARN");
    expect(existsSync(join(outside, "keep.txt"))).toBe(true);
  });

  test("inspectRuntimes reports bun and skips missing runtimes without crashing", async () => {
    const checks = await inspectRuntimes();
    const bun = checks.find((c) => c.name === "bun");
    expect(bun).toBeDefined();
    expect(["OK", "WARN"]).toContain(String(bun?.status));
  });
});

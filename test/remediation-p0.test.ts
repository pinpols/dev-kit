import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanDirectoryForSecrets } from "../src/adapters/secrets.ts";
import { executeCaptured } from "../src/cli/dispatch.ts";
import { buildRegistry } from "../src/commands/index.ts";
import { secrets } from "../src/modules/security/inspect.ts";
import { runUnify } from "../src/modules/skills/unify.ts";
import { windows } from "./helpers/platform.ts";

const registry = buildRegistry();
function runCmd(argv: string[], confirm?: (op: string) => boolean | Promise<boolean>) {
  return executeCaptured(registry, argv, {
    signal: new AbortController().signal,
    confirm,
  });
}

const dirs: string[] = [];
function tmp(prefix = "devkit-p0-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

function sha256File(p: string): string {
  return createHash("sha256").update(readFileSync(p)).digest("hex");
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("P0-01: security secrets must never leak adjacent secret on the same line", () => {
  test("direct adapter, check, CLI text/json, and MD/HTML/CSV reports omit raw line preview while keeping file:line", async () => {
    const dir = tmp();
    const outDir = tmp();
    const markerA = "AlphaAdjacentPass_9911_ZZ";
    const markerB = "BetaTokenSecret_8822_YY12345";
    writeFileSync(join(dir, "combo.env"), `APP_PASSWORD=${markerA} OPENAI_API_KEY=sk-${markerB}\n`);

    // 1. Direct adapter
    const scanned = scanDirectoryForSecrets(dir);
    expect(scanned.findings.length).toBe(1);
    expect(scanned.findings[0]?.file).toBe("combo.env");
    expect(scanned.findings[0]?.line).toBe(1);
    expect(scanned.findings[0]?.kind).toBe("api-key");
    expect(JSON.stringify(scanned)).not.toContain(markerA);
    expect(JSON.stringify(scanned)).not.toContain(markerB);

    // 2. Module check (used by workbench & doctor/security)
    const checks = secrets({ root: dir });
    expect(checks[0]?.name).toBe("combo.env:1");
    expect(JSON.stringify(checks)).not.toContain(markerA);
    expect(JSON.stringify(checks)).not.toContain(markerB);

    // 3. Direct CLI JSON
    const jsonRes = await runCmd(["security", "secrets", "--root", dir, "--json"]);
    expect(jsonRes.code).toBe(1);
    expect(jsonRes.stdout).toContain("combo.env:1");
    expect(jsonRes.stdout).not.toContain(markerA);
    expect(jsonRes.stdout).not.toContain(markerB);

    // 4. Direct CLI text + MD/HTML/CSV reports
    const repRes = await runCmd([
      "security",
      "secrets",
      "--root",
      dir,
      "--report",
      "--output-dir",
      outDir,
    ]);
    expect(repRes.code).toBe(1);
    expect(repRes.stdout).toContain("combo.env:1");
    expect(repRes.stdout).not.toContain(markerA);
    expect(repRes.stdout).not.toContain(markerB);

    const collectFiles = (root: string): string[] => {
      const acc: string[] = [];
      for (const name of readdirSync(root, { withFileTypes: true })) {
        const full = join(root, name.name);
        if (name.isDirectory()) acc.push(...collectFiles(full));
        else acc.push(full);
      }
      return acc;
    };
    const files = collectFiles(outDir);
    expect(files.some((f) => f.endsWith(".md"))).toBe(true);
    expect(files.some((f) => f.endsWith(".html"))).toBe(true);
    expect(files.some((f) => f.endsWith(".csv"))).toBe(true);
    for (const f of files) {
      const content = readFileSync(f, "utf8");
      expect(content).toContain("combo.env:1");
      expect(content).not.toContain(markerA);
      expect(content).not.toContain(markerB);
    }
  });
});

// scripts/uninstall.sh is the POSIX installer; Windows installs via
// scripts/bootstrap.ps1, which is not part of this suite.
describe.skipIf(windows)(
  "P0-02: scripts/uninstall.sh --restore must refuse overwriting unowned target",
  () => {
    const script = join(import.meta.dir, "..", "scripts", "uninstall.sh");

    function runUninstall(args: string[]) {
      const proc = Bun.spawnSync(["bash", script, ...args], {
        stdout: "pipe",
        stderr: "pipe",
      });
      return {
        exitCode: proc.exitCode,
        stdout: proc.stdout.toString(),
        stderr: proc.stderr.toString(),
      };
    }

    test("refuses overwrite on manifest checksum mismatch and preserves target, manifest, and backup hashes", () => {
      const prefix = tmp();
      const target = join(prefix, "devctl");
      const manifest = join(prefix, ".devkit-manifest");
      const backup = join(prefix, "devctl.bak.20261214-010000");

      writeFileSync(target, "#!/bin/sh\necho modified-entry\n");
      writeFileSync(backup, "#!/bin/sh\necho old-backup\n");
      writeFileSync(manifest, `${"0".repeat(64)}  ${target}\n`);

      const targetHash = sha256File(target);
      const manifestHash = sha256File(manifest);
      const backupHash = sha256File(backup);

      const dry = runUninstall(["--prefix", prefix, "--restore", "--dry-run"]);
      expect(dry.exitCode).not.toBe(0);
      expect(sha256File(target)).toBe(targetHash);
      expect(sha256File(manifest)).toBe(manifestHash);
      expect(sha256File(backup)).toBe(backupHash);

      const real = runUninstall(["--prefix", prefix, "--restore"]);
      expect(real.exitCode).not.toBe(0);
      expect(existsSync(target)).toBe(true);
      expect(existsSync(manifest)).toBe(true);
      expect(existsSync(backup)).toBe(true);
      expect(sha256File(target)).toBe(targetHash);
      expect(sha256File(manifest)).toBe(manifestHash);
      expect(sha256File(backup)).toBe(backupHash);
    });

    test("refuses overwrite when manifest is missing and target exists", () => {
      const prefix = tmp();
      const target = join(prefix, "devctl");
      const backup = join(prefix, "devctl.bak.20261214-010000");
      writeFileSync(target, "#!/bin/sh\necho third-party\n");
      writeFileSync(backup, "#!/bin/sh\necho old-backup\n");
      const targetHash = sha256File(target);
      const backupHash = sha256File(backup);

      const res = runUninstall(["--prefix", prefix, "--restore"]);
      expect(res.exitCode).not.toBe(0);
      expect(sha256File(target)).toBe(targetHash);
      expect(sha256File(backup)).toBe(backupHash);
    });

    test("fails cleanly when --restore is requested without any backup", () => {
      const prefix = tmp();
      const target = join(prefix, "devctl");
      const manifest = join(prefix, ".devkit-manifest");
      writeFileSync(target, "#!/bin/sh\necho installed\n");
      writeFileSync(manifest, `${sha256File(target)}  ${target}\n`);
      const targetHash = sha256File(target);

      const res = runUninstall(["--prefix", prefix, "--restore"]);
      expect(res.exitCode).not.toBe(0);
      expect(existsSync(target)).toBe(true);
      expect(sha256File(target)).toBe(targetHash);
      expect(existsSync(manifest)).toBe(true);
    });

    test("normal restore works in dry-run and real mode when manifest proves ownership", () => {
      const prefix = tmp();
      const target = join(prefix, "devctl");
      const manifest = join(prefix, ".devkit-manifest");
      const backup = join(prefix, "devctl.bak.20261214-010000");
      writeFileSync(target, "#!/bin/sh\necho current-devkit\n");
      writeFileSync(backup, "#!/bin/sh\necho previous-tool\n");
      writeFileSync(manifest, `${sha256File(target)}  ${target}\n`);
      const targetHash = sha256File(target);
      const backupHash = sha256File(backup);

      const dry = runUninstall(["--prefix", prefix, "--restore", "--dry-run"]);
      expect(dry.exitCode).toBe(0);
      expect(sha256File(target)).toBe(targetHash);
      expect(existsSync(backup)).toBe(true);
      expect(existsSync(manifest)).toBe(true);

      const real = runUninstall(["--prefix", prefix, "--restore"]);
      expect(real.exitCode).toBe(0);
      expect(sha256File(target)).toBe(backupHash);
      expect(existsSync(backup)).toBe(false);
      expect(existsSync(manifest)).toBe(false);
    });
  },
);

describe("P0-03: skills unify apply validates backup, default candidates, and symlink escapes", () => {
  test("blocks --backup-dir inside ~/.ssh before confirmation and creates no directory", async () => {
    const home = tmp("devkit-home-");
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    try {
      const master = join(home, "master");
      const sshDir = join(home, ".ssh");
      const badBackup = join(sshDir, "unify-bak");
      mkdirSync(master, { recursive: true });
      mkdirSync(sshDir, { recursive: true });

      let confirmCalled = false;
      const res = await runCmd(
        ["skills", "unify", "apply", "--master", master, "--backup-dir", badBackup, "--yes"],
        async () => {
          confirmCalled = true;
          return true;
        },
      );
      expect(res.code).toBe(2);
      expect(confirmCalled).toBe(false);
      expect(existsSync(badBackup)).toBe(false);
    } finally {
      process.env.HOME = prevHome;
    }
  });

  test("blocks symlink (existing and dangling) pointing into ~/.ssh", async () => {
    const home = tmp("devkit-home-");
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    try {
      const master = join(home, "master");
      const sshDir = join(home, ".ssh");
      const danglingLink = join(home, "bak-link");
      mkdirSync(master, { recursive: true });
      mkdirSync(sshDir, { recursive: true });
      symlinkSync(join(sshDir, "not-yet-created"), danglingLink);

      let confirmCalled = false;
      const res = await runCmd(
        ["skills", "unify", "apply", "--master", master, "--backup-dir", danglingLink, "--yes"],
        async () => {
          confirmCalled = true;
          return true;
        },
      );
      expect(res.code).toBe(2);
      expect(confirmCalled).toBe(false);
      expect(existsSync(join(sshDir, "not-yet-created"))).toBe(false);

      // Direct runUnify call must also reject before mkdir
      await expect(
        runUnify({ apply: true, master, backupBase: danglingLink, home }),
      ).rejects.toThrow();
      expect(existsSync(join(sshDir, "not-yet-created"))).toBe(false);
    } finally {
      process.env.HOME = prevHome;
    }
  });

  test("blocks default candidate root symlinked into ~/.ssh and allows safe paths", async () => {
    const home = tmp("devkit-home-");
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    try {
      const master = join(home, "master");
      const sshDir = join(home, ".ssh");
      const safeBackup = join(home, "safe-bak");
      mkdirSync(master, { recursive: true });
      mkdirSync(sshDir, { recursive: true });
      mkdirSync(join(home, ".claude"), { recursive: true });
      symlinkSync(sshDir, join(home, ".claude", "skills"));

      const bad = await runCmd(
        ["skills", "unify", "apply", "--master", master, "--backup-dir", safeBackup, "--yes"],
        async () => true,
      );
      expect(bad.code).toBe(2);
      expect(existsSync(safeBackup)).toBe(false);

      // Remove the malicious symlink -> safe path works
      rmSync(join(home, ".claude", "skills"));
      const ok = await runCmd(
        ["skills", "unify", "apply", "--master", master, "--backup-dir", safeBackup, "--yes"],
        async () => true,
      );
      expect(ok.code).toBe(0);
    } finally {
      process.env.HOME = prevHome;
    }
  });
});

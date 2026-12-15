import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { executeCaptured } from "../src/cli/dispatch.ts";
import { buildRegistry } from "../src/commands/index.ts";
import { runUnify } from "../src/modules/skills/unify.ts";
import { windows } from "./helpers/platform.ts";

const dirs: string[] = [];
const chmodRestore: string[] = [];
const origCwd = process.cwd();

function tmp(prefix = "devkit-p1-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterEach(() => {
  process.chdir(origCwd);
  while (chmodRestore.length) {
    try {
      chmodSync(chmodRestore.pop()!, 0o700);
    } catch {}
  }
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("P1-01: skills unify must create canonical absolute symlinks and verify readability", () => {
  test("relative --master and --extra produce readable absolute symlink even after chdir", async () => {
    const work = tmp("devkit-rel-");
    const other = tmp("devkit-other-");
    const home = tmp("devkit-home-");
    const masterDemo = join(work, "master", "demo");
    const extraDemo = join(work, "extra", "demo");
    mkdirSync(masterDemo, { recursive: true });
    mkdirSync(extraDemo, { recursive: true });
    const body = "---\nname: demo\n---\n# Demo Skill\n";
    writeFileSync(join(masterDemo, "SKILL.md"), body);
    writeFileSync(join(extraDemo, "SKILL.md"), body);

    process.chdir(work);
    const res = await runUnify({
      apply: true,
      master: "master",
      extra: ["extra"],
      roots: [],
      backupBase: join(work, "backups"),
      home,
      checkXattr: false,
    });
    expect(res.exitCode).toBe(0);
    expect(res.counts.OK).toBe(1);

    // Must be an absolute symlink pointing to canonical master/demo
    expect(lstatSync(extraDemo).isSymbolicLink()).toBe(true);
    const rawTarget = readlinkSync(extraDemo);
    expect(isAbsolute(rawTarget)).toBe(true);
    expect(realpathSync(extraDemo)).toBe(realpathSync(masterDemo));

    // Change working directory and verify SKILL.md is still readable with exact content
    process.chdir(other);
    expect(existsSync(join(extraDemo, "SKILL.md"))).toBe(true);
    expect(readFileSync(join(extraDemo, "SKILL.md"), "utf8")).toBe(body);
  });
});

describe("P1-02: aborting skills unify apply stops cleanly without mutating after return", () => {
  test("abort at end of confirm callback returns 130 and leaves original directory untouched", async () => {
    const home = tmp("devkit-abort-home-");
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    try {
      const masterDemo = join(home, "master", "demo");
      const extraDemo = join(home, "extra", "demo");
      mkdirSync(masterDemo, { recursive: true });
      mkdirSync(extraDemo, { recursive: true });
      const body = "---\nname: demo\n---\n# Demo\n";
      writeFileSync(join(masterDemo, "SKILL.md"), body);
      writeFileSync(join(extraDemo, "SKILL.md"), body);

      const ac = new AbortController();
      const res = await executeCaptured(
        buildRegistry(),
        [
          "skills",
          "unify",
          "apply",
          "--master",
          join(home, "master"),
          "--extra",
          join(home, "extra"),
          "--backup-dir",
          join(home, "bak"),
          "--yes",
        ],
        {
          signal: ac.signal,
          confirm: async () => {
            ac.abort();
            return true;
          },
        },
      );
      expect(res.code).toBe(130);
      expect(lstatSync(extraDemo).isDirectory()).toBe(true);
      expect(lstatSync(extraDemo).isSymbolicLink()).toBe(false);

      // Even after waiting, no background mutation may occur
      await Bun.sleep(100);
      expect(lstatSync(extraDemo).isDirectory()).toBe(true);
      expect(lstatSync(extraDemo).isSymbolicLink()).toBe(false);
    } finally {
      process.env.HOME = prevHome;
    }
  });

  test("abort during signature, after move (rollback), and between items leaves deterministic state", async () => {
    const makePair = () => {
      const root = tmp("devkit-step-");
      const home = join(root, "home");
      mkdirSync(home, { recursive: true });
      for (const name of ["alpha", "beta"]) {
        mkdirSync(join(root, "master", name), { recursive: true });
        mkdirSync(join(root, "extra", name), { recursive: true });
        writeFileSync(join(root, "master", name, "SKILL.md"), `# ${name}\n`);
        writeFileSync(join(root, "extra", name, "SKILL.md"), `# ${name}\n`);
      }
      return { root, home };
    };

    // 1. Abort before signature
    {
      const { root, home } = makePair();
      const ac = new AbortController();
      const res = await runUnify({
        apply: true,
        master: join(root, "master"),
        roots: [join(root, "extra")],
        backupBase: join(root, "bak"),
        home,
        checkXattr: false,
        signal: ac.signal,
        onStep: (phase) => {
          if (phase === "before-signature") ac.abort();
        },
      });
      expect(res.exitCode).toBe(130);
      expect(res.aborted).toBe(true);
      expect(lstatSync(join(root, "extra", "alpha")).isDirectory()).toBe(true);
      expect(lstatSync(join(root, "extra", "beta")).isDirectory()).toBe(true);
    }

    // 2. Abort right after move -> must roll back original directory before returning
    {
      const { root, home } = makePair();
      const ac = new AbortController();
      const res = await runUnify({
        apply: true,
        master: join(root, "master"),
        roots: [join(root, "extra")],
        backupBase: join(root, "bak"),
        home,
        checkXattr: false,
        signal: ac.signal,
        onStep: (phase) => {
          if (phase === "after-move") ac.abort();
        },
      });
      expect(res.exitCode).toBe(130);
      expect(res.aborted).toBe(true);
      expect(lstatSync(join(root, "extra", "alpha")).isDirectory()).toBe(true);
      expect(lstatSync(join(root, "extra", "alpha")).isSymbolicLink()).toBe(false);
      expect(lstatSync(join(root, "extra", "beta")).isDirectory()).toBe(true);
    }

    // 3. Abort between items -> alpha completed, beta untouched & listed in unexecuted
    {
      const { root, home } = makePair();
      const ac = new AbortController();
      const res = await runUnify({
        apply: true,
        master: join(root, "master"),
        roots: [join(root, "extra")],
        backupBase: join(root, "bak"),
        home,
        checkXattr: false,
        signal: ac.signal,
        onStep: (phase) => {
          if (phase === "after-item") ac.abort();
        },
      });
      expect(res.exitCode).toBe(130);
      expect(res.aborted).toBe(true);
      expect(lstatSync(join(root, "extra", "alpha")).isSymbolicLink()).toBe(true);
      expect(lstatSync(join(root, "extra", "beta")).isDirectory()).toBe(true);
      expect(lstatSync(join(root, "extra", "beta")).isSymbolicLink()).toBe(false);
      expect(res.completed?.length).toBe(1);
      expect(res.unexecuted?.length).toBe(1);
    }
  });
});

describe("P1-03: security secrets distinguishes root errors, empty dirs, partial/limit scans, and clean scans", () => {
  const registry = buildRegistry();
  const runCmd = (argv: string[]) =>
    executeCaptured(registry, argv, { signal: new AbortController().signal });

  test("nonexistent --root returns ERROR / exit code 3 in text and JSON", async () => {
    const missing = join(tmpdir(), `devkit-definitely-missing-${Date.now()}`);
    const jsonRes = await runCmd(["security", "secrets", "--root", missing, "--json"]);
    expect(jsonRes.code).toBe(3);
    const data = JSON.parse(jsonRes.stdout);
    expect(data.checks[0]?.status).toBe("ERROR");

    const textRes = await runCmd(["security", "secrets", "--root", missing]);
    expect(textRes.code).toBe(3);
    expect(textRes.stdout).toContain("ERROR");
  });

  test("empty directory returns SKIP / exit code 0", async () => {
    const emptyDir = tmp("devkit-empty-");
    const jsonRes = await runCmd(["security", "secrets", "--root", emptyDir, "--json"]);
    expect(jsonRes.code).toBe(0);
    const data = JSON.parse(jsonRes.stdout);
    expect(data.checks[0]?.status).toBe("SKIP");
  });

  // POSIX-only fixture: chmod 000 does not deny access on Windows.
  test.skipIf(windows)(
    "unreadable subdirectory causes partial scan WARN / exit code 1",
    async () => {
      if (process.getuid?.() === 0) return; // root bypasses chmod 000
      const dir = tmp("devkit-perm-");
      writeFileSync(join(dir, "ok.txt"), "clean text\n");
      const locked = join(dir, "locked");
      mkdirSync(locked);
      writeFileSync(join(locked, "hidden.txt"), "hello\n");
      chmodSync(locked, 0o000);
      chmodRestore.push(locked);

      const jsonRes = await runCmd(["security", "secrets", "--root", dir, "--json"]);
      expect(jsonRes.code).toBe(1);
      const data = JSON.parse(jsonRes.stdout);
      expect(data.checks.some((c: { status: string }) => c.status === "WARN")).toBe(true);
    },
  );

  test("clean directory with valid text file returns OK / exit code 0", async () => {
    const dir = tmp("devkit-clean-");
    writeFileSync(join(dir, "hello.txt"), "nothing secret here\n");
    const jsonRes = await runCmd(["security", "secrets", "--root", dir, "--json"]);
    expect(jsonRes.code).toBe(0);
    const data = JSON.parse(jsonRes.stdout);
    expect(data.checks[0]?.status).toBe("OK");
  });
});

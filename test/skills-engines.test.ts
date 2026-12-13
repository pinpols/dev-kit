import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CiscoAdapter,
  defaultAdapters,
  findPackageDir,
  hashFiles,
  NvidiaAdapter,
  versionToken,
} from "../src/modules/skills/engines.ts";
import { runProcess, terminateActive } from "../src/modules/skills/runner.ts";
import { fixtureBytes } from "./skills-helpers.ts";

let tmp: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "engine-")));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function script(name: string, body: string): string {
  const path = join(tmp, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

const sha = (data: Uint8Array | string) => createHash("sha256").update(data).digest();

test("runProcess captures output, exit code, cwd and elapsed time", async () => {
  const exe = script("ok.sh", 'echo out; echo err >&2; pwd; echo "$FOO"; exit 3');
  const proc = await runProcess([exe], {
    timeout: 10,
    cwd: tmp,
    env: { FOO: "bar", PATH: "/usr/bin:/bin" },
  });
  expect(proc.exit_code).toBe(3);
  expect(Buffer.from(proc.stdout).toString()).toBe(`out\n${tmp}\nbar\n`);
  expect(Buffer.from(proc.stderr).toString()).toBe("err\n");
  expect(proc.timed_out).toBe(false);
  expect(proc.error).toBe("");
  expect(proc.truncated).toBe(false);
  expect(proc.elapsed_ms).toBeGreaterThanOrEqual(0);
});

test("runProcess reports a missing executable as error, not an exception", async () => {
  const proc = await runProcess([join(tmp, "nope")], { timeout: 5 });
  expect(proc.exit_code).toBeNull();
  expect(proc.error).toContain("No such file or directory");
  expect(proc.timed_out).toBe(false);
});

test("runProcess timeout kills the whole process group", async () => {
  const marker = join(tmp, "child.pid");
  const exe = script("slow.sh", `sleep 30 &\necho $! > ${marker}\nwait`);
  const started = Date.now();
  // 2s (not 0.5s): under parallel test load the shell may not reach the marker
  // write within half a second, which made this test flaky. Still well under 10s.
  const proc = await runProcess([exe], { timeout: 2 });
  expect(Date.now() - started).toBeLessThan(10_000);
  expect(proc.timed_out).toBe(true);
  expect(proc.exit_code).toBeNull();
  const pid = Number(readPid(marker));
  await Bun.sleep(200);
  expect(isAlive(pid)).toBe(false);
});

function readPid(path: string): string {
  return require("node:fs").readFileSync(path, "utf8").trim();
}
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("runProcess maps a fatal signal to a negative exit code", async () => {
  const exe = script("sig.sh", "kill -TERM $$");
  const proc = await runProcess([exe], { timeout: 10 });
  expect(proc.exit_code).toBe(-15);
  expect(proc.timed_out).toBe(false);
});

test("terminateActive interrupts running processes", async () => {
  const exe = script("long.sh", "sleep 30");
  const pending = runProcess([exe], { timeout: 60 });
  await Bun.sleep(200);
  terminateActive();
  const proc = await pending;
  expect(proc.interrupted).toBe(true);
  expect(proc.exit_code).toBeNull();
});

test("version token matches Python regex", () => {
  expect(versionToken("skill-scanner 2.3.3\n")).toBe("2.3.3");
  expect(versionToken("v1.2-beta.1+x")).toBe("1.2-beta.1");
  expect(versionToken("no version")).toBe("UNKNOWN");
});

function makePackage(kind: "cisco" | "nvidia") {
  const pkg = join(
    tmp,
    "lib",
    "python3.12",
    "site-packages",
    kind === "cisco" ? "skill_scanner" : "skillspector",
  );
  const files: Record<string, string> =
    kind === "cisco"
      ? {
          "data/a_policy.yaml": "a: 1",
          "data/packs/x/rule.yaml": "r: 1",
          "data/packs/x/rule.yar": "rule x {}",
          "data/taxonomy/t/one.txt": "one",
          "data/.hidden/skip.yaml": "skip",
          "data/other.json": "{}",
        }
      : {
          "yara_rules/r.yar": "rule",
          "nodes/analyzers/a.py": "x=1",
          "scan_policy.py": "p",
          "constants.py": "c",
          "readme.md": "no",
        };
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(pkg, rel, ".."), { recursive: true });
    writeFileSync(join(pkg, rel), text);
  }
  return { pkg, files };
}

test("hashFiles hashes relative path + content digest in sorted order", () => {
  const { pkg } = makePackage("nvidia");
  const [fp, count, info] = new NvidiaAdapter("/x").rulesFingerprint(pkg);
  const expected = createHash("sha256");
  const rels = [
    ["constants.py", "c"],
    ["nodes/analyzers/a.py", "x=1"],
    ["scan_policy.py", "p"],
    ["yara_rules/r.yar", "rule"],
  ] as const;
  for (const [rel, data] of rels) {
    expected.update(rel);
    expected.update(Buffer.from([0]));
    expected.update(sha(data));
  }
  expect(fp).toBe(expected.digest("hex"));
  expect(count).toBe(4);
  expect(info).toBe("4 files, 9 bytes");
});

test("hashFiles reports UNKNOWN for no match or too many files", () => {
  expect(hashFiles(tmp, ["nothing/*.x"])).toEqual(["UNKNOWN", 0, "no rule files matched"]);
  writeFileSync(join(tmp, "a.txt"), "a");
  writeFileSync(join(tmp, "b.txt"), "b");
  expect(hashFiles(tmp, ["*.txt"], 1)).toEqual(["UNKNOWN", 2, "rule file count 2 exceeds limit 1"]);
});

test("cisco rules skip hidden directories and unrelated files", () => {
  const { pkg } = makePackage("cisco");
  const [, count] = new CiscoAdapter("/x").rulesFingerprint(pkg);
  expect(count).toBe(4);
});

test("probe reads version, package dir and rules fingerprint", async () => {
  const { pkg } = makePackage("cisco");
  mkdirSync(join(tmp, "bin"));
  const exe = join(tmp, "bin", "skill-scanner");
  writeFileSync(exe, '#!/bin/sh\necho "skill-scanner 2.3.3"\n');
  chmodSync(exe, 0o755);
  const adapter = new CiscoAdapter(exe);
  expect(findPackageDir(exe, "skill_scanner")).toBe(pkg);
  const probe = await adapter.probe();
  expect(probe.installed).toBe(true);
  expect(probe.version).toBe("2.3.3");
  expect(probe.package_dir).toBe(pkg);
  expect(probe.rules_fingerprint).toMatch(/^[0-9a-f]{64}$/);
  expect(probe.executable).toBe(exe);
  expect(probe.depth.behavioral).toBe(true);
  expect(await adapter.probe()).toBe(probe); // cached
});

test("probe without package dir keeps UNKNOWN fingerprint with an explicit error", async () => {
  const exe = script("skillspector", 'echo "skillspector 0.4.1"');
  const probe = await new NvidiaAdapter(exe).probe();
  expect(probe.version).toBe("0.4.1");
  expect(probe.rules_fingerprint).toBe("UNKNOWN");
  expect(probe.error).toBe("package directory for skillspector not found");
});

test("probe of a failing --version is UNKNOWN", async () => {
  const exe = script("skillspector", "echo 'boom 9.9.9'; exit 2");
  const probe = await new NvidiaAdapter(exe).probe();
  expect(probe.version).toBe("UNKNOWN");
});

test("probe of a missing engine", async () => {
  const adapter = new CiscoAdapter(null);
  adapter.executable = null;
  const probe = await adapter.probe();
  expect(probe.installed).toBe(false);
  expect(probe.executable).toBeNull();
  expect(probe.error).toBe("skill-scanner not found on PATH");
  expect(() => adapter.buildArgv("/s", "/a")).toThrow("skill-scanner is not installed");
});

test("argv builders match Python exactly", () => {
  const cisco = new CiscoAdapter("/bin/skill-scanner");
  expect(cisco.buildArgv("/s", "/a.json")).toEqual([
    "/bin/skill-scanner",
    "scan",
    "/s",
    "--use-behavioral",
    "--format",
    "json",
    "--output",
    "/a.json",
    "--compact",
  ]);
  expect(cisco.cacheArgv()).toEqual([
    "skill-scanner",
    "scan",
    "--use-behavioral",
    "--format",
    "json",
    "--compact",
  ]);
  const nvidia = new NvidiaAdapter("/bin/skillspector");
  expect(nvidia.buildArgv("/s", "/a.json")).toEqual([
    "/bin/skillspector",
    "scan",
    "/s",
    "--no-llm",
    "--format",
    "json",
    "--output",
    "/a.json",
  ]);
  expect(nvidia.cacheArgv()).toEqual(["skillspector", "scan", "--no-llm", "--format", "json"]);
});

test("parse delegates to the engine parsers", () => {
  const result = new CiscoAdapter("/x").parse(fixtureBytes("cisco_clean.json"), 0, {
    engine_version: "2.3.3",
    content_hash: "c",
  });
  expect(result.engine).toBe("cisco");
  expect(result.engine_version).toBe("2.3.3");
  const nv = new NvidiaAdapter("/x").parse(fixtureBytes("nvidia_clean.json"), 0);
  expect(nv.engine).toBe("nvidia");
});

test("defaultAdapters filters by engine name", () => {
  expect(Object.keys(defaultAdapters())).toEqual(["cisco", "nvidia"]);
  expect(Object.keys(defaultAdapters(["nvidia"]))).toEqual(["nvidia"]);
  expect(Object.keys(defaultAdapters([]))).toEqual(["cisco", "nvidia"]);
  expect(existsSync(tmp)).toBe(true);
});

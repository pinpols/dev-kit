import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Registry } from "../src/cli/registry.ts";
import { append, type CommandSpec, flag, str } from "../src/cli/spec.ts";
import { Database } from "../src/core/db.ts";
import { result } from "../src/core/result.ts";
import { candidates, suggestions } from "../src/workbench/candidates.ts";
import { Session } from "../src/workbench/session.ts";
import { shlexQuote, shlexSplit } from "../src/workbench/shlex.ts";
import { isolatedHome, windows } from "./helpers/platform.ts";
import { Pty } from "./helpers/pty.ts";

const seen: Record<string, any>[] = [];

function testRegistry(): Registry {
  const reg = new Registry();
  const add = (s: Omit<CommandSpec, "handler">) =>
    reg.add(
      {
        ...s,
        handler: (args) => {
          seen.push({ path: s.path.join(" "), ...args });
          return result({ ok: true }, `ran ${s.path.join(" ")}`);
        },
      },
      "test",
      { skills: "skills: scan/review/isolate/reports/unify" },
    );
  add({
    path: ["skills", "scan"],
    summary: "scan",
    options: [
      str(["--engine"], "engines", "engine", { choices: ["cisco", "nvidia"] }),
      flag(["--inventory-only"], "inventoryOnly"),
      flag(["--json"], "json", undefined, { exclusive: "mode" }),
      flag(["--plain"], "plain", undefined, { exclusive: "mode" }),
      append(["--output-dir"], "outputDirs"),
      str(["--secret"], "secret", undefined, { hidden: true }),
    ],
  });
  add({
    path: ["skills", "review", "set"],
    summary: "set",
    options: [str(["--note"], "note"), flag(["--json"], "json")],
  });
  add({
    path: ["skills", "isolate", "restore"],
    summary: "restore",
    requiresYes: true,
    options: [flag(["--yes"], "yes"), flag(["--json"], "json"), str(["--id"], "id")],
  });
  add({ path: ["modules"], summary: "modules", options: [flag(["--json"], "json")] });
  add({ path: ["doctor"], summary: "doctor", options: [flag(["--json"], "json")] });
  add({ path: ["pos"], summary: "one positional", positionals: [{ dest: "name" }] });
  return reg;
}

/** Capture stdout/stderr written through process.stdout/stderr. */
async function capture<T>(fn: () => Promise<T>): Promise<{ value: T; out: string; err: string }> {
  let out = "";
  let err = "";
  const o = process.stdout.write.bind(process.stdout);
  const e = process.stderr.write.bind(process.stderr);
  const wrap =
    (sink: (s: string) => void) =>
    (chunk: any, ...rest: any[]) => {
      sink(String(chunk));
      const cb = rest.find((x) => typeof x === "function");
      cb?.();
      return true;
    };
  (process.stdout as any).write = wrap((s) => {
    out += s;
  });
  (process.stderr as any).write = wrap((s) => {
    err += s;
  });
  try {
    return { value: await fn(), out, err };
  } finally {
    process.stdout.write = o;
    process.stderr.write = e;
  }
}

describe("shlex", () => {
  test("matches Python shlex.split", () => {
    expect(shlexSplit(`a  "b c" 'd e' f\\ g ''`)).toEqual(["a", "b c", "d e", "f g", ""]);
    expect(shlexSplit(`--note "中文 目录"`)).toEqual(["--note", "中文 目录"]);
    expect(shlexSplit(`"a\\"b" "c\\nd"`)).toEqual(['a"b', "c\\nd"]);
    expect(shlexSplit(`a"b"c`)).toEqual(["abc"]);
    expect(shlexSplit("   ")).toEqual([]);
    expect(() => shlexSplit('x "bad')).toThrow();
    expect(() => shlexSplit("x \\")).toThrow();
  });
  test("quote round-trips", () => {
    const words = ["--output-dir", "/tmp/中文 directory/o'k", "", "plain"];
    expect(shlexSplit(words.map(shlexQuote).join(" "))).toEqual(words);
  });
});

describe("candidates (static metadata only)", () => {
  const reg = testRegistry();
  const s = new Session(reg);
  test("prefix, options, enum values", () => {
    expect(s.complete("/sk")).toContain("/skills");
    expect(s.complete("/skills scan --inv")).toEqual(["--inventory-only"]);
    expect(s.complete("/skills scan --engine ")).toEqual(["cisco", "nvidia"]);
    expect(s.complete("/skills scan --engine=n")).toEqual(["--engine=nvidia"]);
    expect(s.complete('/skills scan "bad')).toEqual([]);
    expect(s.complete("plain text")).toEqual([]);
    expect(s.complete("/ x")).toEqual([]);
  });
  test("root level offers navigation and no dashed flags", () => {
    const all = s.complete("");
    expect(all).toEqual(expect.arrayContaining(["/skills", "/help", "/back", "/exit"]));
    expect(all.some((x) => x.startsWith("/-"))).toBe(false);
    expect(suggestions(reg, [], "")[0]).toBe(0);
    expect(suggestions(reg, [], "/sk")[0]).toBe(3);
  });
  test("exclusive groups, used options, append options and hidden options", () => {
    expect(s.complete("/skills scan --json --")).not.toContain("--plain");
    expect(s.complete("/skills scan --json --")).not.toContain("--json");
    expect(s.complete("/skills scan --output-dir x --")).toContain("--output-dir");
    expect(s.complete("/skills scan --")).not.toContain("--secret");
    expect(s.complete("/skills scan --engine cisco --eng")).toEqual([]);
    expect(s.complete("/skills scan --json=x --")).toEqual([]);
  });
  test("positionals are counted and unknown words stop completion", () => {
    expect(s.complete("/pos a --j")).toEqual([]);
    expect(s.complete("/pos a b --")).toEqual([]);
    expect(s.complete("/skills nope --")).toEqual([]);
  });
  test("module scope shortens the path", () => {
    const m = new Session(reg);
    m.module = ["skills"];
    expect(m.complete("/s")).toEqual(["/scan"]);
    expect(m.complete("/scan --engine n")).toEqual(["nvidia"]);
    expect(m.complete("/review ")).toEqual(["-h", "--help", "set"]);
  });
  test("candidates() lists children without running anything", () => {
    seen.length = 0;
    expect(candidates(reg, ["skills"])).toEqual(["-h", "--help", "scan", "review", "isolate"]);
    expect(seen).toEqual([]);
  });
});

describe("session", () => {
  test("navigation, errors, history whitelist, no replay", async () => {
    const reg = testRegistry();
    const s = new Session(reg);
    const hist: string[] = [];
    seen.length = 0;
    const { out, err } = await capture(async () => {
      for (const line of [
        "/modules",
        "",
        "   ",
        "/skills",
        "/help",
        "/scan --help",
        "/scan --inv",
        '/scan "bad',
        "/review set --note private",
        "/back",
        "/unknown",
        "plain text",
        "/ x",
        "/--json",
      ]) {
        expect(await s.execute(line, (l) => hist.push(l))).toBe(true);
      }
      expect(await s.execute("/exit")).toBe(false);
    });
    expect(hist).toEqual(["/modules"]);
    expect(seen.filter((x) => x.path === "modules")).toHaveLength(1);
    expect(seen.some((x) => x.path === "skills review set")).toBe(true);
    expect(out.match(/skills: scan\/review\/isolate\/reports/g)).toHaveLength(1);
    expect(out).toContain("/scan  /review  /isolate");
    expect(out).toContain("/help 帮助   /back 返回   /exit 退出");
    expect(err).toContain("[退出码 0]");
    expect(err).toContain("引号或转义未完成");
    expect(err).toContain("请输入 /help 查看命令");
    expect(err).toContain("请输入完整命令");
    expect(err).toContain("命令或参数无效");
    expect(s.module).toEqual([]);
  });

  test("prompt follows module", async () => {
    const s = new Session(testRegistry());
    expect(s.prompt).toBe("devkit ❯ ");
    await capture(() => s.execute("/skills"));
    expect(s.prompt).toBe("devkit / skills ❯ ");
    await capture(() => s.execute("/back"));
    expect(s.prompt).toBe("devkit ❯ ");
  });

  test("scoped and root-level commands dispatch identically", async () => {
    const s = new Session(testRegistry());
    seen.length = 0;
    await capture(async () => {
      await s.execute('/skills scan --engine nvidia --output-dir "中文 目录" --json');
      await s.execute("/skills");
      await s.execute('/scan --engine nvidia --output-dir "中文 目录" --json');
    });
    expect(seen).toHaveLength(2);
    expect(seen[0]!.outputDirs).toEqual(["中文 目录"]);
    const { path: _a, ...a } = seen[0]!;
    const { path: _b, ...b } = seen[1]!;
    expect(a).toEqual(b);
  });

  test("pasted command queue is rejected", async () => {
    const s = new Session(testRegistry());
    seen.length = 0;
    const { err } = await capture(() => s.execute("/doctor\n/modules"));
    expect(err).toContain("每次只提交一条命令");
    expect(seen).toEqual([]);
  });

  test("requiresYes: confirm callback is separate from the command line", async () => {
    const s = new Session(testRegistry());
    seen.length = 0;
    const asked: string[] = [];
    const deny = async (op: string) => {
      asked.push(op);
      return false;
    };
    const cmd = "/skills isolate restore --id x --yes";
    const denied = await capture(() => s.execute(cmd, undefined, { confirm: deny }));
    expect(denied.err).toContain("[退出码 2]");
    expect(seen).toEqual([]);
    const allowed = await capture(() => s.execute(cmd, undefined, { confirm: async () => true }));
    expect(allowed.err).toContain("[退出码 0]");
    expect(seen).toHaveLength(1);
    // without --yes the command is refused before any prompt
    asked.length = 0;
    await capture(() => s.execute("/skills isolate restore --id x", undefined, { confirm: deny }));
    expect(asked).toEqual([]);
    expect(seen).toHaveLength(1);
  });
});

// ---- real program under a pseudo-terminal ---------------------------------

const ptys: Pty[] = [];
const tmpDirs: string[] = [];
const open = (...a: ConstructorParameters<typeof Pty>) => {
  const p = new Pty(...a);
  ptys.push(p);
  return p;
};
const makeTempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const p of ptys.splice(0)) p.kill();
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// Bun's `terminal` (PTY) option needs a POSIX pseudo-terminal.
describe.skipIf(windows)("pseudo-terminal", () => {
  setDefaultTimeout(30000);
  test("non-interactive no-arg returns 2 with usage and no session", async () => {
    const proc = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts")], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, CI: "" },
    });
    proc.stdin.end();
    expect(await proc.exited).toBe(2);
    expect(await new Response(proc.stderr).text()).toContain("usage:");
    expect(await new Response(proc.stdout).text()).not.toContain("本地工作台");
  });

  test("CI=1 on a tty also refuses the session", async () => {
    const p = open([], { CI: "1" });
    expect(await p.exit()).toBe(2);
    expect(p.output).toContain("usage:");
    expect(p.output).not.toContain("本地工作台");
  });

  test("banner, /status, /modules, tab completion, EOF, history isolation", async () => {
    const p = open();
    await p.waitFor("devkit ❯");
    expect(p.output).toContain("DevKit · 本地工作台");
    expect(p.output).toContain("/help 帮助   /back 返回   /exit 退出");

    let m = p.mark;
    await p.type("/stat\t");
    await p.waitFor("/status ", m);
    await p.type("\r");
    await p.waitFor("[退出码 0]", m);

    m = p.mark;
    await p.type("/modules\r");
    await p.waitFor("[退出码 0]", m);
    // Module list contents are asserted in the module registration tests; here
    // the command must complete cleanly in the session (whitelist + recall).
    expect(p.output.slice(m)).toContain("[退出码 0]");

    // empty line does not replay the previous command
    m = p.mark;
    await p.type("\r");
    await p.type("   \r");
    await Bun.sleep(300);
    expect(p.output.slice(m)).not.toContain("[退出码");

    // up-arrow recalls only whitelisted commands
    await p.type("/doctor --json\r");
    await p.waitFor("[退出码", m);
    m = p.mark;
    await p.type("\x1b[A");
    await p.waitFor("/modules", m);
    await p.type("\x15"); // clear the recalled line

    await p.type("\x04"); // Ctrl-D at an empty prompt exits
    expect(await p.exit()).toBe(0);
    // Ignore runtime-managed caches: Library/Caches on macOS, .bun on Linux.
    // Nothing created by DevKit itself may remain in HOME.
    expect(readdirSync(p.home).filter((n) => n !== "Library" && n !== ".bun")).toEqual([]);
  });

  test("history keeps nothing but the whitelist", async () => {
    const p = open();
    await p.waitFor("devkit ❯");
    await p.type("/storage check --db-path nope.db\r");
    await p.waitFor("[退出码");
    let m = p.mark;
    await p.type("\x1b[A");
    await Bun.sleep(300);
    expect(p.output.slice(m)).not.toContain("/storage");
    await p.type("/status\r");
    await p.waitFor("[退出码 0]", m);
    m = p.mark;
    await p.type("\x1b[A");
    await p.waitFor("/status", m);
    await p.type("\x15\x04");
    expect(await p.exit()).toBe(0);
  });

  test("navigation, quoting with Chinese input, /exit", async () => {
    const p = open();
    await p.waitFor("devkit ❯");
    let m = p.mark;
    await p.type("/storage\r");
    await p.waitFor("devkit / storage ❯", m);
    expect(p.output.slice(m)).toContain("/check  /status  /backup  /restore  /prune");
    m = p.mark;
    await p.type('/check --db-path "中文 目录/x.db"\r');
    await p.waitFor("[退出码", m);
    m = p.mark;
    await p.type("/back\r");
    await p.waitFor("devkit ❯", m);
    expect(p.output.slice(m)).toContain("/doctor");
    m = p.mark;
    await p.type('/status "unclosed\r');
    await p.waitFor("引号或转义未完成", m);
    await p.type("/exit\r");
    expect(await p.exit()).toBe(0);
  });

  test("Ctrl-C while idle cancels the input and keeps the session", async () => {
    const p = open();
    await p.waitFor("devkit ❯");
    await p.type("/stat");
    const m = p.mark;
    await p.type("\x03");
    await Bun.sleep(300);
    await p.type("/status\r");
    await p.waitFor("[退出码 0]", m);
    await p.type("\x04");
    expect(await p.exit()).toBe(0);
  });

  test("requiresYes: empty line, Ctrl-C and EOF cancel; only exact 'yes' proceeds", async () => {
    const p = open();
    await p.waitFor("devkit ❯");
    const target = join(p.home, "new.db");
    const cmd = `/storage restore --from ${join(p.home, "missing.db")} --db-path ${target} --yes\r`;
    const prompt = "输入 yes 确认 [默认取消]";

    let m = p.mark;
    await p.type(cmd);
    await p.waitFor(prompt, m);
    await p.type("\r");
    await p.waitFor("[退出码 2]", m);

    m = p.mark;
    await p.type(cmd);
    await p.waitFor(prompt, m);
    await p.type("\x03");
    await p.waitFor("[退出码 2]", m);

    m = p.mark;
    await p.type(cmd);
    await p.waitFor(prompt, m);
    await p.type("y\r"); // not exactly 'yes'
    await p.waitFor("[退出码 2]", m);
    expect(existsSync(target)).toBe(false);

    // 'yes' is accepted by the prompt (the restore then fails on the missing snapshot)
    m = p.mark;
    await p.type(cmd);
    await p.waitFor(prompt, m);
    await p.type("yes\r");
    await p.waitFor("[退出码", m);
    expect(p.output.slice(m)).not.toContain("操作已取消");
    expect(existsSync(target)).toBe(false);

    // EOF at the confirmation cancels and ends the session
    m = p.mark;
    await p.type(cmd);
    await p.waitFor(prompt, m);
    await p.type("\x04");
    expect(await p.exit()).toBe(0);
    expect(p.output.slice(m)).toContain("操作已取消");
  });

  test("type-ahead cannot answer a confirmation", async () => {
    const p = open();
    await p.waitFor("devkit ❯");
    const target = join(p.home, "n.db");
    const m = p.mark;
    // the second line arrives while the first is still being dispatched
    p.proc.terminal!.write(`/storage restore --from x --db-path ${target} --yes\ryes\r`);
    await Bun.sleep(1500);
    expect(existsSync(target)).toBe(false);
    p.kill();
    expect(p.output.slice(m).length).toBeGreaterThan(0);
  });

  test("enhanced inline editor shows live candidate dropdown, fuzzy-matches /skls, fills on Tab without executing", async () => {
    const p = open([], { NO_COLOR: "", TERM: "xterm-256color", DEVKIT_BASIC: "" });
    await p.waitFor("直接输入命令");
    let m = p.mark;
    await p.type("/skls");
    await p.waitFor("/skills", m);
    // The hint line is written after the candidate rows; wait for it so a
    // chunked write cannot race the assertion on slow runners.
    await p.waitFor("↑↓ 选择", m);
    expect(p.output.slice(m)).toContain("↑↓ 选择");

    // Tab fills candidate WITHOUT executing
    m = p.mark;
    await p.type("\t");
    await p.waitFor("/skills", m);
    expect(p.output.slice(m)).not.toContain("[退出码");

    // Clear line with Ctrl-U and exit cleanly
    await p.type("\x15/exit\r");
    expect(await p.exit()).toBe(0);
  });

  test("enhanced Ink workbench routes cat/pet through the mascot state machine", async () => {
    const p = open([], { NO_COLOR: "", TERM: "xterm-256color", DEVKIT_BASIC: "" });
    await p.waitFor("直接输入命令");

    const submit = async (cmd: string, expectedNotice: string) => {
      const m = p.mark;
      const escaped = cmd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      await p.type(cmd);
      // Allow ANSI color sequences between the prompt glyph and typed text on color TTYs.
      await p.waitFor(new RegExp(`❯ (?:\\x1b\\[[0-9;?]*[A-Za-z])*${escaped}`), m);
      await p.type("\r");
      await p.waitFor(expectedNotice, m);
    };

    await submit("/cat", "小猫皮肤");
    await submit("/cat hat wizard", "小猫帽子");
    await submit("/pet", "咪呜");
    await submit("/cat status", "小猫：开");
    await submit("/cat off", "已隐藏小猫");
    await submit("/cat on", "已显示小猫");

    await p.type("/exit\r");
    expect(await p.exit()).toBe(0);
  });

  test("enhanced Ink workbench renders inline ConfirmCard for requiresYes and cancels on Esc", async () => {
    const p = open([], { NO_COLOR: "", TERM: "xterm-256color", DEVKIT_BASIC: "" });
    await p.waitFor("直接输入命令");
    const target = join(p.home, "restored.db");
    const cmd = `/storage restore --from ${join(p.home, "missing.db")} --db-path ${target} --yes`;

    let m = p.mark;
    await p.type(cmd);
    await p.waitFor("--yes", m);
    await p.type("\r");
    await p.waitFor("高风险写入", m);
    await p.waitFor("输入 yes 确认 [默认取消]", m);
    expect(p.output.slice(m)).toContain("目标");
    expect(p.output.slice(m)).toContain("回滚");

    // Esc cancels cleanly without creating target file
    m = p.mark;
    await p.type("\x1b");
    await p.waitFor("操作已取消", m);
    expect(existsSync(target)).toBe(false);

    // Confirming with exact `yes` proceeds (then fails cleanly on missing snapshot)
    m = p.mark;
    await p.type(cmd);
    await p.waitFor("--yes", m);
    await p.type("\r");
    await p.waitFor("高风险写入", m);
    await p.waitFor("输入 yes 确认 [默认取消]", m);
    const mYes = p.mark;
    await p.type("yes");
    await p.waitFor("yes", mYes);
    await p.type("\r");
    await p.waitFor("失败", mYes);
    expect(existsSync(target)).toBe(false);

    await p.type("/exit\r");
    expect(await p.exit()).toBe(0);
  });

  test("DEVKIT_BASIC=1 forces basic fallback on color TTY, cancels cleanly, restores on exact yes, isolates history", async () => {
    const root = makeTempDir("devkit-basic-fallback-");
    const snap = join(root, "valid-snap.db");
    new Database(snap).open().close();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });

    const p = open([], { NO_COLOR: "", TERM: "xterm-256color", DEVKIT_BASIC: "1" }, home);
    await p.waitFor("DevKit · 本地工作台");
    expect(p.output).not.toContain("直接输入命令");

    // Confirm cancel via Ctrl-C leaves zero destination writes
    const cancelledTarget = join(root, "cancelled.db");
    let m = p.mark;
    await p.type(`/storage restore --from ${snap} --db-path ${cancelledTarget} --yes\r`);
    await p.waitFor("输入 yes 确认 [默认取消]", m);
    await p.type("\x03");
    await p.waitFor("[退出码 2]", m);
    expect(existsSync(cancelledTarget)).toBe(false);

    // Normal confirm via exact `yes` actually restores the valid snapshot
    const restoredTarget = join(root, "restored.db");
    m = p.mark;
    await p.type(`/storage restore --from ${snap} --db-path ${restoredTarget} --yes\r`);
    await p.waitFor("输入 yes 确认 [默认取消]", m);
    await p.type("yes\r");
    await p.waitFor("[退出码 0]", m);
    expect(existsSync(restoredTarget)).toBe(true);

    // Up-arrow must not recall sensitive args or confirmation input
    m = p.mark;
    await p.type("\x1b[A");
    await Bun.sleep(250);
    expect(p.output.slice(m)).not.toContain("storage");
    expect(p.output.slice(m)).not.toContain("yes");

    await p.type("/exit\r");
    expect(await p.exit()).toBe(0);
  });

  test("direct mutating command on a TTY never prompts interactively (with or without --yes)", async () => {
    const root = makeTempDir("devkit-direct-tty-");
    const snap = join(root, "valid-snap.db");
    new Database(snap).open().close();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });

    const deniedTarget = join(root, "denied.db");
    const pNo = open(["storage", "restore", "--from", snap, "--db-path", deniedTarget], {}, home);
    expect(await pNo.exit()).toBe(2);
    expect(pNo.output).not.toContain("输入 yes 确认");
    expect(existsSync(deniedTarget)).toBe(false);

    const okTarget = join(root, "direct-restored.db");
    const pYes = open(
      ["storage", "restore", "--from", snap, "--db-path", okTarget, "--yes"],
      {},
      home,
    );
    expect(await pYes.exit()).toBe(0);
    expect(pYes.output).not.toContain("输入 yes 确认");
    expect(existsSync(okTarget)).toBe(true);
  });

  test("Ctrl-C during active command execution aborts child process and recovers terminal in basic and Ink modes", async () => {
    const root = makeTempDir("devkit-exec-interrupt-");
    const binDir = join(root, "bin");
    const skillsDir = join(root, "skills");
    const skill = join(skillsDir, "demo");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "---\nname: demo\n---\n# demo\n");

    const marker = join(root, "engine-started");
    const fakeScanner = join(binDir, "skill-scanner");
    writeFileSync(
      fakeScanner,
      `#!/bin/sh
for a in "$@"; do
  if [ "$a" = "--version" ]; then
    echo "skill-scanner 2.3.3"
    exit 0
  fi
done
echo started > "${marker}"
exec sleep 10
`,
    );
    chmodSync(fakeScanner, 0o755);
    const pathEnv = `${binDir}:${process.env.PATH ?? "/usr/bin:/bin"}`;

    // 1. Basic fallback (DEVKIT_BASIC=1)
    {
      const home = join(root, "home-basic");
      mkdirSync(home, { recursive: true });
      const p = open(
        [],
        { NO_COLOR: "", TERM: "xterm-256color", DEVKIT_BASIC: "1", PATH: pathEnv },
        home,
      );
      await p.waitFor("DevKit · 本地工作台");
      const m = p.mark;
      await p.type(
        `/skills scan --engine cisco --no-db --extra ${skillsDir} --output-dir ${join(root, "out-basic")}\r`,
      );
      const t0 = Date.now();
      while (!existsSync(marker) && Date.now() - t0 < 5000) await Bun.sleep(20);
      expect(existsSync(marker)).toBe(true);

      const tCtrlC = Date.now();
      await p.type("\x03");
      await p.waitFor("[退出码 130]", m, 5000);
      expect(Date.now() - tCtrlC).toBeLessThan(4000);
      await p.waitFor("❯", p.mark - 20, 5000);

      const mRec = p.mark;
      await p.type("/status\r");
      await p.waitFor("[退出码 0]", mRec, 5000);
      await p.waitFor("❯", p.mark - 20, 5000);
      await p.type("/exit\r");
      expect(await p.exit()).toBe(0);
    }

    // 2. Enhanced Ink workbench
    {
      rmSync(marker, { force: true });
      const home = join(root, "home-ink");
      mkdirSync(home, { recursive: true });
      const p = open(
        [],
        { NO_COLOR: "", TERM: "xterm-256color", DEVKIT_BASIC: "", PATH: pathEnv },
        home,
      );
      await p.waitFor("直接输入命令");
      const m = p.mark;
      const outInk = join(root, "out-ink");
      await p.type(
        `/skills scan --engine cisco --no-db --extra ${skillsDir} --output-dir ${outInk}`,
      );
      await p.waitFor("out-ink", m);
      await Bun.sleep(100);
      await p.type("\r");
      const t0 = Date.now();
      while (!existsSync(marker) && Date.now() - t0 < 5000) await Bun.sleep(20);
      expect(existsSync(marker)).toBe(true);

      const tCtrlC = Date.now();
      await p.type("\x03");
      await p.waitFor("取消", m, 5000);
      expect(Date.now() - tCtrlC).toBeLessThan(4000);

      // Edit abort with Ctrl-C + blank line must not replay + /status recovers cleanly
      const mEdit = p.mark;
      await p.type("/skills scan --extra /secret/path");
      await p.waitFor("/secret/path", mEdit);
      await p.type("\x03");
      await Bun.sleep(150);
      await p.type("\r");
      await Bun.sleep(200);
      expect(p.output.slice(mEdit)).not.toContain("完成");

      const mRec = p.mark;
      await p.type("/status");
      await Bun.sleep(100);
      await p.type("\r");
      await p.waitFor("完成", mRec, 5000);
      await p.type("/exit\r");
      expect(await p.exit()).toBe(0);
    }
  });
});

describe("large JSON redirection and broken pipe (EPIPE)", () => {
  setDefaultTimeout(30000);

  test("large JSON (>100 KiB) redirects intact to file, keeps stderr isolated, and handles early EPIPE cleanly", async () => {
    const root = makeTempDir("devkit-large-json-");
    const home = join(root, "home");
    const skillsDir = join(root, "skills");
    const outDir = join(root, "reports");
    mkdirSync(home, { recursive: true });
    mkdirSync(skillsDir, { recursive: true });
    mkdirSync(outDir, { recursive: true });

    for (let i = 0; i < 100; i++) {
      const sd = join(skillsDir, `syn-skill-${String(i).padStart(4, "0")}`);
      mkdirSync(sd, { recursive: true });
      writeFileSync(
        join(sd, "SKILL.md"),
        `---\nname: syn-skill-${String(i).padStart(4, "0")}\ndescription: synthetic ${i} ${"x".repeat(200)}\n---\n# Body ${i}\n`,
      );
    }

    const mainPath = join(import.meta.dir, "../src/main.ts");
    const env = isolatedHome(home, { CI: "" });
    const argv = [
      process.execPath,
      mainPath,
      "skills",
      "scan",
      "--inventory-only",
      "--no-db",
      "--json",
      "--extra",
      skillsDir,
      "--output-dir",
      outDir,
    ];

    // 1. Redirect stdout to file (>100 KiB, exceeding 64 KiB pipe buffer)
    const jsonFile = join(root, "large.json");
    const errFile = join(root, "large.err");
    const rFile = Bun.spawn(argv, {
      cwd: home,
      env,
      stdin: "ignore",
      stdout: Bun.file(jsonFile),
      stderr: Bun.file(errFile),
    });
    expect(await rFile.exited).toBe(0);
    const rawJson = readFileSync(jsonFile, "utf8");
    const rawErr = readFileSync(errFile, "utf8");
    expect(Buffer.byteLength(rawJson, "utf8")).toBeGreaterThan(100_000);
    expect(rawErr).toBe("");
    const parsed = JSON.parse(rawJson) as { skills: unknown[] };
    expect(parsed.skills).toHaveLength(100);

    // 2. JSON failure emits valid JSON on stdout and diagnostics exclusively on stderr
    const errProc = Bun.spawn(
      [
        process.execPath,
        mainPath,
        "storage",
        "restore",
        "--from",
        join(root, "missing.db"),
        "--db-path",
        join(root, "never.db"),
        "--json",
      ],
      { cwd: home, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
    );
    const [errOut, errDiag, errCode] = await Promise.all([
      new Response(errProc.stdout).text(),
      new Response(errProc.stderr).text(),
      errProc.exited,
    ]);
    expect(errCode).toBe(2);
    expect(JSON.parse(errOut).code).toBe(2);
    expect(errDiag).toContain("ERROR:");

    // 3. Downstream early close (EPIPE) must not crash or emit unhandled EPIPE errors
    if (!windows) {
      const producer = Bun.spawn(argv, {
        cwd: home,
        env,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const reader = producer.stdout.getReader();
      const firstChunk = await reader.read();
      expect((firstChunk.value?.byteLength ?? 0) > 0).toBe(true);
      await reader.cancel();
      const [prodErr, prodCode] = await Promise.all([
        new Response(producer.stderr).text(),
        producer.exited,
      ]);
      expect(prodCode).toBe(0);
      expect(prodErr).toBe("");
    }
  });
});

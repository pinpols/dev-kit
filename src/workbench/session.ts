/**
 * Foreground workbench session (basic layer, node:readline). Navigation and
 * completion only; every command goes through dispatch() with a fresh parse
 * (CLI-05/06/09/10..12). No shell expansion, no subprocess dispatch.
 */
import { createInterface, type Interface } from "node:readline";
import { dispatch } from "../cli/dispatch.ts";
import { writeErr, writeOut } from "../cli/output.ts";
import type { Registry } from "../cli/registry.ts";
import { expandUser, loadConfig } from "../core/config.ts";
import type { Confirm } from "../core/policy.ts";
import { describe, latest } from "../core/summary.ts";
import {
  commandIcon,
  fitVisible,
  logoLines,
  padVisible,
  palette,
  termWidth,
  visibleWidth,
} from "../ui/theme.ts";
import { VERSION } from "../version.ts";
import { suggestions } from "./candidates.ts";
import { ShlexError, shlexSplit } from "./shlex.ts";

const REMEMBERED = new Set(["doctor", "modules", "status"]);

export class Session {
  module: string[] = [];
  constructor(readonly registry: Registry) {}

  get prompt(): string {
    const p = palette();
    if (!p.color) return `${["devkit", ...this.module].join(" / ")} ❯ `;
    const crumbs = [p.brand("devkit"), ...this.module.map((m) => p.bold(m))].join(p.dim(" / "));
    return `${crumbs} ${p.accent("❯")} `;
  }

  /** Format command grid lines for inside the unified dashboard card or sub-menu. */
  menuLines(contentWidth: number): string[] {
    const p = palette();
    const node = this.module.length ? this.registry.root.children.get(this.module[0]!) : undefined;
    const entries = [...(node ?? this.registry.root).children.entries()];
    const formatItem = ([n, child]: [string, import("../cli/registry.ts").Node], colW: number) => {
      const icon = commandIcon(n, p.color);
      const badge = child.spec?.mutates ? ` ${p.warn("[需 --yes]")}` : "";
      const text = `${icon}${p.accent(padVisible(`/${n}`, 11))} ${p.dim(child.summary)}${badge}`;
      return fitVisible(text, colW);
    };

    const lines: string[] = [];
    if (contentWidth >= 78 && entries.length > 5) {
      const half = Math.ceil(entries.length / 2);
      const colW = Math.floor((contentWidth - 2) / 2);
      for (let i = 0; i < half; i++) {
        const left = formatItem(entries[i]!, colW);
        const rightEntry = entries[i + half];
        const right = rightEntry ? formatItem(rightEntry, colW) : "";
        lines.push(`${left}  ${right}`.trimEnd());
      }
    } else {
      for (const entry of entries) {
        lines.push(formatItem(entry, contentWidth).trimEnd());
      }
    }
    return lines;
  }

  async menu(): Promise<void> {
    const p = palette();
    const node = this.module.length ? this.registry.root.children.get(this.module[0]!) : undefined;
    const entries = [...(node ?? this.registry.root).children.entries()];
    if (!p.color) {
      await writeOut(`${entries.map(([n]) => `/${n}`).join("  ")}\n`);
      await writeOut("/help 帮助   /back 返回   /exit 退出\n");
      return;
    }
    const contentWidth = Math.max(54, termWidth() - 6);
    const lines = this.menuLines(contentWidth).map((l) => `  ${l}`);
    await writeOut(`${lines.join("\n")}\n`);
    await writeOut(
      `${p.dim("  /help 帮助   /back 返回   /exit 退出   输入 / 实时候选 · Tab 补全")}\n`,
    );
  }

  complete(line: string): string[] {
    return [...suggestions(this.registry, this.module, line)[1].keys()];
  }

  /** Returns false when the session should end. */
  async execute(
    rawLine: string,
    remember?: (line: string) => void,
    opts: { confirm?: Confirm } = {},
  ): Promise<boolean> {
    const line = rawLine.trim();
    if (!line) return true;
    if (line === "/exit") return false;
    if (line === "/back") {
      this.module = [];
      await this.menu();
      return true;
    }
    if (line === "/" || line === "/help") {
      await dispatch(this.registry, [...this.module, "--help"]);
      await this.menu();
      return true;
    }
    if (!line.startsWith("/") || line.startsWith("/ ")) {
      await writeErr("请输入 /help 查看命令\n");
      return true;
    }
    let words: string[];
    try {
      words = shlexSplit(line.slice(1));
    } catch (e) {
      if (!(e instanceof ShlexError)) throw e;
      await writeErr("引号或转义未完成\n");
      return true;
    }
    if (!words.length || words[0]!.startsWith("-")) {
      await writeErr("请输入完整命令\n");
      return true;
    }
    if (!this.module.length && words.length === 1) {
      const child = this.registry.root.children.get(words[0]!);
      if (child?.children.size) {
        this.module = words;
        await this.menu();
        return true;
      }
    }
    const roots = this.complete("/");
    if (
      line
        .split(/\r\n|\r|\n/)
        .slice(1)
        .some((part) => {
          const first = part.trim().split(/\s+/)[0];
          return Boolean(first) && roots.includes(first!);
        })
    ) {
      await writeErr("每次只提交一条命令，不能粘贴命令队列\n");
      return true;
    }
    const argv = [...this.module, ...words];
    const code = await dispatch(this.registry, argv, { confirm: opts.confirm });
    if (code === 0 && remember && words.length === 1 && REMEMBERED.has(argv[0]!)) {
      remember(`/${words[0]}`);
    }
    await writeErr(`[退出码 ${code}]\n`);
    return true;
  }
}

type Event = { k: "line"; v: string } | { k: "sigint" } | { k: "eof" };

/** Serializes readline events so the loop and confirmation can `await` input. */
class Reader {
  private queue: Event[] = [];
  private waiter?: (e: Event) => void;
  closed = false;
  busy = false;
  completing = true;

  constructor(readonly rl: Interface) {
    rl.on("line", (v) => this.push({ k: "line", v }));
    rl.on("SIGINT", () => {
      // While a command runs, deliver the interrupt to dispatch(); idle, cancel the input.
      if (this.busy) process.emit("SIGINT");
      else this.push({ k: "sigint" });
    });
    rl.on("close", () => {
      this.closed = true;
      this.push({ k: "eof" });
    });
  }

  private push(e: Event): void {
    const w = this.waiter;
    if (w) {
      this.waiter = undefined;
      w(e);
    } else this.queue.push(e);
  }

  /** Type-ahead must never answer a confirmation. */
  discard(): void {
    this.queue = this.queue.filter((e) => e.k === "eof");
  }

  next(): Promise<Event> {
    const e = this.queue.shift();
    if (e) return Promise.resolve(e);
    if (this.closed) return Promise.resolve({ k: "eof" });
    return new Promise((resolve) => {
      this.waiter = resolve;
    });
  }
}

export async function runWorkbench(registry: Registry): Promise<number> {
  const session = new Session(registry);
  const p = palette();
  let data: Record<string, unknown>;
  try {
    data = latest(expandUser(loadConfig().storage!.db_path));
  } catch {
    data = { state: "unavailable" };
  }
  if (p.color) {
    const width = Math.max(60, Math.min(104, termWidth() - 2));
    const cat = logoLines(p);
    const left = [
      `${cat[0]}   ${p.bold("本地工作台")}  ${p.dim("· 默认离线 · 只读优先")}`,
      `${cat[1]}   ${p.dim(describe(data))}`,
      `${cat[2]}   ${p.dim("写操作需显式 --yes 并二次确认")}`,
    ];
    const right = [
      `${p.dim("输入")} ${p.accent("/")} ${p.dim("查看全部命令与实时候选")}`,
      `${p.accent("/skills unify check")}  ${p.dim("预演重复整理")}`,
      `${p.accent("/doctor")}  ${p.dim("环境体检")}  ${p.border("·")}  ${p.accent("/help")}  ${p.dim("帮助")}`,
    ];
    // Compact single-section 2-column card (Claude Code minimal welcome)
    const innerWidth = Math.max(56, width - 2);
    const titlePart = ` ${p.brand(`DevKit v${VERSION}`)} `;
    const rightBar = Math.max(1, innerWidth - 1 - visibleWidth(titlePart));
    const top = p.border("╭─") + titlePart + p.border(`${"─".repeat(rightBar)}╮`);
    const bottom = p.border(`╰${"─".repeat(innerWidth)}╯`);
    const cardLines: string[] = [top];
    if (width >= 82) {
      const leftW = Math.max(38, Math.floor((innerWidth - 5) * 0.54));
      const rightW = innerWidth - 5 - leftW;
      for (let i = 0; i < 3; i++) {
        cardLines.push(
          `${p.border("│")} ${fitVisible(left[i] ?? "", leftW)} ${p.border("│")} ${fitVisible(right[i] ?? "", rightW)} ${p.border("│")}`,
        );
      }
    } else {
      const contentW = innerWidth - 2;
      for (const l of left) {
        cardLines.push(`${p.border("│")} ${fitVisible(l, contentW)} ${p.border("│")}`);
      }
    }
    cardLines.push(bottom);
    await writeOut(`${cardLines.join("\n")}\n\n`);
  } else {
    await writeOut("DevKit · 本地工作台   |   默认离线 · 未执行检查\n");
    await writeOut(`${describe(data)}\n`);
    await session.menu();
  }

  const dumb = ["dumb", "unknown"].includes(process.env.TERM ?? "");
  const useEnhanced =
    p.color &&
    Boolean(process.stdin.isTTY && process.stdout.isTTY) &&
    !dumb &&
    process.env.DEVKIT_BASIC !== "1";

  if (useEnhanced) {
    const { readLineInteractive } = await import("./inline-editor.ts");
    const allowedHistory: string[] = [];
    const remember = (line: string) => {
      const at = allowedHistory.indexOf(line);
      if (at >= 0) allowedHistory.splice(at, 1);
      allowedHistory.unshift(line);
    };
    const confirm: Confirm = async (operation) => {
      const warnPrefix = `${p.warn("▲")} `;
      const ev = await readLineInteractive({
        prompt: `${warnPrefix}${operation} · 输入 yes 确认 [默认取消] `,
        enableMenu: false,
      });
      return ev.k === "line" && ev.v.trim() === "yes";
    };

    for (;;) {
      const ev = await readLineInteractive({
        prompt: session.prompt,
        getCandidates: (line) => suggestions(registry, session.module, line),
        history: allowedHistory,
        enableMenu: true,
      });
      if (ev.k === "eof") break;
      if (ev.k === "sigint") continue;
      const keep = await session.execute(ev.v, remember, { confirm });
      if (!keep) break;
    }
    return 0;
  }
  let reader: Reader;
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: Boolean(process.stdin.isTTY && process.stdout.isTTY) && !dumb,
    historySize: 0, // no automatic history; only the whitelist below is recalled
    completer: (line: string): [string[], string] => {
      if (!reader.completing) return [[], line];
      const matches = session.complete(line);
      const word = line.slice(Math.max(line.lastIndexOf(" "), line.lastIndexOf("\t")) + 1);
      return [matches.map((m) => `${m} `), word];
    },
  });
  reader = new Reader(rl);

  const remember = (line: string) => {
    const hist = (rl as unknown as { history?: string[] }).history;
    if (!hist) return;
    const at = hist.indexOf(line);
    if (at >= 0) hist.splice(at, 1);
    hist.unshift(line);
  };

  const confirm: Confirm = async (operation) => {
    reader.discard();
    reader.completing = false;
    reader.busy = false;
    if (reader.closed) return false;
    const warnPrefix = p.color ? `${p.warn("▲")} ` : "";
    rl.setPrompt(`${warnPrefix}${operation} · 输入 yes 确认 [默认取消] `);
    rl.prompt();
    const e = await reader.next();
    reader.completing = true;
    reader.busy = true;
    if (e.k === "sigint") await writeErr("\n");
    return e.k === "line" && e.v.trim() === "yes";
  };

  try {
    for (;;) {
      if (!reader.closed) {
        rl.setPrompt(session.prompt);
        rl.prompt();
      }
      const e = await reader.next();
      if (e.k === "eof") break;
      if (e.k === "sigint") {
        rl.write(null as never, { ctrl: true, name: "u" });
        await writeErr("\n");
        continue;
      }
      reader.busy = true;
      try {
        if (!(await session.execute(e.v, remember, { confirm }))) break;
      } finally {
        reader.busy = false;
      }
    }
  } finally {
    rl.close();
  }
  return 0;
}

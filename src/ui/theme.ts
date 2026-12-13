/**
 * Shared terminal design system for DevKit (Claude Code / OpenCode / AGY aesthetic).
 *
 * Uses TrueColor ANSI (`\x1b[38;2;R;G;Bm`) when supported, falling back to
 * 16-color ANSI, and degrading cleanly to plain text under `--plain`, `NO_COLOR`,
 * `TERM=dumb`, or non-TTY pipes. Zero third-party dependencies.
 */
import { homedir } from "node:os";

export function useColor(plain = false): boolean {
  if (plain) return false;
  if (!process.stdout.isTTY) return false;
  if (process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== "") return false;
  const term = process.env.TERM ?? "";
  if (term === "dumb" || term === "unknown") return false;
  return true;
}

function supportsTrueColor(): boolean {
  const ct = (process.env.COLORTERM ?? "").toLowerCase();
  if (ct === "truecolor" || ct === "24bit") return true;
  const prog = (process.env.TERM_PROGRAM ?? "").toLowerCase();
  return (
    prog.includes("iterm") ||
    prog.includes("warp") ||
    prog.includes("ghostty") ||
    prog.includes("vscode") ||
    prog.includes("wezterm") ||
    prog.includes("hyper") ||
    (process.env.TERM ?? "").includes("256color")
  );
}

export function termWidth(fallback = 80): number {
  const cols = process.stdout.columns;
  return typeof cols === "number" && cols >= 40 ? cols : fallback;
}

export function stripAnsi(text: string): string {
  return Bun.stripANSI(text);
}

export function visibleWidth(text: string): number {
  return Bun.stringWidth(stripAnsi(text));
}

export function padVisible(text: string, width: number): string {
  const pad = Math.max(0, width - visibleWidth(text));
  return text + " ".repeat(pad);
}

/** Truncate a styled/plain string cleanly to `maxWidth` terminal cells. */
export function fitVisible(text: string, maxWidth: number): string {
  if (visibleWidth(text) <= maxWidth) return padVisible(text, maxWidth);
  const plain = stripAnsi(text);
  let out = "";
  let w = 0;
  for (const ch of plain) {
    const cw = Bun.stringWidth(ch);
    if (w + cw > Math.max(1, maxWidth - 1)) break;
    out += ch;
    w += cw;
  }
  return padVisible(`${out}…`, maxWidth);
}

/** Shorten home directory prefix to `~` for human-readable terminal display. */
export function tildePath(path: string, home = process.env.HOME || homedir()): string {
  if (!home) return path;
  if (path === home) return "~";
  if (path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`;
  return path;
}

export interface Palette {
  color: boolean;
  brand: (s: string) => string;
  brandMid: (s: string) => string;
  brandEnd: (s: string) => string;
  bold: (s: string) => string;
  dim: (s: string) => string;
  border: (s: string) => string;
  ok: (s: string) => string;
  warn: (s: string) => string;
  err: (s: string) => string;
  info: (s: string) => string;
  muted: (s: string) => string;
  accent: (s: string) => string;
}

export function palette(plain = false): Palette {
  const color = useColor(plain);
  const tc = color && supportsTrueColor();
  const fg =
    (rgb: string, fallback: string, bold = false) =>
    (s: string) => {
      if (!color) return s;
      const prefix = tc ? `${bold ? "1;" : ""}38;2;${rgb}` : `${bold ? "1;" : ""}${fallback}`;
      return `\x1b[${prefix}m${s}\x1b[0m`;
    };
  return {
    color,
    brand: fg("56;189;248", "36", true), // sky-400
    brandMid: fg("103;232;249", "36", true), // cyan-300
    brandEnd: fg("129;140;248", "34", true), // indigo-400
    bold: (s: string) => (color ? `\x1b[1m${s}\x1b[0m` : s),
    dim: fg("148;163;184", "2"), // slate-400 (crisp on dark themes)
    border: fg("71;85;105", "90"), // slate-600
    ok: fg("52;211;153", "32"), // emerald-400
    warn: fg("251;191;36", "33"), // amber-400
    err: fg("251;113;133", "31"), // rose-400
    info: fg("56;189;248", "36"), // sky-400
    muted: fg("100;116;139", "90"), // slate-500
    accent: fg("34;211;238", "36"), // cyan-400
  };
}

/** Module & action icons for interactive color terminals. */
export const COMMAND_ICONS: Readonly<Record<string, string>> = {
  doctor: "🩺",
  status: "📊",
  storage: "🗄️",
  modules: "🧩",
  skills: "🛡️",
  backup: "💾",
  postgres: "🐘",
  project: "📦",
  java: "☕",
  mac: "💻",
  network: "🌐",
  git: "🌿",
  security: "🔒",
  agent: "🤖",
  package: "📥",
  scan: "🔍",
  unify: "🔗",
  review: "📝",
  isolate: "🚧",
  reports: "📄",
  check: "🔎",
  apply: "⚡",
  restore: "♻️",
  list: "📋",
  plan: "📐",
  prune: "🧹",
  set: "✏️",
  verify: "✅",
  duplicates: "🪞",
  permissions: "🔑",
  proxy: "🛰️",
  "jar-check": "🏺",
};

export function commandIcon(name: string, color: boolean): string {
  if (!color) return "";
  const icon = COMMAND_ICONS[name];
  return icon ? `${padVisible(icon, 2)} ` : "·  ";
}

/** 3-line cat-at-keyboard mascot + wordmark (exact 7-cell mark width for crisp alignment). */
export function logoLines(p: Palette, version = ""): string[] {
  const ver = version ? `  ${p.dim(`v${version}`)}` : "";
  return [
    `${p.brand(" /\\_/\\ ")}  ${p.bold("DevKit")}${ver}`,
    `${p.brandMid("(")} ${p.accent("o")}${p.dim(".")}${p.accent("o")} ${p.brandMid(")")}  ${p.dim("本地开发与安全审计工具箱")}`,
    `${p.brandEnd("╭┴───┴╮")}  ${p.dim("默认离线 · 只读优先 · 可回滚")}`,
  ];
}

export function divider(width: number, p: Palette): string {
  return p.border("─".repeat(Math.max(1, width)));
}

/** Render a sleek full-width rounded card (`╭─ title ──╮ ... ╰──╯`). */
export function card(
  title: string,
  bodyLines: string[],
  opts: { plain?: boolean; minWidth?: number; width?: number } = {},
): string {
  const p = palette(opts.plain);
  const contentWidth =
    opts.width !== undefined
      ? Math.max(20, opts.width - 4)
      : Math.max(
          opts.minWidth ?? 44,
          visibleWidth(title) + 2,
          ...bodyLines.map((l) => visibleWidth(l)),
        );
  const innerWidth = contentWidth + 2;
  const titlePart = title ? ` ${p.brand(title)} ` : "";
  const titleVis = title ? visibleWidth(title) + 2 : 0;
  const rightBar = Math.max(1, innerWidth - 1 - titleVis);
  const top = p.border("╭─") + titlePart + p.border(`${"─".repeat(rightBar)}╮`);
  const bottom = p.border(`╰${"─".repeat(innerWidth)}╯`);
  const rows = bodyLines.map(
    (line) => `${p.border("│")} ${fitVisible(line, contentWidth)} ${p.border("│")}`,
  );
  return [top, ...rows, bottom].join("\n");
}

/**
 * Full-width Claude-Code-style 2-column welcome card.
 * Falls back to a single-column stacked card on narrow terminals (< 84 cols).
 */
export function splitCard(
  title: string,
  leftLines: string[],
  rightLines: string[],
  opts: { plain?: boolean; width?: number } = {},
): string {
  const p = palette(opts.plain);
  const totalWidth = opts.width ?? Math.max(60, termWidth() - 2);
  if (totalWidth < 84) {
    return card(title, [...leftLines, "", ...rightLines], { plain: opts.plain, width: totalWidth });
  }

  const usable = totalWidth - 7;
  const leftW = Math.max(36, Math.floor(usable * 0.52));
  const rightW = Math.max(24, usable - leftW);
  const innerWidth = leftW + rightW + 5;

  const titlePart = title ? ` ${p.brand(title)} ` : "";
  const titleVis = title ? visibleWidth(title) + 2 : 0;
  const rightBar = Math.max(1, innerWidth - 1 - titleVis);
  const top = p.border("╭─") + titlePart + p.border(`${"─".repeat(rightBar)}╮`);
  const bottom = p.border(`╰${"─".repeat(innerWidth)}╯`);

  const height = Math.max(leftLines.length, rightLines.length);
  const rows: string[] = [];
  for (let i = 0; i < height; i++) {
    const l = fitVisible(leftLines[i] ?? "", leftW);
    const r = fitVisible(rightLines[i] ?? "", rightW);
    rows.push(`${p.border("│")} ${l} ${p.border("│")} ${r} ${p.border("│")}`);
  }
  return [top, ...rows, bottom].join("\n");
}

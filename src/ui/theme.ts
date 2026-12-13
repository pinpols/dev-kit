/**
 * Shared terminal design system for DevKit (Claude Code / OpenCode / AGY aesthetic).
 *
 * Uses TrueColor ANSI (`\x1b[38;2;R;G;Bm`) when supported, falling back to
 * 16-color ANSI, and degrading cleanly to plain text under `--plain`, `NO_COLOR`,
 * `TERM=dumb`, or non-TTY pipes. Zero third-party dependencies.
 */
import { homedir } from "node:os";

export function shouldUseColor(plain = false): boolean {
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
  return typeof cols === "number" && cols >= 20 ? cols : fallback;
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
  white: (s: string) => string;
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
  selectBg: (s: string) => string;
}

export function palette(plain = false): Palette {
  const color = shouldUseColor(plain);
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
    white: fg("248;250;252", "97", false), // slate-50
    brand: fg("56;189;248", "36", true), // sky-400
    brandMid: fg("103;232;249", "36", true), // cyan-300
    brandEnd: fg("129;140;248", "34", true), // indigo-400
    bold: fg("248;250;252", "97", true), // bold slate-50
    dim: fg("148;163;184", "37"), // slate-400
    border: fg("71;85;105", "90"), // slate-600
    ok: fg("52;211;153", "32"), // emerald-400
    warn: fg("251;191;36", "33"), // amber-400
    err: fg("251;113;133", "31"), // rose-400
    info: fg("56;189;248", "36"), // sky-400
    muted: fg("100;116;139", "90"), // slate-500
    accent: fg("56;189;248", "36"), // sky-400
    selectBg: (s: string) =>
      color ? (tc ? `\x1b[48;2;30;41;59m${s}\x1b[0m` : `\x1b[7m${s}\x1b[0m`) : s,
  };
}

/**
 * Optically uniform 1-cell geometric markers (all from U+25A0–U+25CF) colored
 * by semantic category so every row aligns identically across all fonts:
 *   ● emerald  — core audit / git / verify
 *   ◆ sky/cyan — read-only diagnostics / system
 *   ■ indigo   — storage / database / backup
 *   ▲ amber    — security / mutating actions
 */
export const COMMAND_ICONS_META: Readonly<
  Record<string, [string, "ok" | "info" | "warn" | "brand" | "brandEnd" | "accent"]>
> = {
  doctor: ["●", "ok"],
  status: ["◆", "info"],
  storage: ["■", "brandEnd"],
  modules: ["◆", "brand"],
  skills: ["●", "ok"],
  backup: ["■", "brandEnd"],
  postgres: ["■", "brandEnd"],
  project: ["◆", "accent"],
  java: ["◆", "info"],
  mac: ["◆", "brand"],
  network: ["◆", "info"],
  git: ["●", "ok"],
  security: ["▲", "warn"],
  agent: ["◆", "accent"],
  package: ["◆", "accent"],
  scan: ["●", "ok"],
  unify: ["●", "ok"],
  review: ["◆", "accent"],
  isolate: ["▲", "warn"],
  reports: ["◆", "brand"],
  check: ["◆", "info"],
  apply: ["▲", "warn"],
  restore: ["▲", "warn"],
  list: ["◆", "accent"],
  plan: ["◆", "info"],
  prune: ["▲", "warn"],
  set: ["◆", "accent"],
  verify: ["●", "ok"],
  duplicates: ["◆", "warn"],
  permissions: ["▲", "warn"],
  proxy: ["◆", "info"],
  "jar-check": ["◆", "info"],
};

export function commandIcon(name: string, color: boolean): string {
  if (!color) return "";
  const p = palette(false);
  const def = COMMAND_ICONS_META[name];
  if (!def) return `${p.dim("·")} `;
  const [glyph, tone] = def;
  return `${p[tone](glyph)} `;
}

/** 3-line solid pixel-art cat mascot (Claude-Code block style, zero border wrapping). */
export function logoLines(p: Palette): string[] {
  return [p.brand(" ▐▙███▟▌ "), p.brand(" ▐█▀█▀█▌ "), p.brand(" ▝▀▘ ▝▀▘ ")];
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
 * Unified full-width dashboard card:
 *   - Top section: 2-column split (Logo + status | Quick Start)
 *   - Middle divider: `├──────┴──────┤`
 *   - Bottom section: command grid + shortcut bar inside the EXACT same frame!
 */
export function dashboardCard(
  title: string,
  leftLines: string[],
  rightLines: string[],
  bottomLines: string[],
  opts: { plain?: boolean; width?: number } = {},
): string {
  const p = palette(opts.plain);
  const totalWidth = opts.width ?? Math.max(60, termWidth() - 2);
  const innerWidth = Math.max(56, totalWidth - 2);
  const contentWidth = innerWidth - 2;

  const titlePart = title ? ` ${p.brand(title)} ` : "";
  const titleVis = title ? visibleWidth(title) + 2 : 0;
  const rightBar = Math.max(1, innerWidth - 1 - titleVis);
  const top = p.border("╭─") + titlePart + p.border(`${"─".repeat(rightBar)}╮`);
  const bottom = p.border(`╰${"─".repeat(innerWidth)}╯`);

  const rows: string[] = [top];

  if (totalWidth >= 84) {
    // innerWidth = 1 + leftW + 1 + 1 + 1 + rightW + 1 = leftW + rightW + 5
    const leftW = Math.max(36, Math.floor((innerWidth - 5) * 0.5));
    const rightW = innerWidth - 5 - leftW;
    const height = Math.max(leftLines.length, rightLines.length);
    for (let i = 0; i < height; i++) {
      const l = fitVisible(leftLines[i] ?? "", leftW);
      const r = fitVisible(rightLines[i] ?? "", rightW);
      rows.push(`${p.border("│")} ${l} ${p.border("│")} ${r} ${p.border("│")}`);
    }
    rows.push(p.border(`├${"─".repeat(leftW + 2)}┴${"─".repeat(rightW + 2)}┤`));
  } else {
    for (const line of [...leftLines, "", ...rightLines]) {
      rows.push(`${p.border("│")} ${fitVisible(line, contentWidth)} ${p.border("│")}`);
    }
    rows.push(p.border(`├${"─".repeat(innerWidth)}┤`));
  }

  for (const line of bottomLines) {
    rows.push(`${p.border("│")} ${fitVisible(line, contentWidth)} ${p.border("│")}`);
  }
  rows.push(bottom);
  return rows.join("\n");
}

/**
 * Shared terminal design system for DevKit (clean modern CLI aesthetic).
 *
 * Uses TrueColor ANSI (`\x1b[38;2;R;G;Bm`) when supported, falling back to
 * 16-color ANSI, and degrading cleanly to plain text under `--plain`, `NO_COLOR`,
 * `TERM=dumb`, or non-TTY pipes. Zero third-party dependencies.
 */
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";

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

/**
 * Detect whether the current terminal supports OSC 8 clickable hyperlinks.
 */
export function supportsHyperlinks(plain = false): boolean {
  if (!shouldUseColor(plain)) return false;
  if (process.env.FORCE_HYPERLINK === "1") return true;
  if (process.env.FORCE_HYPERLINK === "0") return false;
  const prog = (process.env.TERM_PROGRAM ?? "").toLowerCase();
  return (
    prog.includes("iterm") ||
    prog.includes("warp") ||
    prog.includes("ghostty") ||
    prog.includes("vscode") ||
    prog.includes("wezterm") ||
    prog.includes("kitty") ||
    prog.includes("apple_terminal") ||
    Boolean(process.env.WT_SESSION)
  );
}

/**
 * Wrap a local file path in an OSC 8 clickable `file://` hyperlink when
 * supported by the terminal; falls back cleanly to plain label text.
 */
export function fileLink(
  absPath: string,
  label = tildePath(absPath),
  opts: { plain?: boolean; force?: boolean } = {},
): string {
  const ok = opts.force ?? supportsHyperlinks(opts.plain);
  if (!ok) return label;
  const url = pathToFileURL(absPath).href;
  return `\x1b]8;;${url}\x07${label}\x1b]8;;\x07`;
}
/** Shorten home directory prefix to `~` for human-readable terminal display. */
export function tildePath(path: string, home = process.env.HOME || homedir()): string {
  if (!home) return path;
  // Skills paths are canonical `/` strings on every platform; compare in the
  // same form instead of failing on `C:\Users` vs `C:/Users`.
  const win = process.platform === "win32";
  const p = win ? path.replaceAll("\\", "/") : path;
  const h = win ? home.replaceAll("\\", "/") : home;
  if (p === h) return "~";
  if (p.startsWith(`${h}/`)) return `~${p.slice(h.length)}`;
  return p;
}

/**
 * Single source of truth for DevKit's semantic color tokens.
 *
 * Principle: healthy/baseline states (`COMPLETE`, `INFO`, `0`, `—`) stay calm
 * and muted so real risks (`CRITICAL` > `HIGH` > `MEDIUM` > `LOW`) stand out
 * in a clear 4-step severity ladder.
 */
export const COLORS = {
  fg: "#F8FAFC",
  fgSecondary: "#94A3B8",
  fgMuted: "#64748B",
  border: "#475569",
  selectBg: "#1E293B",
  brand: "#38BDF8",
  accent: "#38BDF8",
  ok: "#34D399",
  critical: "#F43F5E",
  high: "#FB923C",
  medium: "#FBBF24",
  low: "#93C5FD",
  info: "#64748B",
  warn: "#FBBF24",
  err: "#F43F5E",
} as const;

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
  critical: (s: string) => string;
  high: (s: string) => string;
  medium: (s: string) => string;
  low: (s: string) => string;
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
    white: fg("248;250;252", "97", false), // #F8FAFC
    brand: fg("56;189;248", "36", true), // #38BDF8
    brandMid: fg("103;232;249", "36", true), // #67E8F9
    brandEnd: fg("129;140;248", "34", true), // #818CF8
    bold: fg("248;250;252", "97", true), // bold #F8FAFC
    dim: fg("148;163;184", "37"), // #94A3B8
    border: fg("71;85;105", "90"), // #475569
    ok: fg("52;211;153", "32"), // #34D399
    critical: fg("244;63;94", "31", true), // bold #F43F5E (P0)
    high: fg("251;146;60", "31", false), // #FB923C (P1)
    medium: fg("251;191;36", "33", false), // #FBBF24 (P2)
    low: fg("147;197;253", "36", false), // #93C5FD (P3)
    warn: fg("251;191;36", "33"), // #FBBF24
    err: fg("244;63;94", "31"), // #F43F5E
    info: fg("100;116;139", "90"), // #64748B (advisory, calm)
    muted: fg("100;116;139", "90"), // #64748B
    accent: fg("56;189;248", "36"), // #38BDF8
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

/** 3-line solid pixel-art cat mascot (block style, zero border wrapping). */
export function logoLines(p: Palette): string[] {
  return [p.brand(" ▐▙███▟▌ "), p.brand(" ▐█▀█▀█▌ "), p.brand(" ▝▀▘ ▝▀▘ ")];
}

export function divider(width: number, p: Palette): string {
  return p.border("─".repeat(Math.max(1, width)));
}

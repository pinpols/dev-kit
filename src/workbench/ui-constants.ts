/** Shared workbench UI constants (no React, no terminal I/O). */

export const PAGE_SIZE = 8;

export const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

export const QUICK_BAR_CMDS: readonly { cmd: string; label: string }[] = [
  { cmd: "skills scan", label: "skills scan" },
  { cmd: "skills unify check", label: "unify" },
  { cmd: "agent mcp", label: "mcp" },
  { cmd: "agent rules", label: "rules" },
  { cmd: "security ports", label: "ports" },
  { cmd: "mac containers", label: "containers" },
  { cmd: "mac disk", label: "disk" },
  { cmd: "git overview", label: "git" },
];

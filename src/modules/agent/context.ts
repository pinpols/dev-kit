/**
 * Offline, read-only startup context footprint auditor for AI Coding Agents.
 *
 * Measures total bytes and estimated tokens of global instruction files
 * (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursorrules`, etc.) and installed
 * Skill definitions (`SKILL.md`) so users can spot startup context bloat.
 */
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Check } from "../../core/status.ts";

interface AgentContextSpec {
  agent: string;
  instructionFiles: readonly string[];
  skillsDirs: readonly string[];
}

const CONTEXT_SPECS: readonly AgentContextSpec[] = [
  {
    agent: "Claude Code",
    instructionFiles: [".claude/CLAUDE.md"],
    skillsDirs: [".claude/skills"],
  },
  {
    agent: "Codex",
    instructionFiles: [".codex/AGENTS.md", ".codex/instructions.md"],
    skillsDirs: [".codex/skills"],
  },
  {
    agent: "Gemini / Antigravity",
    instructionFiles: [".gemini/GEMINI.md"],
    skillsDirs: [".gemini/skills", ".gemini/config/skills", ".gemini/antigravity/skills"],
  },
  {
    agent: "Cursor",
    instructionFiles: [".cursorrules"],
    skillsDirs: [".cursor/skills"],
  },
  {
    agent: "OpenCode",
    instructionFiles: [".config/opencode/AGENTS.md", ".config/opencode/CLAUDE.md"],
    skillsDirs: [".config/opencode/skills"],
  },
  {
    agent: "Pi",
    instructionFiles: [".pi/agent/AGENTS.md"],
    skillsDirs: [".pi/agent/skills"],
  },
  {
    agent: "OMP",
    instructionFiles: [".omp/agent/AGENTS.md"],
    skillsDirs: [".omp/agent/skills", ".omp/skills"],
  },
  {
    agent: "Muse",
    instructionFiles: [".config/muse/AGENTS.md"],
    skillsDirs: [".config/muse/skills", ".muse/skills"],
  },
  {
    agent: "Paseo",
    instructionFiles: [".paseo/AGENTS.md"],
    skillsDirs: [".paseo/skills"],
  },
  {
    agent: "T3",
    instructionFiles: [".t3/AGENTS.md"],
    skillsDirs: [".t3/skills"],
  },
  {
    agent: "Orca",
    instructionFiles: [".orca/AGENTS.md"],
    skillsDirs: [".orca/skills"],
  },
  {
    agent: "DeepSeek Harness",
    instructionFiles: [".dsh/AGENTS.md"],
    skillsDirs: [".dsh/skills"],
  },
  {
    agent: "WorkBuddy",
    instructionFiles: [
      ".workbuddy-ai/BOOTSTRAP.md",
      ".workbuddy-ai/IDENTITY.md",
      ".workbuddy-ai/SOUL.md",
      ".workbuddy-ai/USER.md",
    ],
    skillsDirs: [".workbuddy/skills", ".workbuddy-ai/skills"],
  },
];

const WARN_BYTES = 32 * 1024;

/** Rough offline token estimate (~3.5 UTF-8 bytes per token mixed English/CJK). */
export function estimateTokens(bytes: number): number {
  if (bytes <= 0) return 0;
  return Math.ceil(bytes / 3.5);
}

function measureFileBytes(p: string): number {
  try {
    const st = lstatSync(p);
    if (st.isFile()) return st.size;
  } catch {}
  return 0;
}

function measureSkillDir(dir: string): { count: number; bytes: number } {
  let count = 0;
  let bytes = 0;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return { count, bytes };
  }
  for (const name of names) {
    if (name.startsWith(".")) continue;
    const skillMd = join(dir, name, "SKILL.md");
    try {
      const content = readFileSync(skillMd);
      count++;
      bytes += content.byteLength;
    } catch {}
  }
  return { count, bytes };
}

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

/** 离线统计各 AI Agent 开局指令与 Skills 描述占用体积与估算 Token。 */
export function inspectAgentContext(home = process.env.HOME || homedir()): Check[] {
  const rows: Check[] = [];
  for (const spec of CONTEXT_SPECS) {
    let instrBytes = 0;
    let instrCount = 0;
    for (const rel of spec.instructionFiles) {
      const b = measureFileBytes(join(home, rel));
      if (b > 0) {
        instrBytes += b;
        instrCount++;
      }
    }
    let skillCount = 0;
    let skillBytes = 0;
    for (const rel of spec.skillsDirs) {
      const s = measureSkillDir(join(home, rel));
      skillCount += s.count;
      skillBytes += s.bytes;
    }

    if (instrCount === 0 && skillCount === 0) {
      rows.push({ name: spec.agent, status: "SKIP", detail: "未发现全局指令文件或 Skills" });
      continue;
    }

    const totalBytes = instrBytes + skillBytes;
    const estTokens = estimateTokens(totalBytes);
    const bloated = instrBytes > WARN_BYTES || skillCount > 40;
    const detail = `指令 ${instrCount} 份 (${fmtSize(instrBytes)}) · Skills ${skillCount} 项 (${fmtSize(skillBytes)}) · 合计 ~${estTokens.toLocaleString("en-US")} tokens`;
    rows.push(
      bloated
        ? {
            name: spec.agent,
            status: "WARN",
            detail,
            hint: "开局指令或启用 Skills 偏多，建议精简全局规则或收敛冗余 Skills 以降低上下文开销",
          }
        : { name: spec.agent, status: "OK", detail },
    );
  }
  return rows;
}

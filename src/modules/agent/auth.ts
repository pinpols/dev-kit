/**
 * Offline, read-only, zero-plaintext credential & provider inventory across
 * shell startup files and mainstream AI Coding Agent config files.
 *
 * Security invariant: NEVER reads or emits any secret value — only variable
 * names, provider names, allowlisted auth kinds (oauth/api/env), line numbers
 * and paths. Unreadable existing files always emit WARN (never silently clean).
 */
import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Check } from "../../core/status.ts";

const SHELL_FILES = [
  ".zshenv",
  ".zprofile",
  ".zshrc",
  ".bash_profile",
  ".bashrc",
  ".profile",
  ".env",
] as const;

const KEY_NAME_RE =
  /(?:KEY|TOKEN|SECRET|API|OPENAI|ANTHROPIC|CLAUDE|GEMINI|GOOGLE|DEEPSEEK|KIMI|MOONSHOT|DASHSCOPE|QWEN|ARK|VOLC|ZHIPU|GLM|MINIMAX|OPENROUTER|GROK|XAI|GITHUB|GH_)/i;

const AI_GLOBAL_KEY_RE =
  /^(?:OPENAI|ANTHROPIC|CLAUDE|GEMINI|GOOGLE_API|DEEPSEEK|KIMI|MOONSHOT|DASHSCOPE|QWEN|ARK|VOLC|ZHIPU|GLM|MINIMAX|OPENROUTER|XAI)_.*(?:KEY|TOKEN|SECRET)$/i;

const EXPORT_LINE_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;

/** Allowlist of auth type labels safe to echo; any other string maps to "已配置". */
const SAFE_AUTH_TYPES: ReadonlySet<string> = new Set([
  "oauth",
  "oauth2",
  "api",
  "api_key",
  "apikey",
  "token",
  "bearer",
  "basic",
  "pat",
  "session",
  "service_account",
]);

type ReadResult<T> =
  | { state: "missing" }
  | { state: "unreadable"; error: string }
  | { state: "invalid" }
  | { state: "ok"; data: T };

function readTextSafe(path: string): ReadResult<string> {
  try {
    lstatSync(path);
  } catch (exc) {
    const code = (exc as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return { state: "missing" };
    return { state: "unreadable", error: code ?? "STAT_ERROR" };
  }
  try {
    return { state: "ok", data: readFileSync(path, "utf8") };
  } catch (exc) {
    const code = (exc as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return { state: "missing" };
    return { state: "unreadable", error: code ?? "READ_ERROR" };
  }
}

function readJsonSafe(path: string): ReadResult<Record<string, unknown>> {
  const text = readTextSafe(path);
  if (text.state !== "ok") return text;
  try {
    const raw = JSON.parse(text.data);
    return raw && typeof raw === "object" && !Array.isArray(raw)
      ? { state: "ok", data: raw as Record<string, unknown> }
      : { state: "invalid" };
  } catch {
    return { state: "invalid" };
  }
}

function scanKeyNamesInText(text: string): string[] {
  const names = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith("#")) continue;
    const m = s.match(/^([A-Za-z0-9_.-]+)\s*[:=]/);
    if (m?.[1] && KEY_NAME_RE.test(m[1])) names.add(m[1]);
  }
  return [...names].sort();
}

function isDict(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function summarizeProviderMap(map: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const [name, value] of Object.entries(map).sort(([a], [b]) => a.localeCompare(b))) {
    if (!isDict(value)) {
      out.push(name);
      continue;
    }
    const opts = isDict(value.options) ? value.options : {};
    const hasCred =
      Object.keys(value).some((k) => KEY_NAME_RE.test(k)) ||
      Object.keys(opts).some((k) => KEY_NAME_RE.test(k));
    out.push(hasCred ? `${name}[含凭据]` : name);
  }
  return out;
}

function safeAuthKind(v: Record<string, unknown>): string {
  if (typeof v.type === "string" && SAFE_AUTH_TYPES.has(v.type.toLowerCase())) {
    return v.type.toLowerCase();
  }
  if ("access" in v || "refresh" in v || "access_token" in v) return "oauth";
  if ("key" in v || "apiKey" in v || "api_key" in v) return "api";
  return "已配置";
}

function summarizeAuthRecords(data: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(data).sort(([a], [b]) => a.localeCompare(b))) {
    if (isDict(v)) {
      out.push(`${k}(${safeAuthKind(v)})`);
    } else if (v !== null && v !== undefined && v !== "" && KEY_NAME_RE.test(k)) {
      out.push(`${k}(已设置)`);
    }
  }
  return out;
}

export function inspectAgentAuth(opts: { home?: string } = {}): Check[] {
  const home = opts.home ?? (process.env.HOME || homedir());
  const checks: Check[] = [];
  let shellAiWarnings = 0;
  let unreadableWarnings = 0;
  let configuredSources = 0;

  // 1. Shell startup files (variable names only, zero values).
  for (const rel of SHELL_FILES) {
    const full = join(home, rel);
    const read = readTextSafe(full);
    if (read.state === "missing") continue;
    if (read.state === "unreadable") {
      unreadableWarnings++;
      checks.push({
        name: `shell:${rel}`,
        status: "WARN",
        detail: `文件存在但无权读取（${read.error}），未检查`,
      });
      continue;
    }
    if (read.state !== "ok") continue;
    const found: Array<{ name: string; line: number; isAiKey: boolean }> = [];
    const lines = read.data.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const s = lines[i]!.trim();
      if (!s || s.startsWith("#")) continue;
      const m = s.match(EXPORT_LINE_RE);
      if (m?.[1] && KEY_NAME_RE.test(m[1])) {
        found.push({ name: m[1], line: i + 1, isAiKey: AI_GLOBAL_KEY_RE.test(m[1]) });
      }
    }
    if (found.length === 0) continue;
    configuredSources++;
    const aiKeys = found.filter((f) => f.isAiKey);
    if (aiKeys.length > 0) shellAiWarnings += aiKeys.length;
    const list = found.map((f) => `${f.name}(L${f.line})`).join(", ");
    checks.push({
      name: `shell:${rel}`,
      status: aiKeys.length > 0 ? "WARN" : "INFO",
      detail:
        aiKeys.length > 0
          ? `${list}（全局 AI Key 暴露给所有子进程，建议移入各工具专属认证文件）`
          : list,
    });
  }

  // 2. Per-agent auth / provider configs (names + allowlisted auth kind only).
  const jsonAuthTargets: Array<{
    label: string;
    rel: string;
    mode: "auth" | "opencode" | "claude";
  }> = [
    { label: "OpenCode", rel: ".local/share/opencode/auth.json", mode: "auth" },
    { label: "OpenCode 配置", rel: ".config/opencode/opencode.json", mode: "opencode" },
    { label: "Codex", rel: ".codex/auth.json", mode: "auth" },
    { label: "Claude Code", rel: ".claude/settings.json", mode: "claude" },
    { label: "Claude OAuth", rel: ".claude/.credentials.json", mode: "auth" },
    { label: "Pi", rel: ".pi/agent/auth.json", mode: "auth" },
    { label: "Gemini OAuth", rel: ".gemini/oauth_creds.json", mode: "auth" },
    { label: "Qwen OAuth", rel: ".qwen/oauth_creds.json", mode: "auth" },
    { label: "Kimi", rel: ".kimi/config.json", mode: "auth" },
    { label: "Cursor", rel: ".cursor/auth.json", mode: "auth" },
  ];

  for (const item of jsonAuthTargets) {
    const full = join(home, item.rel);
    const read = readJsonSafe(full);
    if (read.state === "missing") continue;
    if (read.state === "unreadable") {
      unreadableWarnings++;
      checks.push({
        name: `${item.label} (~/${item.rel})`,
        status: "WARN",
        detail: `文件存在但无权读取（${read.error}），未检查`,
      });
      continue;
    }
    if (read.state === "invalid") {
      unreadableWarnings++;
      checks.push({
        name: `${item.label} (~/${item.rel})`,
        status: "WARN",
        detail: "文件存在但非标准 JSON（已跳过解析）",
      });
      continue;
    }
    let summary: string[] = [];
    if (item.mode === "opencode") {
      if (isDict(read.data.provider)) summary = summarizeProviderMap(read.data.provider);
    } else if (item.mode === "claude") {
      if (isDict(read.data.env)) {
        summary = Object.keys(read.data.env)
          .filter((k) => KEY_NAME_RE.test(k))
          .sort()
          .map((k) => `env.${k}`);
      }
    } else {
      summary = summarizeAuthRecords(read.data);
    }
    if (summary.length === 0) continue;
    configuredSources++;
    checks.push({
      name: `${item.label} (~/${item.rel})`,
      status: "OK",
      detail: summary.join(", "),
    });
  }

  const textAuthTargets: Array<{ label: string; rel: string }> = [
    { label: "DeepSeek Harness", rel: ".dsh/.credentials.yaml" },
    { label: "Gemini Env", rel: ".gemini/.env" },
    { label: "Kimi TOML", rel: ".kimi/config.toml" },
  ];
  for (const item of textAuthTargets) {
    const full = join(home, item.rel);
    const read = readTextSafe(full);
    if (read.state === "missing") continue;
    if (read.state === "unreadable") {
      unreadableWarnings++;
      checks.push({
        name: `${item.label} (~/${item.rel})`,
        status: "WARN",
        detail: `文件存在但无权读取（${read.error}），未检查`,
      });
      continue;
    }
    if (read.state !== "ok") continue;
    const keys = scanKeyNamesInText(read.data);
    if (keys.length === 0) continue;
    configuredSources++;
    checks.push({
      name: `${item.label} (~/${item.rel})`,
      status: "OK",
      detail: keys.join(", "),
    });
  }

  const hasWarn = shellAiWarnings > 0 || unreadableWarnings > 0;
  const summaryCheck: Check = {
    name: "agent-auth",
    status: hasWarn ? "WARN" : configuredSources > 0 ? "OK" : "INFO",
    detail:
      configuredSources === 0 && unreadableWarnings === 0
        ? "未发现已配置的 Shell 或 AI Agent 凭据文件（仅脱敏统计键名，零明文输出）"
        : `发现 ${configuredSources} 处凭据/Provider 配置 · 全局 Shell AI Key 暴露 ${shellAiWarnings} 项 · 不可读/异常 ${unreadableWarnings} 项（零明文输出）`,
  };
  return [summaryCheck, ...checks];
}

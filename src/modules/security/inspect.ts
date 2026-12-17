import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { safeGitEnv } from "../../adapters/git.ts";
import { listListeningPorts } from "../../adapters/ports.ts";
import { scanDirectoryForSecrets, scanTextForSecrets } from "../../adapters/secrets.ts";
import { inspectWindowsAcl } from "../../core/acl.ts";
import { expandUser } from "../../core/config.ts";
import { isWindows } from "../../core/platform.ts";
import type { Args } from "../../core/policy.ts";
import { redactSecrets } from "../../core/redact.ts";
import { run } from "../../core/runner.ts";
import type { Check } from "../../core/status.ts";

/** 仅检查 DevKit 配置和状态目录的权限位（Windows 下通过 icacls 校验 ACL），不读取文件内容。 */
export async function permissions(): Promise<Check[]> {
  const rows: Check[] = [];
  for (const name of [".config/devkit", ".local/share/devkit", ".cache/devkit"]) {
    const path = join(homedir(), name);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        rows.push({ name, status: "SKIP", detail: "missing" });
      } else {
        rows.push({ name, status: "ERROR", detail: "unreadable" });
      }
      continue;
    }
    if (isWindows()) {
      if (st.isSymbolicLink()) {
        rows.push({ name, status: "WARN", detail: "期望目录，实际是符号链接" });
        continue;
      }
      const acl = await inspectWindowsAcl(path);
      rows.push({
        name,
        status: acl.status === "private" ? "OK" : acl.status === "broad" ? "WARN" : "INFO",
        detail: acl.detail,
      });
      continue;
    }
    const mode = st.mode & 0o777;
    let isDir = false;
    try {
      isDir = statSync(path).isDirectory();
    } catch {}
    rows.push({
      name,
      status: mode & 0o077 || st.isSymbolicLink() || !isDir ? "WARN" : "OK",
      detail: `0o${mode.toString(8)}`,
    });
  }
  return rows;
}

/** 只读列出本机监听中的 TCP 端口与进程，标出绑定在所有网卡的暴露风险；支持 --port 精准过滤。 */
export async function ports(args: Args = {}): Promise<Check[]> {
  const items = await listListeningPorts();
  if (items === null) {
    return [
      {
        name: "ports",
        status: "SKIP",
        detail: "未检测到 lsof/ss/netstat，无法列出监听端口",
      },
    ];
  }
  const filterPort = typeof args.port === "number" ? args.port : undefined;
  const filtered = filterPort !== undefined ? items.filter((p) => p.port === filterPort) : items;

  if (filtered.length === 0) {
    return [
      {
        name: filterPort !== undefined ? `:${filterPort}` : "ports",
        status: "OK",
        detail:
          filterPort !== undefined
            ? `端口 :${filterPort} 当前未被本机进程监听`
            : "当前无本机监听 TCP 端口",
      },
    ];
  }

  const rows: Check[] = [];
  for (const p of filtered) {
    const tag = p.serviceHint ? `[${p.serviceHint}] ` : "";
    let cmdExtra = "";
    if (filterPort !== undefined && !isWindows() && p.pid > 0) {
      const ps = await run(["ps", "-o", "args=", "-p", String(p.pid)], { timeoutMs: 2000 });
      const rawCmd = ps.code === 0 ? ps.stdout.trim() : "";
      if (rawCmd) {
        const scrubbed = redactSecrets(rawCmd).replace(
          /((?:--?)?(?:pass(?:word)?|token|secret|api[-_]?key|auth)[=:\s]+)([^\s'"]+)/gi,
          "$1[REDACTED]",
        );
        cmdExtra = ` · ${scrubbed.slice(0, 100)}`;
      }
    }
    const detail = `${tag}${p.command} (PID ${p.pid}) · ${p.bind}:${p.port}${cmdExtra}`;
    if (p.exposed) {
      rows.push({
        name: `:${p.port}`,
        status: "WARN",
        detail: `${detail} [全网卡暴露]`,
        hint: "如仅本地开发使用，建议绑定到 127.0.0.1",
      });
    } else {
      rows.push({ name: `:${p.port}`, status: "OK", detail });
    }
  }
  return rows;
}

/** 离线只读扫描指定目录中的疑似硬编码凭据，仅输出脱敏摘要与行号。 */
export function secrets(args: Args): Check[] {
  const root = expandUser(args.root ?? ".");
  const { findings, filesScanned, truncated, rootError, readErrors, skipped } =
    scanDirectoryForSecrets(root);

  if (rootError) {
    return [
      {
        name: "secrets",
        status: "ERROR",
        detail: `${rootError}: ${args.root ?? "."}`,
        hint: "请检查 --root 路径是否存在且具有读取权限",
      },
    ];
  }

  const limitIssues: string[] = [];
  if (readErrors > 0) limitIssues.push(`${readErrors} 个路径读取失败`);
  if (skipped.depthLimit > 0) limitIssues.push(`${skipped.depthLimit} 个目录超出扫描深度上限`);
  if (truncated) limitIssues.push("发现数量达到单次上限（100）");

  const skipSummaryParts: string[] = [];
  if (skipped.tooLarge > 0) skipSummaryParts.push(`超大文件 ${skipped.tooLarge}`);
  if (skipped.binary > 0) skipSummaryParts.push(`二进制 ${skipped.binary}`);
  if (skipped.symlinks > 0) skipSummaryParts.push(`软链 ${skipped.symlinks}`);
  if (skipped.longLines > 0) skipSummaryParts.push(`超长行 ${skipped.longLines}`);
  if (skipped.placeholders > 0) skipSummaryParts.push(`占位符行 ${skipped.placeholders}`);
  const skipNote = skipSummaryParts.length > 0 ? `；跳过 ${skipSummaryParts.join("、")}` : "";

  if (findings.length === 0) {
    if (limitIssues.length > 0) {
      return [
        {
          name: "secrets",
          status: "WARN",
          detail: `已扫描 ${filesScanned} 个文本文件，但扫描不完整（${limitIssues.join("，")}）${skipNote}`,
          hint: "请排查权限或缩小 --root 范围后复查",
        },
      ];
    }
    if (filesScanned === 0) {
      return [
        {
          name: "secrets",
          status: "SKIP",
          detail: `无可检查文本文件（已扫描 0 个文件${skipNote}）`,
        },
      ];
    }
    return [
      {
        name: "secrets",
        status: "OK",
        detail: `已扫描 ${filesScanned} 个文本文件，未发现高置信度明文凭据（不代表完整审计${skipNote}）`,
      },
    ];
  }

  const rows: Check[] = findings.map((f) => ({
    name: `${f.file}:${f.line}`,
    status: "WARN",
    detail: `[${f.kind}] 命中敏感凭据规则（原行预览已省略）`,
    hint: "确认是否为真实凭据；如是请立即轮换并改用环境变量或凭据库",
  }));
  if (limitIssues.length > 0) {
    rows.push({
      name: "incomplete",
      status: "WARN",
      detail: `扫描不完整（${limitIssues.join("，")}），请缩小 --root 目录范围复查`,
    });
  }
  return rows;
}

/** Parse `git diff --cached --unified=0` added lines and scan with `scanTextForSecrets`. */
export function scanStagedDiffText(diffText: string): {
  findings: Array<{ file: string; line: number; kind: string }>;
  addedLines: number;
} {
  const findings: Array<{ file: string; line: number; kind: string }> = [];
  let currentFile = "";
  let currentLine = 0;
  let addedLines = 0;

  for (const raw of diffText.split(/\r?\n/)) {
    if (raw.startsWith("+++ b/")) {
      currentFile = raw.slice(6).trim();
      continue;
    }
    if (raw.startsWith("+++ ")) {
      currentFile = "";
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      currentLine = Number(hunk[1]);
      continue;
    }
    if (raw.startsWith("+") && !raw.startsWith("+++") && currentFile) {
      addedLines++;
      const lineText = raw.slice(1);
      for (const f of scanTextForSecrets(currentFile, lineText)) {
        findings.push({ file: currentFile, line: currentLine, kind: f.kind });
      }
      currentLine++;
    }
  }
  return { findings, addedLines };
}

/** 离线只读扫描 Git 暂存区新增行中的疑似明文凭据（不输出原行内容）。 */
export async function stagedSecrets(args: Args): Promise<Check[]> {
  const root = expandUser(args.root ?? ".");
  const res = await run(["git", "diff", "--cached", "--unified=0", "--no-color"], {
    cwd: root,
    env: safeGitEnv(),
    timeoutMs: 10_000,
  });
  if (res.missing) {
    return [{ name: "staged", status: "ERROR", detail: "未检测到 git 可执行文件" }];
  }
  if (res.code !== 0) {
    return [
      {
        name: "staged",
        status: "ERROR",
        detail: `无法读取 Git 暂存区（${root} 可能不是 Git 仓库）`,
        hint: "请在 Git 仓库目录内运行，或通过 --root 指定仓库路径",
      },
    ];
  }
  const { findings, addedLines } = scanStagedDiffText(res.stdout);
  if (addedLines === 0) {
    return [{ name: "staged", status: "SKIP", detail: "当前暂存区无新增内容" }];
  }
  if (findings.length === 0) {
    return [
      {
        name: "staged",
        status: "OK",
        detail: `已扫描暂存区 ${addedLines} 行新增内容，未发现高置信度明文凭据`,
      },
    ];
  }
  return findings.map((f) => ({
    name: `${f.file}:${f.line}`,
    status: "WARN",
    detail: `[${f.kind}] 暂存区命中敏感凭据规则（原行预览已省略）`,
    hint: "请先取消暂存并移除明文凭据后再提交（git reset HEAD <file>）",
  }));
}

/** 离线只读检查本机敏感 dotfiles 权限与明文凭据线索（绝不输出凭据原值）。 */
export async function dotfiles(home = process.env.HOME || homedir()): Promise<Check[]> {
  const targets: ReadonlyArray<{
    rel: string;
    checkMode: boolean;
    scanSecrets: boolean;
    expectDir?: boolean;
  }> = [
    { rel: ".ssh", checkMode: true, scanSecrets: false, expectDir: true },
    { rel: ".netrc", checkMode: true, scanSecrets: true },
    { rel: ".npmrc", checkMode: true, scanSecrets: true },
    { rel: ".pypirc", checkMode: true, scanSecrets: true },
    { rel: ".docker/config.json", checkMode: true, scanSecrets: false },
    { rel: ".gitconfig", checkMode: false, scanSecrets: true },
  ];

  const rows: Check[] = [];
  for (const item of targets) {
    const full = join(home, item.rel);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(full);
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === "ENOENT") continue;
      rows.push({ name: item.rel, status: "ERROR", detail: "无法读取路径元信息" });
      continue;
    }

    const issues: string[] = [];
    if (item.checkMode) {
      if (isWindows()) {
        const acl = await inspectWindowsAcl(full);
        if (acl.status === "broad") issues.push(`ACL 过宽 (${acl.detail})`);
      } else {
        const mode = st.mode & 0o777;
        if (mode & 0o077) issues.push(`权限过宽 (0o${mode.toString(8)})`);
      }
    }

    if (item.scanSecrets && st.isFile() && st.size > 0 && st.size <= 512 * 1024) {
      try {
        const findings = scanTextForSecrets(item.rel, readFileSync(full, "utf8"));
        if (findings.length > 0) {
          const kinds = [...new Set(findings.map((f) => f.kind))].join(",");
          issues.push(`疑似明文凭据 (${kinds}，共 ${findings.length} 处)`);
        }
      } catch {
        issues.push("文件内容无法读取");
      }
    }

    if (item.rel === ".ssh" && st.isDirectory()) {
      try {
        for (const name of readdirSync(full)) {
          if (!name.startsWith("id_") || name.endsWith(".pub")) continue;
          const keyPath = join(full, name);
          const kst = lstatSync(keyPath);
          if (!kst.isFile()) continue;
          if (!isWindows() && (kst.mode & 0o077) !== 0) {
            issues.push(`${name} 权限过宽 (0o${(kst.mode & 0o777).toString(8)})`);
          }
        }
      } catch {}
    }

    if (issues.length > 0) {
      rows.push({
        name: item.rel,
        status: "WARN",
        detail: issues.join(" · "),
        hint: "建议收紧权限至 0600/0700 并改用凭据助手或环境变量",
      });
    } else {
      rows.push({ name: item.rel, status: "OK", detail: "权限与静态凭据线索均正常" });
    }
  }

  return rows.length > 0
    ? rows
    : [{ name: "dotfiles", status: "SKIP", detail: "未发现常见敏感 dotfiles" }];
}

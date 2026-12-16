import { lstatSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { listListeningPorts } from "../../adapters/ports.ts";
import { scanDirectoryForSecrets } from "../../adapters/secrets.ts";
import { inspectWindowsAcl } from "../../core/acl.ts";
import { expandUser } from "../../core/config.ts";
import { isWindows } from "../../core/platform.ts";
import type { Args } from "../../core/policy.ts";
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
        ...(acl.status === "broad"
          ? { hint: `建议收敛目录 ACL（如 icacls "${path}" /inheritance:r）` }
          : {}),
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

/** 只读列出本机监听中的 TCP 端口与进程，标出绑定在所有网卡的暴露风险。 */
export async function ports(): Promise<Check[]> {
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
  if (items.length === 0) {
    return [{ name: "ports", status: "OK", detail: "当前无本机监听 TCP 端口" }];
  }
  return items.map((p) => {
    const tag = p.serviceHint ? `[${p.serviceHint}] ` : "";
    const detail = `${tag}${p.command} (PID ${p.pid}) · ${p.bind}:${p.port}`;
    if (p.exposed) {
      return {
        name: `:${p.port}`,
        status: "WARN",
        detail: `${detail} [全网卡暴露]`,
        hint: "如仅本地开发使用，建议绑定到 127.0.0.1",
      };
    }
    return { name: `:${p.port}`, status: "OK", detail };
  });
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

import { lstatSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { listListeningPorts } from "../../adapters/ports.ts";
import { scanDirectoryForSecrets } from "../../adapters/secrets.ts";
import { expandUser } from "../../core/config.ts";
import type { Args } from "../../core/policy.ts";
import type { Check } from "../../core/status.ts";

/** 仅检查 DevKit 配置和状态目录的权限位，不读取文件内容。 */
export function permissions(): Check[] {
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
        detail: "未检测到 lsof，无法列出监听端口",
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
  const { findings, filesScanned, truncated } = scanDirectoryForSecrets(root);
  if (findings.length === 0) {
    return [
      {
        name: "secrets",
        status: "OK",
        detail: `已扫描 ${filesScanned} 个文本文件，未发现高置信度明文凭据（不代表完整审计）`,
      },
    ];
  }
  const rows: Check[] = findings.map((f) => ({
    name: `${f.file}:${f.line}`,
    status: "WARN",
    detail: `[${f.kind}] ${f.preview}`,
    hint: "确认是否为真实凭据；如是请立即轮换并改用环境变量或凭据库",
  }));
  if (truncated) {
    rows.push({
      name: "truncated",
      status: "INFO",
      detail: "发现数量达到单次上限（100），请缩小 --root 目录范围复查",
    });
  }
  return rows;
}

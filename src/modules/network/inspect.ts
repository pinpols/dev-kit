import { readFileSync } from "node:fs";
import { isWindows } from "../../core/platform.ts";
import type { Check } from "../../core/status.ts";

/** 仅显示代理环境变量是否设置，不解析地址或发起网络请求。 */
export function proxy(): Check[] {
  return ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"].map((name) => ({
    name,
    status: "INFO",
    detail: process.env[name] || process.env[name.toLowerCase()] ? "set" : "unset",
  }));
}

/** Parse POSIX /etc/resolv.conf offline without making any network calls. */
export function parseResolvConf(text: string): Check[] {
  const nameservers: string[] = [];
  const search: string[] = [];
  let domain = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/[;#].*$/, "").trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    const key = parts[0];
    if (key === "nameserver" && parts[1]) {
      nameservers.push(parts[1]);
    } else if (key === "search" && parts.length > 1) {
      search.push(...parts.slice(1));
    } else if (key === "domain" && parts[1]) {
      domain = parts[1];
    }
  }
  if (nameservers.length === 0) {
    return [
      {
        name: "nameservers",
        status: "WARN",
        detail: "未在 resolv.conf 中找到 nameserver 配置",
        hint: "检查系统网络设置或 DHCP/VPN DNS 分配",
      },
    ];
  }
  const rows: Check[] = [
    {
      name: "nameservers",
      status: "OK",
      detail: `${nameservers.length} configured (${nameservers.join(", ")})`,
    },
  ];
  if (search.length > 0) {
    rows.push({ name: "search", status: "INFO", detail: search.join(" ") });
  }
  if (domain) {
    rows.push({ name: "domain", status: "INFO", detail: domain });
  }
  return rows;
}

/** 离线只读检查本机 DNS 配置文件（不发起任何网络解析）。 */
export function dns(resolvPath = "/etc/resolv.conf"): Check[] {
  if (isWindows()) {
    return [
      {
        name: "dns",
        status: "INFO",
        detail: "Windows DNS 配置未离线解析（离线模式不发起网络查询）",
      },
    ];
  }
  try {
    return parseResolvConf(readFileSync(resolvPath, "utf8"));
  } catch {
    return [
      {
        name: "dns",
        status: "WARN",
        detail: `无法读取 ${resolvPath}（离线模式不发起网络查询）`,
      },
    ];
  }
}

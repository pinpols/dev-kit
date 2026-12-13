import type { Check } from "../../core/status.ts";

/** 仅显示代理环境变量是否设置，不解析地址或发起网络请求。 */
export function proxy(): Check[] {
  return ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"].map((name) => ({
    name,
    status: "INFO",
    detail: process.env[name] || process.env[name.toLowerCase()] ? "set" : "unset",
  }));
}

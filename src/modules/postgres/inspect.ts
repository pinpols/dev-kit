import type { Check } from "../../core/status.ts";
import { inspectPath } from "../package/inspect.ts";

/** 只检查客户端工具路径，不读取连接配置或连接数据库。 */
export function clientTools(): Check[] {
  return inspectPath(["psql", "pg_dump", "pg_restore", "pg_isready"]);
}

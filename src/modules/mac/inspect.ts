import { statfsSync } from "node:fs";
import { homedir, machine, release, type } from "node:os";
import { formatBytes, scanDevCaches } from "../../adapters/disk.ts";
import { run, which } from "../../core/runner.ts";
import type { Check } from "../../core/status.ts";

/** 显示系统架构及 HOME 所在磁盘可用空间。 */
export function machineInfo(): Check[] {
  const sysname = type();
  const fs = statfsSync(homedir());
  const free = Number(fs.bavail) * Number(fs.bsize);
  const total = Number(fs.blocks) * Number(fs.bsize);
  return [
    {
      name: "OS",
      status: sysname === "Darwin" ? "OK" : "SKIP",
      detail: `${sysname} ${release()} ${machine()}`,
    },
    {
      name: "disk",
      status: free < total / 10 ? "WARN" : "OK",
      detail: `${Math.floor(free / 1024 ** 2)} MiB free`,
    },
  ];
}

const LARGE_CACHE_BYTES = 2 * 1024 ** 3; // 2 GB

/** 只读按体积排行盘点常见开发缓存大户（绝不自动删除）。 */
export async function devCaches(): Promise<Check[]> {
  const items = await scanDevCaches();
  if (items.length === 0) {
    return [{ name: "disk", status: "SKIP", detail: "未检测到常见开发缓存目录" }];
  }
  const total = items.reduce((sum, i) => sum + i.bytes, 0);
  const rows: Check[] = items.map((item) => {
    const large = item.bytes >= LARGE_CACHE_BYTES;
    const pct = total > 0 ? Math.round((item.bytes / total) * 100) : 0;
    const detail = `${formatBytes(item.bytes)} (${pct}%) · ${item.path}`;
    return large
      ? { name: item.name, status: "WARN", detail, hint: item.cleanupHint }
      : { name: item.name, status: "OK", detail };
  });
  rows.push({
    name: "total",
    status: "INFO",
    detail: `已扫描 ${items.length} 个开发缓存目录，合计 ${formatBytes(total)}`,
  });
  return rows;
}

const MIDDLEWARE_HINTS: ReadonlyArray<[RegExp, string]> = [
  [/postgres|pgvector|timescale/i, "PostgreSQL"],
  [/valkey|redis/i, "Valkey/Redis"],
  [/kafka|redpanda/i, "Kafka"],
  [/minio/i, "MinIO"],
];

export function parseDockerPs(raw: string): Check[] {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return [{ name: "docker", status: "OK", detail: "当前没有本机容器" }];
  }
  const rows: Check[] = lines.map((line) => {
    const [name = "?", image = "?", statusText = "?", ports = ""] = line.split("\t");
    const kind = MIDDLEWARE_HINTS.find(([re]) => re.test(`${name} ${image}`))?.[1];
    const running = /^Up\b/i.test(statusText);
    const unhealthy = /\(unhealthy\)/i.test(statusText);
    const status = unhealthy ? "ERROR" : running ? "OK" : "WARN";
    const tag = kind ? `[${kind}] ` : "";
    const portPart = ports ? ` · ${ports}` : "";
    const detail = `${tag}${image} · ${statusText}${portPart}`;
    const hint = unhealthy
      ? `容器不健康，可运行 docker logs --tail 50 ${name} 排查`
      : !running
        ? "已停止容器可按需 docker start <name> 启动，或 docker container prune 批量清理"
        : undefined;
    return hint ? { name, status, detail, hint } : { name, status, detail };
  });
  const rank = (s: string) => (s === "ERROR" ? 0 : s === "OK" ? 1 : 2);
  rows.sort((a, b) => rank(a.status) - rank(b.status));
  return rows;
}

/** 只读查看本机 Docker 容器（识别 PG / Valkey / Kafka / MinIO 状态与端口）。 */
export async function containers(): Promise<Check[]> {
  if (!which("docker")) {
    return [{ name: "docker", status: "SKIP", detail: "未安装 docker CLI" }];
  }
  const res = await run(
    ["docker", "ps", "-a", "--format", "{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}"],
    { timeoutMs: 5000 },
  );
  if (res.missing || res.timedOut || res.aborted || res.code !== 0) {
    return [
      {
        name: "docker",
        status: "SKIP",
        detail: "Docker Daemon 未运行或无权访问",
        hint: "请先启动 Docker Desktop / OrbStack / Colima",
      },
    ];
  }
  return parseDockerPs(res.stdout);
}

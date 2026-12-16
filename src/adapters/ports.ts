/**
 * Read-only listening TCP port inspector:
 * - macOS/Linux: `lsof` (with Linux `ss` fallback)
 * - Windows: `netstat -ano -p tcp`
 * Purely diagnostic: never kills processes or modifies sockets.
 */
import { isWindows } from "../core/platform.ts";
import { run, which } from "../core/runner.ts";

export interface ListeningPort {
  port: number;
  pid: number;
  command: string;
  bind: string;
  exposed: boolean;
  serviceHint: string | null;
}

const KNOWN_PORTS: Readonly<Record<number, string>> = {
  3000: "Web/Node",
  5173: "Vite",
  5432: "PostgreSQL",
  6379: "Valkey/Redis",
  8080: "Spring/HTTP",
  8081: "HTTP",
  9000: "MinIO API",
  9001: "MinIO Console",
  9092: "Kafka",
  15432: "PostgreSQL",
  15433: "PostgreSQL",
  16379: "Valkey/Redis",
  19092: "Kafka",
  29092: "Kafka",
};

const WILDCARD_BINDS = new Set(["*", "0.0.0.0", "::", "[::]"]);

export function isExposedBind(bind: string): boolean {
  return WILDCARD_BINDS.has(bind.trim());
}

/**
 * Parse `lsof -nP -iTCP -sTCP:LISTEN` output into deduplicated ListeningPort[].
 * Example line:
 *   java      12345 user   42u  IPv6 0x... 0t0  TCP *:8080 (LISTEN)
 *   postgres  23456 user    8u  IPv4 0x... 0t0  TCP 127.0.0.1:5432 (LISTEN)
 */
export function parseLsofListen(raw: string): ListeningPort[] {
  const seen = new Set<string>();
  const out: ListeningPort[] = [];
  for (const line of raw.split(/\r?\n/).slice(1)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const cols = trimmed.split(/\s+/);
    if (cols.length < 9) continue;
    const command = cols[0] ?? "";
    const pid = Number(cols[1]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    // Find the `host:port` token right before `(LISTEN)` or at the end
    const nameToken = cols.find((c) => /:\d+$/.test(c));
    if (!nameToken) continue;
    const sep = nameToken.lastIndexOf(":");
    const bind = nameToken.slice(0, sep);
    const port = Number(nameToken.slice(sep + 1));
    if (!Number.isInteger(port) || port <= 0) continue;
    const key = `${port}:${pid}:${bind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      port,
      pid,
      command,
      bind,
      exposed: isExposedBind(bind),
      serviceHint: KNOWN_PORTS[port] ?? null,
    });
  }
  out.sort((a, b) => a.port - b.port || a.pid - b.pid);
  return out;
}

/**
 * Parse Linux `ss -ltnp` output into deduplicated ListeningPort[].
 * Example line:
 *   LISTEN 0 128 0.0.0.0:5432 0.0.0.0:* users:(("postgres",pid=1234,fd=5))
 */
export function parseSsListen(raw: string): ListeningPort[] {
  const seen = new Set<string>();
  const out: ListeningPort[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("LISTEN")) continue;
    const cols = trimmed.split(/\s+/);
    const local = cols[3];
    if (!local) continue;
    const sep = local.lastIndexOf(":");
    if (sep < 0) continue;
    const bind = local.slice(0, sep);
    const port = Number(local.slice(sep + 1));
    if (!Number.isInteger(port) || port <= 0) continue;
    const rest = cols.slice(5).join(" ");
    const cmdMatch = /\("([^"]+)"/.exec(rest);
    const pidMatch = /pid=(\d+)/.exec(rest);
    const command = cmdMatch?.[1] ?? "unknown";
    const pid = pidMatch ? Number(pidMatch[1]) : 0;
    const key = `${port}:${pid}:${bind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      port,
      pid,
      command,
      bind,
      exposed: isExposedBind(bind),
      serviceHint: KNOWN_PORTS[port] ?? null,
    });
  }
  out.sort((a, b) => a.port - b.port || a.pid - b.pid);
  return out;
}

/**
 * Parse Windows `netstat -ano -p tcp` output into deduplicated ListeningPort[].
 * Example line:
 *   TCP    0.0.0.0:5432           0.0.0.0:0              LISTENING       1234
 *   TCP    [::]:8080              [::]:0                 LISTENING       5678
 */
export function parseNetstatListen(raw: string): ListeningPort[] {
  const seen = new Set<string>();
  const out: ListeningPort[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.toUpperCase().startsWith("TCP")) continue;
    const cols = trimmed.split(/\s+/);
    if (cols.length < 5) continue;
    if ((cols[3] ?? "").toUpperCase() !== "LISTENING") continue;
    const local = cols[1] ?? "";
    const sep = local.lastIndexOf(":");
    if (sep < 0) continue;
    const bind = local.slice(0, sep);
    const port = Number(local.slice(sep + 1));
    const pid = Number(cols[4]);
    if (!Number.isInteger(port) || port <= 0 || !Number.isInteger(pid) || pid < 0) continue;
    const key = `${port}:${pid}:${bind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      port,
      pid,
      command: "tcp",
      bind,
      exposed: isExposedBind(bind),
      serviceHint: KNOWN_PORTS[port] ?? null,
    });
  }
  out.sort((a, b) => a.port - b.port || a.pid - b.pid);
  return out;
}

export async function listListeningPorts(): Promise<ListeningPort[] | null> {
  if (isWindows()) {
    const res = await run(["netstat", "-ano", "-p", "tcp"], { timeoutMs: 5000 });
    if (res.missing || res.timedOut || res.aborted || res.code !== 0) return null;
    return parseNetstatListen(res.stdout);
  }
  if (which("lsof")) {
    const res = await run(["lsof", "-nP", "-iTCP", "-sTCP:LISTEN"], { timeoutMs: 5000 });
    // lsof exits 1 when there are zero matching sockets (normal on quiet machines)
    if (res.missing || res.timedOut || res.aborted) return null;
    if (res.code !== 0 && res.code !== 1) return null;
    return parseLsofListen(res.stdout);
  }
  if (which("ss")) {
    const res = await run(["ss", "-ltnp"], { timeoutMs: 5000 });
    if (res.missing || res.timedOut || res.aborted || res.code !== 0) return null;
    return parseSsListen(res.stdout);
  }
  return null;
}

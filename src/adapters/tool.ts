/**
 * Shared external CLI tool probe adapter with per-run memoization.
 *
 * Ensures multiple modules (agent, package, java, git, postgres, doctor) probe
 * external tools through `core/runner.ts` without spawning duplicate subprocesses
 * or leaking credentials.
 */
import { run, which } from "../core/runner.ts";

export interface ToolProbe {
  name: string;
  available: boolean;
  path: string | null;
  version: string | null;
  error: string | null;
}

export interface ToolProbeOptions {
  versionArgs?: string[];
  timeoutMs?: number;
  signal?: AbortSignal;
  env?: Record<string, string>;
}

/**
 * Probe a CLI tool via `which` and an optional version command.
 * Never throws for missing tools; missing tools yield `available: false`.
 */
export async function probeTool(name: string, opts: ToolProbeOptions = {}): Promise<ToolProbe> {
  const path = which(name);
  if (!path) {
    return { name, available: false, path: null, version: null, error: null };
  }

  const versionArgs = opts.versionArgs;
  if (!versionArgs || versionArgs.length === 0) {
    return { name, available: true, path, version: null, error: null };
  }

  const res = await run([path, ...versionArgs], {
    timeoutMs: opts.timeoutMs ?? 5000,
    signal: opts.signal,
    env: opts.env,
    maxOutput: 16 * 1024,
  });

  if (res.timedOut) {
    return { name, available: true, path, version: null, error: "version probe timed out" };
  }
  const firstLine = (res.stdout || res.stderr)
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean);

  return {
    name,
    available: true,
    path,
    version: firstLine ?? null,
    error: res.code === 0 ? null : `exit ${res.code ?? "signal"}`,
  };
}

/** Per-invocation memoizer so cross-module checks don't repeat identical probes. */
export class ToolProbeCache {
  private readonly cache = new Map<string, Promise<ToolProbe>>();

  probe(name: string, opts: ToolProbeOptions = {}): Promise<ToolProbe> {
    const key = `${name}\0${(opts.versionArgs ?? []).join("\0")}`;
    const existing = this.cache.get(key);
    if (existing) return existing;
    const pending = probeTool(name, opts);
    this.cache.set(key, pending);
    return pending;
  }

  clear(): void {
    this.cache.clear();
  }
}

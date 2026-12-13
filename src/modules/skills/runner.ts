/**
 * Skills engine process runner. Port of devkit/modules/skills/runner.py,
 * built on core/runner.ts (the only place that spawns processes).
 *
 * Semantics kept from Python: no shell, new process group, whole group killed on
 * timeout, `timeout` floor of 0.1s, exit_code null on timeout, a start failure is
 * reported as `error` text (never thrown), signals map to negative exit codes.
 */
import { constants } from "node:os";
import { run } from "../../core/runner.ts";

const ACTIVE = new Set<AbortController>();

/** Terminate child process groups started by this process (Ctrl-C path). */
export function terminateActive(): void {
  for (const controller of [...ACTIVE]) controller.abort();
}

export interface ProcessResult {
  argv: string[];
  exit_code: number | null;
  stdout: Uint8Array;
  stderr: Uint8Array;
  elapsed_ms: number;
  timed_out: boolean;
  error: string;
  env_keys: string[];
  /** true when core/runner dropped output beyond its per-stream cap. */
  truncated: boolean;
  /** true when the run was ended by terminateActive()/an abort signal. */
  interrupted: boolean;
}

export const stderrText = (proc: ProcessResult): string =>
  Buffer.from(proc.stderr).toString("utf8");

export function makeProcessResult(
  init: Partial<ProcessResult> & { argv: string[] },
): ProcessResult {
  return {
    exit_code: null,
    stdout: new Uint8Array(),
    stderr: new Uint8Array(),
    elapsed_ms: 0,
    timed_out: false,
    error: "",
    env_keys: [],
    truncated: false,
    interrupted: false,
    ...init,
  };
}

export interface RunProcessOptions {
  /** seconds */
  timeout: number;
  cwd?: string | null;
  env?: Record<string, string> | null;
  signal?: AbortSignal;
  maxOutput?: number;
}

/** Same shape as Python's RunFn: tests inject fakes with this signature. */
export type RunFn = (argv: string[], options: RunProcessOptions) => Promise<ProcessResult>;

function signalNumber(name: string | null): number | null {
  if (!name) return null;
  const value = (constants.signals as Record<string, number>)[name];
  return value === undefined ? null : value;
}

export async function runProcess(
  argv: string[],
  options: RunProcessOptions,
): Promise<ProcessResult> {
  const started = performance.now();
  const elapsed = () => Math.trunc(performance.now() - started);
  const controller = new AbortController();
  ACTIVE.add(controller);
  const forward = () => controller.abort();
  if (options.signal?.aborted) forward();
  options.signal?.addEventListener("abort", forward, { once: true });
  try {
    const result = await run(argv, {
      timeoutMs: Math.max(0.1, options.timeout) * 1000,
      cwd: options.cwd ?? undefined,
      env: options.env ?? undefined,
      signal: controller.signal,
      maxOutput: options.maxOutput,
    });
    if (result.missing) {
      return makeProcessResult({
        argv,
        elapsed_ms: elapsed(),
        error: `[Errno 2] No such file or directory: '${argv[0] ?? ""}'`,
      });
    }
    const signum = signalNumber(result.signal);
    let exitCode = result.code;
    if (exitCode !== null && signum !== null) exitCode = -signum;
    if (exitCode === null && !result.timedOut && !result.aborted && signum !== null) {
      exitCode = -signum;
    }
    return makeProcessResult({
      argv,
      exit_code: result.timedOut || result.aborted ? null : exitCode,
      stdout: result.stdoutBytes,
      stderr: new TextEncoder().encode(result.stderr),
      elapsed_ms: elapsed(),
      timed_out: result.timedOut,
      truncated: result.truncated,
      interrupted: result.aborted,
    });
  } finally {
    ACTIVE.delete(controller);
    options.signal?.removeEventListener("abort", forward);
  }
}

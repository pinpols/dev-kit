/**
 * The only way to start an external command (AGENTS.md): argument array, no
 * shell, timeout, AbortSignal, output cap and process-group termination.
 */
import { createCombinedAbortSignal } from "./abort.ts";
import { TailByteBuffer } from "./buffer.ts";
import { sanitizeEnv } from "./env.ts";
import { isWindows, killTreeCommand } from "./platform.ts";

export interface RunOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Per-stream cap in bytes; excess is dropped and `truncated` is set. */
  maxOutput?: number;
  env?: Record<string, string>;
  /** Extra env var names allowed through default secret sanitization. */
  allowEnv?: readonly string[];
  cwd?: string;
  stdin?: string;
}

export interface RunResult {
  code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  stdoutBytes: Uint8Array;
  timedOut: boolean;
  aborted: boolean;
  truncated: boolean;
  /** true when the executable could not be started. */
  missing: boolean;
}

async function drain(stream: ReadableStream<Uint8Array>, cap: number) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  for await (const chunk of stream) {
    if (size >= cap) {
      truncated = true;
      continue;
    }
    const room = cap - size;
    if (chunk.length > room) {
      chunks.push(chunk.subarray(0, room));
      size += room;
      truncated = true;
    } else {
      chunks.push(chunk);
      size += chunk.length;
    }
  }
  return { bytes: Buffer.concat(chunks), truncated };
}

async function drainTail(stream: ReadableStream<Uint8Array>, cap: number) {
  const tail = new TailByteBuffer(cap);
  for await (const chunk of stream) tail.push(chunk);
  return { bytes: tail.toBuffer(), truncated: tail.truncated };
}

export async function run(argv: string[], options: RunOptions = {}): Promise<RunResult> {
  const cap = options.maxOutput ?? 16 * 1024 * 1024;
  let proc: ReturnType<typeof Bun.spawn>;
  const cleanEnv = sanitizeEnv(options.env ?? process.env, { allow: options.allowEnv });
  const win = isWindows();
  const spawnArgv =
    win && /\.(cmd|bat)$/i.test(argv[0] ?? "") ? ["cmd.exe", "/d", "/c", ...argv] : argv;
  try {
    proc = Bun.spawn(spawnArgv, {
      detached: !win,
      cwd: options.cwd,
      env: cleanEnv,
      stdin: options.stdin === undefined ? "ignore" : new TextEncoder().encode(options.stdin),
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch {
    return {
      code: null,
      signal: null,
      stdout: "",
      stderr: "",
      stdoutBytes: new Uint8Array(),
      timedOut: false,
      aborted: false,
      truncated: false,
      missing: true,
    };
  }
  const killGroup = () => {
    const winKill = killTreeCommand(proc.pid);
    if (winKill) {
      try {
        Bun.spawnSync(winKill, { stdout: "ignore", stderr: "ignore" });
        return;
      } catch {}
    }
    try {
      process.kill(-proc.pid, "SIGKILL");
    } catch {
      try {
        proc.kill("SIGKILL");
      } catch {}
    }
  };
  const combined = createCombinedAbortSignal(options.signal, { timeoutMs: options.timeoutMs });
  const onAbort = () => killGroup();
  if (combined.signal.aborted) onAbort();
  combined.signal.addEventListener("abort", onAbort, { once: true });
  try {
    const [out, err] = await Promise.all([
      drain(proc.stdout as ReadableStream<Uint8Array>, cap),
      drainTail(proc.stderr as ReadableStream<Uint8Array>, cap),
    ]);
    const code = await proc.exited;
    const timedOut = combined.isTimedOut();
    const aborted = combined.signal.aborted && !timedOut;
    // A killed leader may leave grandchildren holding nothing; sweep the group.
    if (timedOut || aborted) killGroup();
    return {
      code: timedOut || aborted ? null : code,
      signal:
        proc.signalCode === null || proc.signalCode === undefined ? null : String(proc.signalCode),
      stdout: out.bytes.toString("utf8"),
      stderr: err.bytes.toString("utf8"),
      stdoutBytes: out.bytes,
      timedOut,
      aborted,
      truncated: out.truncated || err.truncated,
      missing: false,
    };
  } finally {
    combined.signal.removeEventListener("abort", onAbort);
    combined.cleanup();
  }
}

/** Resolve an executable on PATH without running it. */
export function which(name: string): string | null {
  return Bun.which(name);
}

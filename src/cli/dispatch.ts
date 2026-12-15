import { expandUser, loadConfig } from "../core/config.ts";
import { DatabaseError } from "../core/db.ts";
import { InterruptedError, throwIfAborted } from "../core/interrupt.ts";
import { type Args, authorize, type Confirm } from "../core/policy.ts";
import { redactSecrets } from "../core/redact.ts";
import { failure, printable, type Result, toJson, UsageError } from "../core/result.ts";
import { VERSION } from "../version.ts";
import { writeErr, writeOut } from "./output.ts";
import { parse } from "./parse.ts";
import type { Registry } from "./registry.ts";
import type { CommandSpec, Ctx } from "./spec.ts";

export { VERSION };

export function configure(args: Args): void {
  args.plain = args.plain || !process.stdout.isTTY || process.env.TERM === "dumb";
  const has = (k: string) => Object.hasOwn(args, k);
  if (!has("dbPath") && !has("outputDir")) return;
  const config = loadConfig();
  if (has("dbPath")) {
    args.explicitTarget = args.dbPath !== undefined;
    args.dbPath = args.dbPath ?? config.storage!.db_path;
    args.busyTimeoutMs = config.storage!.busy_timeout_ms;
  }
  if (has("outputDir")) {
    args.explicitOutput = args.outputDir !== undefined;
    args.outputDir = args.outputDir ?? config.report!.output_dir;
  }
  if (has("jobs")) {
    const scan = config.scan!;
    args.jobs = args.jobs || scan.jobs;
    if (args.jobs > 32) throw new UsageError("--jobs 必须介于 1 和 32");
    args.timeout = args.timeout || scan.timeout_seconds;
    args.cacheTtlDays = args.cacheTtlDays || scan.cache_ttl_days;
    if (args.cacheTtlDays > 365000 || args.timeout > 2147483)
      throw new UsageError("缓存天数或超时值超出范围");
    if (!scan.incremental && !args.incremental) args.refresh = true;
  }
}

export async function render(result: Result, machine: boolean): Promise<number> {
  if (machine) {
    await writeOut(`${toJson(result.data)}\n`);
  } else {
    const text = typeof result.display === "function" ? result.display() : result.display;
    if (text) await writeOut(`${printable(text)}\n`);
  }
  if (result.error) await writeErr(`ERROR: ${result.error}\n`);
  return result.code;
}

type Prepared =
  | { kind: "help"; text: string }
  | { kind: "version" }
  | { kind: "requiresYes"; machine: boolean }
  | { kind: "ready"; spec: CommandSpec; args: Args; machine: boolean }
  | { kind: "failure"; result: Result; machine: boolean };

/**
 * Shared front half of both execution paths: parse, configure, authorize and map
 * failures exactly once. Only the terminal/output strategy differs afterwards.
 */
async function prepare(
  registry: Registry,
  argv: string[],
  opts: {
    confirm?: Confirm;
    signal: AbortSignal;
    /** Workbench capture returns a sentinel instead of failing on missing confirmation. */
    captureRequiresYes?: boolean;
  },
): Promise<Prepared> {
  let machine = argv.includes("--json");
  try {
    const parsed = parse(registry, argv);
    if (parsed.kind === "help") return { kind: "help", text: parsed.text };
    if (parsed.kind === "version") return { kind: "version" };
    const { spec, args } = parsed;
    machine = Boolean(args.json);
    if (spec.requiresYes && !opts.confirm && opts.captureRequiresYes) {
      return { kind: "requiresYes", machine };
    }
    try {
      configure(args);
    } catch (e) {
      if (e instanceof UsageError) throw e;
      // Windows paths need `C:/...` or a single-quoted TOML string: a basic
      // string treats `\U` as an escape and fails to parse.
      throw new UsageError(
        "无法读取配置，请检查 ~/.config/devkit/config.toml（路径请用正斜杠或单引号）",
      );
    }
    if (args.dbPath) args.dbPath = expandUser(args.dbPath);
    await authorize(args, opts.confirm, spec);
    if (opts.signal.aborted) throw new InterruptedError();
    return { kind: "ready", spec, args, machine };
  } catch (e) {
    return { kind: "failure", result: toFailure(e), machine };
  }
}

export interface CapturedExecution {
  code: number;
  stdout: string;
  stderr: string;
  requiresYes?: boolean;
}

/**
 * Execute a parsed command and capture its rendered output without touching
 * process stdout/stderr directly. Used by the non-blocking Ink workbench so
 * background tasks never race with terminal rendering.
 */
export async function executeCaptured(
  registry: Registry,
  argv: string[],
  opts: { signal: AbortSignal; progress?: (t: string) => void; confirm?: Confirm } = {
    signal: new AbortController().signal,
  },
): Promise<CapturedExecution> {
  const aborted = new Promise<never>((_, reject) => {
    if (opts.signal.aborted) {
      reject(new InterruptedError());
      return;
    }
    opts.signal.addEventListener("abort", () => reject(new InterruptedError()), { once: true });
  });
  aborted.catch(() => {});

  const prepared = await prepare(registry, argv, {
    confirm: opts.confirm,
    signal: opts.signal,
    captureRequiresYes: true,
  });
  if (prepared.kind === "help") return { code: 0, stdout: `${prepared.text}\n`, stderr: "" };
  if (prepared.kind === "version") return { code: 0, stdout: `${VERSION}\n`, stderr: "" };
  if (prepared.kind === "requiresYes") {
    return { code: 2, stdout: "", stderr: "", requiresYes: true };
  }

  let result: Result;
  if (prepared.kind === "failure") {
    result = prepared.result;
  } else {
    const { spec, args } = prepared;
    const ctx: Ctx = {
      confirm: opts.confirm,
      signal: opts.signal,
      progress: opts.progress ?? (() => {}),
      registry,
    };
    try {
      // Close the gap between `prepare()` and the handler: an interrupt that
      // landed while the front half was finishing must not start any write.
      throwIfAborted(ctx.signal);
      result = spec.mutates
        ? await Promise.resolve(spec.handler(args, ctx))
        : await Promise.race([Promise.resolve(spec.handler(args, ctx)), aborted]);
    } catch (e) {
      result = toFailure(e);
    }
  }

  const machine =
    prepared.kind === "ready" || prepared.kind === "failure" ? prepared.machine : false;
  let out = "";
  if (machine) {
    out = `${toJson(result.data)}\n`;
  } else {
    const text = typeof result.display === "function" ? result.display() : result.display;
    if (text) out = `${printable(text)}\n`;
  }
  const err = result.error ? `ERROR: ${result.error}\n` : "";
  return { code: result.code, stdout: redactSecrets(out), stderr: redactSecrets(err) };
}

export async function dispatch(
  registry: Registry,
  argv: string[],
  opts: { confirm?: Confirm; progress?: (t: string) => void } = {},
): Promise<number> {
  const controller = new AbortController();
  let onSigint: (() => void) | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    onSigint = () => {
      controller.abort();
      reject(new InterruptedError());
    };
    process.on("SIGINT", onSigint);
  });
  interrupted.catch(() => {});
  let result: Result;
  let machine = argv.includes("--json");
  try {
    const prepared = await prepare(registry, argv, {
      confirm: opts.confirm,
      signal: controller.signal,
    });
    if (prepared.kind === "help") {
      await writeOut(`${prepared.text}\n`);
      return 0;
    }
    if (prepared.kind === "version") {
      await writeOut(`${VERSION}\n`);
      return 0;
    }
    if (prepared.kind === "failure") {
      result = prepared.result;
      machine = prepared.machine;
    } else if (prepared.kind === "requiresYes") {
      result = toFailure(new UsageError("需要本次显式 --yes，操作已取消"));
      machine = prepared.machine;
    } else {
      const { spec, args } = prepared;
      machine = prepared.machine;
      const ctx: Ctx = {
        confirm: opts.confirm,
        signal: controller.signal,
        progress: opts.progress ?? ((t) => void writeErr(t)),
        registry,
      };
      try {
        // Mutating handlers check `ctx.signal` themselves, so an interrupt that
        // lands after this point lets the in-flight step finish instead of
        // reporting 130 while a write is still queued.
        throwIfAborted(ctx.signal);
        result = spec.mutates
          ? await Promise.resolve(spec.handler(args, ctx))
          : await Promise.race([Promise.resolve(spec.handler(args, ctx)), interrupted]);
      } catch (e) {
        result = toFailure(e);
      }
    }
  } finally {
    if (onSigint) process.off("SIGINT", onSigint);
  }
  return render(result, machine);
}

function toFailure(e: unknown): Result {
  if (e instanceof UsageError) return failure(2, e.message);
  if (e instanceof InterruptedError) return failure(130, "已中断，请核对任务状态");
  if (e instanceof DatabaseError || isSqlite(e) || isFs(e)) {
    const name = e instanceof Error ? e.constructor.name : "Error";
    return failure(
      3,
      `操作失败 (${name === "Error" ? "OSError" : name})，请检查路径、权限或数据库`,
    );
  }
  if (e instanceof RangeError || e instanceof TypeError || e instanceof SyntaxError) {
    return failure(2, "输入数据无效，请检查配置、计划或目标路径");
  }
  if (e instanceof Error && e.constructor === Error)
    return failure(2, "输入数据无效，请检查配置、计划或目标路径");
  return failure(3, "路径解析或执行失败");
}

const isFs = (e: unknown) =>
  typeof (e as any)?.code === "string" && /^E[A-Z]+$/.test((e as any).code);
const isSqlite = (e: unknown) =>
  typeof (e as any)?.code === "string" && String((e as any).code).startsWith("SQLITE");

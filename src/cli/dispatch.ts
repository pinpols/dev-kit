import { expandUser, loadConfig } from "../core/config.ts";
import { DatabaseError } from "../core/db.ts";
import { InterruptedError, throwIfAborted } from "../core/interrupt.ts";
import { type Args, authorize, type Confirm } from "../core/policy.ts";
import { redactSecrets } from "../core/redact.ts";
import {
  failure,
  printable,
  type ReportArtifact,
  type Result,
  toJson,
  UsageError,
} from "../core/result.ts";
import type { ScanStageState } from "../ui/scan-stage.ts";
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
  reports: ReportArtifact[];
  requiresYes?: boolean;
}

export type RuntimeOutcome =
  | { kind: "help"; text: string }
  | { kind: "version" }
  | { kind: "requiresYes"; machine: boolean }
  | { kind: "result"; result: Result; machine: boolean };

/**
 * Unified command execution runtime shared by direct CLI (`dispatch`),
 * basic workbench (`Session.execute`), and Ink workbench (`executeCaptured`).
 * Owns parse -> configure -> authorize -> handler execution -> error mapping once.
 */
export async function executeCommand(
  registry: Registry,
  argv: string[],
  opts: {
    signal: AbortSignal;
    confirm?: Confirm;
    progress?: (t: string) => void;
    onStages?: (stages: ScanStageState[]) => void;
    captureRequiresYes?: boolean;
  },
): Promise<RuntimeOutcome> {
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
    captureRequiresYes: opts.captureRequiresYes,
  });
  if (prepared.kind === "help") return { kind: "help", text: prepared.text };
  if (prepared.kind === "version") return { kind: "version" };
  if (prepared.kind === "requiresYes") {
    return opts.captureRequiresYes
      ? { kind: "requiresYes", machine: prepared.machine }
      : {
          kind: "result",
          result: toFailure(new UsageError("需要本次显式 --yes，操作已取消")),
          machine: prepared.machine,
        };
  }
  if (prepared.kind === "failure") {
    return { kind: "result", result: prepared.result, machine: prepared.machine };
  }

  const { spec, args, machine } = prepared;
  const ctx: Ctx = {
    confirm: opts.confirm,
    signal: opts.signal,
    progress: opts.progress ?? (() => {}),
    onStages: opts.onStages,
    registry,
  };
  let outResult: Result;
  try {
    // Close the gap between `prepare()` and the handler: an interrupt that
    // landed while the front half was finishing must not start any write.
    throwIfAborted(ctx.signal);
    outResult = spec.mutates
      ? await Promise.resolve(spec.handler(args, ctx))
      : await Promise.race([Promise.resolve(spec.handler(args, ctx)), aborted]);
  } catch (e) {
    outResult = toFailure(e);
  }
  return { kind: "result", result: outResult, machine };
}

/**
 * Execute a parsed command and capture its rendered output and structured reports
 * without touching process stdout/stderr directly. Used by the non-blocking Ink
 * workbench so background tasks never race with terminal rendering.
 */
export async function executeCaptured(
  registry: Registry,
  argv: string[],
  opts: {
    signal: AbortSignal;
    progress?: (t: string) => void;
    onStages?: (stages: ScanStageState[]) => void;
    confirm?: Confirm;
  } = {
    signal: new AbortController().signal,
  },
): Promise<CapturedExecution> {
  const outcome = await executeCommand(registry, argv, {
    signal: opts.signal,
    confirm: opts.confirm,
    progress: opts.progress,
    onStages: opts.onStages,
    captureRequiresYes: true,
  });
  if (outcome.kind === "help") {
    return { code: 0, stdout: `${outcome.text}\n`, stderr: "", reports: [] };
  }
  if (outcome.kind === "version") {
    return { code: 0, stdout: `${VERSION}\n`, stderr: "", reports: [] };
  }
  if (outcome.kind === "requiresYes") {
    return { code: 2, stdout: "", stderr: "", reports: [], requiresYes: true };
  }

  const { result, machine } = outcome;
  let out = "";
  if (machine) {
    out = `${toJson(result.data)}\n`;
  } else {
    const text = typeof result.display === "function" ? result.display() : result.display;
    if (text) out = `${printable(text)}\n`;
  }
  const err = result.error ? `ERROR: ${result.error}\n` : "";
  return {
    code: result.code,
    stdout: redactSecrets(out),
    stderr: redactSecrets(err),
    reports: result.reports ?? [],
  };
}

export async function dispatch(
  registry: Registry,
  argv: string[],
  opts: { confirm?: Confirm; progress?: (t: string) => void } = {},
): Promise<number> {
  const controller = new AbortController();
  const onSigint = () => controller.abort();
  process.on("SIGINT", onSigint);
  try {
    const outcome = await executeCommand(registry, argv, {
      signal: controller.signal,
      confirm: opts.confirm,
      progress: opts.progress ?? ((t) => void writeErr(t)),
    });
    if (outcome.kind === "help") {
      await writeOut(`${outcome.text}\n`);
      return 0;
    }
    if (outcome.kind === "version") {
      await writeOut(`${VERSION}\n`);
      return 0;
    }
    if (outcome.kind === "requiresYes") {
      return render(toFailure(new UsageError("需要本次显式 --yes，操作已取消")), outcome.machine);
    }
    return render(outcome.result, outcome.machine);
  } finally {
    process.off("SIGINT", onSigint);
  }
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

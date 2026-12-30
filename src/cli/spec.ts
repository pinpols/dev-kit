/**
 * One declarative CommandSpec per leaf command (design §17.2 rule 2). Help,
 * completion, parsing, validation and the workbench are all generated from it.
 *
 * Argument dests are camelCase (`dbPath`). Absent string/int options are
 * `undefined` but the key is always present, so `"dbPath" in args` tells whether
 * a command declares the option (Python's hasattr).
 */
import type { Args, Confirm, MutationDescriptor } from "../core/policy.ts";
import type { Result } from "../core/result.ts";
import type { ScanStageState } from "../ui/scan-stage.ts";

export type OptionKind = "flag" | "string" | "int" | "append";

export interface OptionSpec {
  flags: string[];
  dest: string;
  kind: OptionKind;
  help?: string;
  choices?: readonly string[];
  required?: boolean;
  /** int options only: reject values < 1 */
  positive?: boolean;
  /** int options only: inclusive lower bound */
  min?: number;
  /** int options only: inclusive upper bound */
  max?: number;
  /** options sharing a group id are mutually exclusive */
  exclusive?: string;
  default?: unknown;
  /** hide from help and completion */
  hidden?: boolean;
}

export interface PositionalSpec {
  dest: string;
  help?: string;
}

export interface Ctx {
  confirm?: Confirm;
  signal: AbortSignal;
  /** progress/diagnostics channel; always stderr, never stdout (CLI-07) */
  progress: (text: string) => void;
  /** Optional structured scan-stage listener for the interactive workbench. */
  onStages?: (stages: ScanStageState[]) => void;
  registry: import("./registry.ts").Registry;
}

export interface CommandSpec {
  path: string[];
  summary: string;
  /** Optional static scenario keywords (CN/EN) used for display-only semantic search. */
  keywords?: readonly string[];
  options?: OptionSpec[];
  positionals?: PositionalSpec[];
  /** True when the command mutates user assets; fail-closed gate enforces requiresYes + --yes. */
  mutates?: boolean;
  requiresYes?: boolean;
  /** Declarative mutation preview + write targets validated before confirmation/execution. */
  describeMutation?: (args: Args) => MutationDescriptor;
  handler: (args: Args, ctx: Ctx) => Result | Promise<Result>;
}

export const flag = (
  flags: string[],
  dest: string,
  help?: string,
  extra: Partial<OptionSpec> = {},
): OptionSpec => ({
  flags,
  dest,
  kind: "flag",
  help,
  ...extra,
});
export const str = (
  flags: string[],
  dest: string,
  help?: string,
  extra: Partial<OptionSpec> = {},
): OptionSpec => ({
  flags,
  dest,
  kind: "string",
  help,
  ...extra,
});
export const int = (
  flags: string[],
  dest: string,
  help?: string,
  extra: Partial<OptionSpec> = {},
): OptionSpec => ({
  flags,
  dest,
  kind: "int",
  help,
  ...extra,
});
export const append = (
  flags: string[],
  dest: string,
  help?: string,
  extra: Partial<OptionSpec> = {},
): OptionSpec => ({
  flags,
  dest,
  kind: "append",
  help,
  ...extra,
});

/** `--plain | --json` shared by report-style commands. */
export const modeOptions = (): OptionSpec[] => [
  flag(["--plain"], "plain", "纯文本终端输出", { exclusive: "mode" }),
  flag(["--json"], "json", "输出 JSON", { exclusive: "mode" }),
];

/** Shared report-output options reused by doctor, skills scan, and all check modules. */
export const reportOptions = (): OptionSpec[] => [
  flag(["--report"], "report", "输出全部报告（MD/HTML/CSV）"),
  append(["--report-format"], "reportFormats", "按需输出报告格式：md · html · csv（可重复）", {
    choices: ["md", "html", "csv"],
  }),
  str(["--output-dir"], "outputDir"),
];

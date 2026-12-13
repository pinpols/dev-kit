import { UsageError } from "./result.ts";

export type Args = Record<string, any>;

export function interactive(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY && !process.env.CI);
}

export type Confirm = (operation: string) => boolean | Promise<boolean>;

/** The only gate for operations that change user assets (design §17.2). */
export async function authorize(args: Args, confirm?: Confirm): Promise<void> {
  if (args.requiresYes && !args.yes) throw new UsageError("需要本次显式 --yes，操作已取消");
  if (args.requiresYes && confirm) {
    let operation: string;
    if (args.command === "storage") {
      if (!args.explicitTarget) throw new UsageError("恢复需要显式 --db-path 指向新文件");
      operation = `恢复快照 ${args.source} → ${args.dbPath}`;
    } else if (args.isolateCommand === "apply") {
      operation = `隔离计划 ${args.plan}`;
    } else if (args.unifyCommand === "apply") {
      operation = `整理重复 Skills 为软链（主仓库 ${args.master ?? "~/.cc-switch/skills"}）`;
    } else {
      operation = `恢复隔离记录 ${args.isolationId}`;
    }
    const safe = [...operation].filter((c) => !/\p{C}/u.test(c)).join("");
    if (!(await confirm(safe))) throw new UsageError("操作已取消");
  }
  if (args.open && (args.json || !interactive())) {
    throw new UsageError("--open 仅可用于交互终端的文本输出");
  }
}

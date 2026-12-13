/** Static registration of read-only diagnostics (port of commands/checks.py). */
import type { Registry } from "../cli/registry.ts";
import { type CommandSpec, flag, modeOptions, str } from "../cli/spec.ts";
import type { Args } from "../core/policy.ts";
import type { Check } from "../core/status.ts";
import { inspectAgents } from "../modules/agent/inspect.ts";
import { verify } from "../modules/backup/inspect.ts";
import {
  branches as gitBranches,
  worktrees as gitWorktrees,
  repository,
} from "../modules/git/inspect.ts";
import { jar, javaTools } from "../modules/java/inspect.ts";
import { machineInfo } from "../modules/mac/inspect.ts";
import { proxy } from "../modules/network/inspect.ts";
import { inspectPath, TOOLS } from "../modules/package/inspect.ts";
import { clientTools } from "../modules/postgres/inspect.ts";
import { project } from "../modules/project/inspect.ts";
import { permissions } from "../modules/security/inspect.ts";
import { present } from "./system.ts";

type CheckFn = (args: Args) => Check[] | Promise<Check[]>;

const packages: CheckFn = (args) => inspectPath(TOOLS, args.action === "duplicates");

interface Op {
  fn: CheckFn;
  doc?: string;
}

const CHECKS: Record<string, [string, Record<string, Op>]> = {
  backup: [
    "快照校验",
    { verify: { fn: verify, doc: "只读校验 DevKit SQLite 快照完整性和迁移校验和" } },
  ],
  postgres: [
    "PostgreSQL 客户端",
    { doctor: { fn: clientTools, doc: "只检查客户端工具路径，不读取连接配置或连接数据库" } },
  ],
  project: [
    "构建清单",
    { doctor: { fn: project, doc: "检查项目根目录的构建清单和锁文件，不执行仓库脚本" } },
  ],
  java: [
    "JDK 与构建工具",
    {
      doctor: { fn: javaTools },
      "jar-check": { fn: jar, doc: "只读 JAR 目录，统计类和重复项，不解压、不执行" },
    },
  ],
  mac: ["系统与磁盘", { doctor: { fn: machineInfo, doc: "显示系统架构及 HOME 所在磁盘可用空间" } }],
  network: [
    "离线代理检查",
    { proxy: { fn: proxy, doc: "仅显示代理环境变量是否设置，不解析地址或发起网络请求" } },
  ],
  git: [
    "本地仓库",
    {
      status: { fn: repository, doc: "统计工作树和本地分支相对本地上游引用的差异，不访问远端" },
      worktrees: { fn: gitWorktrees, doc: "列出全部 Git worktree 归属、分支与失效/锁定状态" },
      branches: { fn: gitBranches, doc: "列出本地分支相对本地上游的领先/落后与失效上游" },
    },
  ],
  security: [
    "DevKit 权限",
    {
      permissions: { fn: permissions, doc: "仅检查 DevKit 配置和状态目录的权限位，不读取文件内容" },
    },
  ],
  agent: ["Agent 可执行文件", { list: { fn: inspectAgents }, duplicates: { fn: inspectAgents } }],
  package: ["工具来源线索与 PATH 冲突", { list: { fn: packages }, duplicates: { fn: packages } }],
};

/** Python CHECKS dict order. */
export const CHECK_NAMES: string[] = Object.keys(CHECKS);

export function registerChecks(reg: Registry): void {
  for (const [name, [helpText, operations]] of Object.entries(CHECKS)) {
    for (const [operation, { fn, doc }] of Object.entries(operations)) {
      const spec: CommandSpec = {
        path: [name, operation],
        summary: doc ?? helpText,
        options: [
          ...(name === "git" || name === "project"
            ? [str(["--root"], "root", undefined, { default: "." })]
            : []),
          ...modeOptions(),
          flag(["--report"], "report"),
          str(["--output-dir"], "outputDir"),
        ],
        positionals: operation === "jar-check" || operation === "verify" ? [{ dest: "path" }] : [],
        handler: async (args) => present(args, await fn(args)),
      };
      reg.add(spec, name, { [name]: helpText });
    }
  }
}

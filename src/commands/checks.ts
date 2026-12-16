/** Static registration of read-only diagnostics (port of commands/checks.py). */
import type { Registry } from "../cli/registry.ts";
import { type CommandSpec, modeOptions, reportOptions, str } from "../cli/spec.ts";
import type { Args } from "../core/policy.ts";
import type { Check } from "../core/status.ts";
import {
  inspectAgentDoctor,
  inspectAgents,
  inspectMcp,
  inspectPrivacy,
  inspectRules,
} from "../modules/agent/inspect.ts";
import { listBackups, verify } from "../modules/backup/inspect.ts";
import {
  branches as gitBranches,
  conflicts as gitConflicts,
  overview as gitOverview,
  worktrees as gitWorktrees,
  repository,
} from "../modules/git/inspect.ts";
import { jar, javaTools } from "../modules/java/inspect.ts";
import {
  containers as macContainers,
  devCaches as macDisk,
  machineInfo,
  startup as macStartup,
} from "../modules/mac/inspect.ts";
import { dns as networkDns, proxy } from "../modules/network/inspect.ts";
import { inspectPath, TOOLS } from "../modules/package/inspect.ts";
import { clientTools } from "../modules/postgres/inspect.ts";
import { project, projectAudit } from "../modules/project/inspect.ts";
import {
  permissions,
  ports as securityPorts,
  secrets as securitySecrets,
} from "../modules/security/inspect.ts";
import { present } from "./system.ts";

type CheckFn = (args: Args) => Check[] | Promise<Check[]>;

const packages: CheckFn = (args) => inspectPath(TOOLS, args.action === "duplicates");

interface Op {
  fn: CheckFn;
  doc?: string;
}

const CHECKS: Record<string, [string, Record<string, Op>]> = {
  backup: [
    "快照清单与校验",
    {
      verify: { fn: verify, doc: "只读校验 DevKit SQLite 快照完整性和迁移校验和" },
      list: { fn: listBackups, doc: "只读列出 DevKit 数据库旁的快照备份清单与校验状态" },
    },
  ],
  postgres: [
    "PostgreSQL 客户端",
    { doctor: { fn: clientTools, doc: "只检查客户端工具路径，不读取连接配置或连接数据库" } },
  ],
  project: [
    "构建清单与工程体检",
    {
      doctor: { fn: project, doc: "检查项目根目录的构建清单和锁文件，不执行仓库脚本" },
      audit: { fn: projectAudit, doc: "只读体检 .gitignore、.env 暴露风险、锁文件与工程基础文件" },
    },
  ],
  java: [
    "JDK 与构建工具",
    {
      doctor: { fn: javaTools },
      "jar-check": { fn: jar, doc: "只读 JAR 目录，统计类和重复项，不解压、不执行" },
    },
  ],
  mac: [
    "系统、磁盘缓存、启动项与本地容器",
    {
      doctor: { fn: machineInfo, doc: "显示系统架构及 HOME 所在磁盘可用空间" },
      disk: { fn: macDisk, doc: "只读按体积排行盘点常见开发缓存大户（Maven/uv/Bun/Docker 等）" },
      startup: {
        fn: macStartup,
        doc: "只读盘点 macOS 用户 LaunchAgents 启动项并识别缺失目标的残留条目",
      },
      containers: {
        fn: macContainers,
        doc: "只读查看本机 Docker 容器状态（识别 PG / Valkey / Kafka / MinIO）",
      },
    },
  ],
  network: [
    "离线代理与 DNS 检查",
    {
      proxy: { fn: proxy, doc: "仅显示代理环境变量是否设置，不解析地址或发起网络请求" },
      dns: { fn: () => networkDns(), doc: "离线只读检查本机 DNS 配置，不发起网络查询" },
    },
  ],
  git: [
    "本地仓库",
    {
      status: { fn: repository, doc: "统计工作树和本地分支相对本地上游引用的差异，不访问远端" },
      worktrees: { fn: gitWorktrees, doc: "列出全部 Git worktree 归属、分支与失效/锁定状态" },
      branches: { fn: gitBranches, doc: "列出本地分支相对本地上游的领先/落后与失效上游" },
      conflicts: { fn: gitConflicts, doc: "只读检查进行中的合并/变基状态与未解决冲突文件" },
      overview: { fn: gitOverview, doc: "扫描目录下全部 Git 仓库的未提交/未推送与失效 worktree" },
    },
  ],
  security: [
    "DevKit 权限、端口与凭据体检",
    {
      permissions: { fn: permissions, doc: "仅检查 DevKit 配置和状态目录的权限位，不读取文件内容" },
      ports: { fn: securityPorts, doc: "只读列出本机监听 TCP 端口与进程，标出全网卡暴露" },
      secrets: { fn: securitySecrets, doc: "离线扫描目录中疑似明文凭据，仅输出脱敏摘要与行号" },
    },
  ],
  agent: [
    "Agent 可执行文件、版本、隐私、MCP 与规则体检",
    {
      list: { fn: inspectAgents },
      duplicates: { fn: inspectAgents },
      doctor: {
        fn: () => inspectAgentDoctor(),
        doc: "离线检查常见 AI Agent 版本与本地配置目录健康度",
      },
      privacy: {
        fn: () => inspectPrivacy(),
        doc: "离线核查 AI Agent 遥测/隐私配置证据（未知不标已关闭）",
      },
      mcp: { fn: inspectMcp, doc: "跨 Agent 盘点 MCP Server、命令可用性与明文凭据键（脱敏）" },
      rules: { fn: inspectRules, doc: "跨 Agent 盘点全局指令、Hooks 与自动放行权限策略" },
    },
  ],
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
          ...(name === "git" || name === "project" || operation === "secrets"
            ? [str(["--root"], "root", undefined, { default: "." })]
            : []),
          ...(name === "backup" && operation === "list"
            ? [str(["--db-path"], "dbPath", "数据库路径（列出其旁 backups 目录快照）")]
            : []),
          ...modeOptions(),
          ...reportOptions(),
        ],
        positionals: operation === "jar-check" || operation === "verify" ? [{ dest: "path" }] : [],
        handler: async (args) => present(args, await fn(args)),
      };
      reg.add(spec, name, { [name]: helpText });
    }
  }
}

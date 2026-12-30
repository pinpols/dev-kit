/** Static registration of read-only diagnostics (port of commands/checks.py). */
import type { Registry } from "../cli/registry.ts";
import { type CommandSpec, flag, int, modeOptions, reportOptions, str } from "../cli/spec.ts";
import type { Args } from "../core/policy.ts";
import { result } from "../core/result.ts";
import type { Check } from "../core/status.ts";
import { inspectAgentAuth } from "../modules/agent/auth.ts";
import { inspectAgentContext } from "../modules/agent/context.ts";
import { buildAgentSnapshot, inspectAgentDrift } from "../modules/agent/drift.ts";
import {
  inspectAgentDoctor,
  inspectAgents,
  inspectMcp,
  inspectPrivacy,
  inspectRules,
} from "../modules/agent/inspect.ts";
import { inspectAgentWorkspaces } from "../modules/agent/workspaces.ts";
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
  CLEAN_TARGETS,
  type CleanTarget,
  cleanCaches,
  previewCleanCaches,
  resolveCacheTargets,
} from "../modules/mac/clean.ts";
import {
  containers as macContainers,
  devCaches as macDisk,
  machineInfo,
  startup as macStartup,
} from "../modules/mac/inspect.ts";
import { dns as networkDns, proxy } from "../modules/network/inspect.ts";
import { inspectPath, TOOLS } from "../modules/package/inspect.ts";
import { inspectRuntimes } from "../modules/package/runtimes.ts";
import { clientTools } from "../modules/postgres/inspect.ts";
import { project, projectAudit } from "../modules/project/inspect.ts";
import {
  permissions,
  dotfiles as securityDotfiles,
  ports as securityPorts,
  secrets as securitySecrets,
  stagedSecrets as securityStaged,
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
      staged: {
        fn: securityStaged,
        doc: "离线扫描 Git 暂存区新增行中的疑似明文凭据（不输出原值）",
      },
      dotfiles: {
        fn: () => securityDotfiles(),
        doc: "只读检查 ~/.ssh、.npmrc、.netrc、.gitconfig 等敏感文件权限与凭据线索",
      },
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
      mcp: {
        fn: inspectMcp,
        doc: "跨 Agent 盘点 MCP Server、命令可用性、未锁版本与明文凭据键（脱敏）",
      },
      rules: { fn: inspectRules, doc: "跨 Agent 盘点全局指令、Hooks 与自动放行权限策略" },
      context: {
        fn: () => inspectAgentContext(),
        doc: "离线统计各 AI Agent 开局指令与 Skills 描述占用体积及估算 Token",
      },
      drift: {
        fn: (args) => inspectAgentDrift(args),
        doc: "离线对比当前 Agent MCP/规则配置与基线快照的漂移情况",
      },
      auth: {
        fn: () => inspectAgentAuth(),
        doc: "离线脱敏盘点 Shell 与各 AI Agent 已配置的 Provider / OAuth / API Key（零明文输出）",
      },
      workspaces: {
        fn: () => inspectAgentWorkspaces(),
        doc: "离线只读盘点 OpenCode / Claude Code / Codex 历史项目中的失效目录、重复与异常根路径",
      },
    },
  ],
  package: [
    "工具来源线索与 PATH 冲突",
    {
      list: { fn: packages },
      duplicates: { fn: packages },
      runtimes: {
        fn: () => inspectRuntimes(),
        doc: "离线检查 Node / Bun / Python / uv 等多运行时版本与 PATH 遮蔽冲突",
      },
    },
  ],
};

/** Python CHECKS dict order. */
export const CHECK_NAMES: string[] = Object.keys(CHECKS);

const CHECK_KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  "security ports": ["端口", "监听", "暴露", "port", "tcp"],
  "security secrets": ["密钥", "凭据", "泄露", "secret", "token"],
  "security staged": ["密钥", "暂存区", "提交", "staged", "pre-commit"],
  "security dotfiles": ["权限", "ssh", "npmrc", "netrc", "配置"],
  "network proxy": ["代理", "网络", "端口", "proxy", "http"],
  "network dns": ["网络", "dns", "域名"],
  "agent auth": ["认证", "密钥", "凭据", "oauth", "api", "key"],
  "agent workspaces": ["工作区", "项目", "残留", "失效", "opencode", "claude", "codex"],
  "agent mcp": ["mcp", "密钥", "凭据", "服务"],
  "agent context": ["上下文", "token", "膨胀", "体积"],
  "package duplicates": ["重复", "包", "冲突", "阴影"],
  "git overview": ["仓库", "改动", "分支", "git"],
  "git conflicts": ["冲突", "合并", "git"],
  "mac disk": ["磁盘", "缓存", "空间", "清理"],
  "mac containers": ["容器", "docker", "postgres", "kafka"],
};

export function registerChecks(reg: Registry): void {
  for (const [name, [helpText, operations]] of Object.entries(CHECKS)) {
    for (const [operation, { fn, doc }] of Object.entries(operations)) {
      const kw = CHECK_KEYWORDS[`${name} ${operation}`];
      const spec: CommandSpec = {
        path: [name, operation],
        summary: doc ?? helpText,
        ...(kw ? { keywords: kw } : {}),
        options: [
          ...(name === "git" ||
          name === "project" ||
          operation === "secrets" ||
          operation === "staged"
            ? [str(["--root"], "root", undefined, { default: "." })]
            : []),
          ...(name === "backup" && operation === "list"
            ? [str(["--db-path"], "dbPath", "数据库路径（列出其旁 backups 目录快照）")]
            : []),
          ...(name === "agent" && operation === "drift"
            ? [
                str(
                  ["--baseline"],
                  "baseline",
                  "基线快照 JSON 路径（默认 ~/.local/share/devkit/agent-baseline.json）",
                ),
                flag(
                  ["--snapshot"],
                  "snapshot",
                  "仅输出当前脱敏基线快照 JSON（可重定向保存为基线文件）",
                ),
              ]
            : []),
          ...(name === "security" && operation === "ports"
            ? [int(["--port"], "port", "仅检查指定监听端口号", { positive: true })]
            : []),
          ...modeOptions(),
          ...reportOptions(),
        ],
        positionals: operation === "jar-check" || operation === "verify" ? [{ dest: "path" }] : [],
        handler: async (args) => {
          if (name === "agent" && operation === "drift" && args.snapshot) {
            const snap = buildAgentSnapshot();
            return result(snap, JSON.stringify(snap, null, 2), 0);
          }
          return present(args, await fn(args));
        },
      };
      reg.add(spec, name, { [name]: helpText });
    }
  }

  // Read-only cache cleanup preview + mutating conservative cache cleaner under `mac`
  reg.add(
    {
      path: ["mac", "clean-preview"],
      summary: "只读预演白名单可再生缓存的可释放体积（不删除任何文件）",
      keywords: ["清理", "缓存", "磁盘", "空间", "预演", "clean"],
      options: [
        str(["--target"], "target", "预演目标：bun · npm · pip · uv · homebrew · all", {
          default: "all",
          choices: CLEAN_TARGETS,
        }),
        ...modeOptions(),
        ...reportOptions(),
      ],
      handler: (args) =>
        present(args, previewCleanCaches(String(args.target ?? "all") as CleanTarget)),
    },
    "mac",
    { mac: CHECKS.mac![0] },
  );

  reg.add(
    {
      path: ["mac", "clean"],
      summary:
        "保守清理白名单内的可再生开发缓存（bun/npm/pip/uv/homebrew，先用 clean-preview 预演，需 --yes）",
      keywords: ["清理", "缓存", "磁盘", "空间", "clean"],
      mutates: true,
      requiresYes: true,
      describeMutation: (a) => {
        const target = String(a.target ?? "bun") as CleanTarget;
        const resolved = resolveCacheTargets(target);
        return {
          summary: `清理可再生开发缓存 (${target})`,
          risk: "medium",
          targets: resolved.map((r) => r.path),
          rollback: "仅清理可再生包管理缓存，重新安装依赖时自动重建",
        };
      },
      options: [
        str(["--target"], "target", "清理目标：bun · npm · pip · uv · homebrew · all", {
          required: true,
          choices: CLEAN_TARGETS,
        }),
        flag(["--yes"], "yes", "确认清理；缺省拒绝执行"),
        ...modeOptions(),
        ...reportOptions(),
      ],
      handler: (args, ctx) =>
        present(args, cleanCaches(String(args.target) as CleanTarget, { signal: ctx.signal })),
    },
    "mac",
    { mac: CHECKS.mac![0] },
  );
}

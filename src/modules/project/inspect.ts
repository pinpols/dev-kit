import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expandUser } from "../../core/config.ts";
import type { Args } from "../../core/policy.ts";
import type { Check } from "../../core/status.ts";

const isFile = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/** 检查项目根目录的构建清单和锁文件，不执行仓库脚本。 */
export function project(args: Args): Check[] {
  const root = expandUser(args.root);
  let isDir = false;
  try {
    isDir = statSync(root).isDirectory();
  } catch {}
  if (!isDir) return [{ name: "root", status: "ERROR", detail: "not a directory" }];
  const markers: [string, string[]][] = [
    ["pom.xml", ["mvnw"]],
    ["build.gradle", ["gradlew"]],
    ["build.gradle.kts", ["gradlew"]],
    ["pyproject.toml", ["uv.lock", "poetry.lock", "pdm.lock"]],
    ["package.json", ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock"]],
  ];
  const rows: Check[] = [];
  for (const [name, locks] of markers) {
    if (isFile(join(root, name))) {
      const found = locks.filter((x) => isFile(join(root, x)));
      rows.push({
        name,
        status: found.length === 1 ? "OK" : "WARN",
        detail: found.join(", ") || "wrapper/lock not found",
      });
    }
  }
  return rows.length
    ? rows
    : [{ name: "project", status: "SKIP", detail: "no supported build manifest detected" }];
}

/** 离线只读审计项目根目录的 .gitignore、.env 暴露风险、锁文件一致性与基础工程文件。 */
export function projectAudit(args: Args): Check[] {
  const root = expandUser(args.root);
  let isDir = false;
  try {
    isDir = statSync(root).isDirectory();
  } catch {}
  if (!isDir) return [{ name: "root", status: "ERROR", detail: "not a directory" }];

  const rows: Check[] = [];
  const gitignorePath = join(root, ".gitignore");
  const hasGitignore = isFile(gitignorePath);
  let gitignoreText = "";
  if (hasGitignore) {
    try {
      gitignoreText = readFileSync(gitignorePath, "utf8");
    } catch {}
  }
  const ignoresEnv = /(?:^|\n)\s*\.env(?:\*|\b)/m.test(gitignoreText);
  const ignoresKeys = /(?:^|\n)\s*(?:\*\.pem|\*\.key)/m.test(gitignoreText);
  const hasDotEnv = isFile(join(root, ".env"));

  if (!hasGitignore) {
    rows.push({
      name: ".gitignore",
      status: "WARN",
      detail: "根目录缺少 .gitignore",
      hint: "建议补充 .gitignore 以防止凭据或构建产物误提交",
    });
  } else if (!ignoresEnv || !ignoresKeys) {
    const missing: string[] = [];
    if (!ignoresEnv) missing.push(".env*");
    if (!ignoresKeys) missing.push("*.pem/*.key");
    rows.push({
      name: ".gitignore",
      status: "WARN",
      detail: `未覆盖常见敏感规则: ${missing.join(", ")}`,
      hint: "建议在 .gitignore 中显式忽略 .env* 与密钥文件",
    });
  } else {
    rows.push({ name: ".gitignore", status: "OK", detail: "已包含 .env 与密钥文件忽略规则" });
  }

  if (hasDotEnv) {
    rows.push(
      ignoresEnv
        ? { name: ".env", status: "INFO", detail: "存在本地 .env（已被 .gitignore 规则覆盖）" }
        : {
            name: ".env",
            status: "WARN",
            detail: "存在 .env 且未被 .gitignore 忽略",
            hint: "请确认未纳入 Git 跟踪，并将 .env* 加入 .gitignore",
          },
    );
  }

  // Reuse manifest/lockfile check
  rows.push(...project(args));

  // Supply-chain static audit for package.json (unpinned ranges & install lifecycle scripts)
  const pkgPath = join(root, "package.json");
  if (isFile(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as Record<string, unknown>;
      const unpinned: string[] = [];
      for (const sec of ["dependencies", "devDependencies", "optionalDependencies"]) {
        const deps = pkg[sec];
        if (!deps || typeof deps !== "object" || Array.isArray(deps)) continue;
        for (const [depName, rawVer] of Object.entries(deps as Record<string, unknown>)) {
          if (typeof rawVer !== "string") continue;
          const v = rawVer.trim();
          if (v === "*" || v === "latest" || /^http:\/\//i.test(v) || /^git\+http:\/\//i.test(v)) {
            unpinned.push(`${depName}@${v}`);
          }
        }
      }
      if (unpinned.length > 0) {
        rows.push({
          name: "deps/unpinned",
          status: "WARN",
          detail: `发现未锁版本或明文 HTTP 依赖 (${unpinned.length} 项): ${unpinned.slice(0, 5).join(", ")}`,
          hint: "建议固定明确 semver 范围并避免使用 latest / * / http:// 源",
        });
      }
      const scripts = pkg.scripts;
      if (scripts && typeof scripts === "object" && !Array.isArray(scripts)) {
        const hookNames = ["preinstall", "install", "postinstall"].filter(
          (k) => typeof (scripts as Record<string, unknown>)[k] === "string",
        );
        if (hookNames.length > 0) {
          rows.push({
            name: "deps/hooks",
            status: "INFO",
            detail: `package.json 声明安装生命周期钩子: ${hookNames.join(", ")}`,
            hint: "请定期复核 install 钩子脚本，防范依赖供应链注入",
          });
        }
      }
    } catch {
      rows.push({ name: "package.json", status: "WARN", detail: "package.json 解析失败" });
    }
  }

  // Supply-chain static audit for pyproject.toml (unpinned wildcard or plain HTTP sources)
  const pyprojectPath = join(root, "pyproject.toml");
  if (isFile(pyprojectPath)) {
    try {
      const text = readFileSync(pyprojectPath, "utf8");
      const issues: string[] = [];
      if (/==\s*\*|['"][A-Za-z0-9_.-]+\s*\*\s*['"]/.test(text)) issues.push("通配符版本 (*)");
      if (/https?:\/\/[^\s'"]+/.test(text) && /http:\/\/(?!localhost|127\.0\.0\.1)/i.test(text)) {
        issues.push("明文 http:// 源");
      }
      if (issues.length > 0) {
        rows.push({
          name: "pyproject/deps",
          status: "WARN",
          detail: `pyproject.toml 检测到供应链风险: ${issues.join("、")}`,
          hint: "建议固定明确版本范围并仅使用 HTTPS 仓库源",
        });
      }
    } catch {}
  }

  // Supply-chain static audit for pom.xml (LATEST / RELEASE / SNAPSHOT / plain HTTP repos)
  const pomPath = join(root, "pom.xml");
  if (isFile(pomPath)) {
    try {
      const text = readFileSync(pomPath, "utf8");
      const issues: string[] = [];
      if (/<version>\s*(?:LATEST|RELEASE)\s*<\/version>/i.test(text)) {
        issues.push("动态版本 (LATEST/RELEASE)");
      }
      if (/<url>\s*http:\/\/(?!localhost|127\.0\.0\.1)/i.test(text)) {
        issues.push("明文 http:// Maven 仓库");
      }
      if (issues.length > 0) {
        rows.push({
          name: "pom/deps",
          status: "WARN",
          detail: `pom.xml 检测到供应链风险: ${issues.join("、")}`,
          hint: "建议锁定明确构件版本并使用 HTTPS 仓库地址",
        });
      }
    } catch {}
  }

  // Basic engineering hygiene
  const hasReadme = isFile(join(root, "README.md")) || isFile(join(root, "readme.md"));
  const hasCi = existsSync(join(root, ".github", "workflows"));
  rows.push({
    name: "hygiene",
    status: hasReadme && hasCi ? "OK" : "INFO",
    detail: `README=${hasReadme ? "present" : "missing"} · CI=${hasCi ? "present" : "missing"}`,
  });
  return rows;
}

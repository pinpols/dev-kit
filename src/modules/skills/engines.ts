/**
 * Engine adapters: command construction, version/rules probing, parsing.
 * Port of devkit/modules/skills/engines.py. Probing runs a process, so `probe()`
 * is async here (Python's is sync).
 */
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { which } from "../../core/runner.ts";
import { pyCompare } from "./cache.ts";
import type { Dict, EngineResult } from "./models.ts";
import { type ParseOptions, parseCisco, parseNvidia } from "./parsers.ts";
import { runProcess, stderrText } from "./runner.ts";

export interface EngineProbe {
  engine: string;
  display_name: string;
  executable: string | null;
  installed: boolean;
  version: string;
  rules_fingerprint: string;
  error: string;
  package_dir: string;
  depth: Dict;
}

export function makeProbe(
  init: Pick<EngineProbe, "engine" | "display_name" | "executable" | "installed"> &
    Partial<EngineProbe>,
): EngineProbe {
  return {
    version: "UNKNOWN",
    rules_fingerprint: "UNKNOWN",
    error: "",
    package_dir: "",
    depth: {},
    ...init,
  };
}

/** What audit/run code needs from an adapter; tests supply fakes of this shape. */
export interface EngineAdapterLike {
  engine: string;
  display_name: string;
  executable: string | null;
  probe(): Promise<EngineProbe>;
  buildArgv(skillPath: string, artifactPath: string): string[];
  cacheArgv(): string[];
  parse(raw: Uint8Array, exitCode: number | null, opts?: ParseOptions): EngineResult;
  describeDepth(): Dict;
}

export function versionToken(text: string): string {
  const match = /(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.]+)?)/.exec(text);
  return match ? (match[1] as string) : "UNKNOWN";
}

function resolved(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function globFiles(root: string, pattern: string, onlyFiles: boolean): string[] {
  const out: string[] = [];
  try {
    const glob = new Bun.Glob(pattern);
    for (const name of glob.scanSync({
      cwd: root,
      onlyFiles,
      followSymlinks: true,
      dot: false,
    })) {
      // Glob results use the platform separator; relative keys are stored and
      // hashed, so normalise them to '/' to keep fingerprints OS-independent.
      out.push(name.split("\\").join("/"));
    }
  } catch {
    return [];
  }
  return out.sort(pyCompare);
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function findPackageDir(executable: string, packageName: string): string | null {
  const exe = resolved(executable);
  const parent = dirname(exe);
  const bases = [dirname(parent), dirname(dirname(parent))];
  const native = (base: string, rel: string): string => join(base, ...rel.split("/"));
  for (const base of bases) {
    for (const name of globFiles(base, `lib/python*/site-packages/${packageName}`, false)) {
      const path = native(base, name);
      if (isDir(path)) return path;
    }
  }
  // Fallback: scan a few levels for the package directory.
  const root = dirname(parent);
  for (const name of globFiles(root, "lib/python*/site-packages/*", false)) {
    if (name.split("/").pop() === packageName) return native(root, name);
  }
  return null;
}

/**
 * Hash relative path + bytes for selected rule/config files.
 * Returns [fingerprint, file_count, error]. Unknown is explicit; callers must
 * not store long-lived cache entries when the fingerprint is unknown.
 */
export function hashFiles(
  root: string,
  patterns: string[],
  limit = 20000,
): [string, number, string] {
  const rels: string[] = [];
  const seen = new Set<string>();
  const native = (rel: string): string => join(root, ...rel.split("/"));
  for (const pattern of patterns) {
    for (const rel of globFiles(root, pattern, true)) {
      const real = resolved(native(rel));
      if (!seen.has(real)) {
        seen.add(real);
        rels.push(rel);
      }
    }
  }
  if (rels.length === 0) return ["UNKNOWN", 0, "no rule files matched"];
  if (rels.length > limit) {
    return ["UNKNOWN", rels.length, `rule file count ${rels.length} exceeds limit ${limit}`];
  }
  const digest = createHash("sha256");
  let total = 0;
  for (const rel of [...rels].sort(pyCompare)) {
    let data: Buffer;
    try {
      data = readFileSync(native(rel));
    } catch (error) {
      return ["UNKNOWN", rels.length, `cannot read ${native(rel)}: ${(error as Error).message}`];
    }
    total += data.length;
    digest.update(Buffer.from(rel, "utf8"));
    digest.update(Buffer.from([0]));
    digest.update(createHash("sha256").update(data).digest());
  }
  return [digest.digest("hex"), rels.length, `${rels.length} files, ${total} bytes`];
}

export abstract class EngineAdapter implements EngineAdapterLike {
  abstract readonly engine: string;
  abstract readonly display_name: string;
  abstract readonly package_name: string;
  abstract readonly command_name: string;
  abstract readonly depth: Dict;

  executable: string | null;
  private probeCache: EngineProbe | null = null;

  constructor(executable: string | null = null, commandName?: string) {
    // `commandName` lets subclasses resolve on PATH before their fields exist.
    this.executable = executable || (commandName ? which(commandName) : null);
  }

  abstract buildArgv(skillPath: string, artifactPath: string): string[];
  /** Arguments that affect scanner behavior, without run-specific paths. */
  abstract cacheArgv(): string[];
  abstract rulesFingerprint(packageDir: string): [string, number, string];
  abstract parse(raw: Uint8Array, exitCode: number | null, opts?: ParseOptions): EngineResult;

  describeDepth(): Dict {
    return { ...this.depth };
  }

  async probe(): Promise<EngineProbe> {
    if (this.probeCache) return this.probeCache;
    if (!this.executable) {
      this.probeCache = makeProbe({
        engine: this.engine,
        display_name: this.display_name,
        executable: null,
        installed: false,
        error: `${this.command_name} not found on PATH`,
        depth: { ...this.depth },
      });
      return this.probeCache;
    }
    try {
      const proc = await runProcess([this.executable, "--version"], { timeout: 15 });
      const text = `${Buffer.from(proc.stdout).toString("utf8")}\n${stderrText(proc)}`.trim();
      const version = proc.exit_code === 0 ? versionToken(text) : "UNKNOWN";
      const pkg = findPackageDir(this.executable, this.package_name);
      let fingerprint = "UNKNOWN";
      let error = "";
      if (pkg === null) {
        error = `package directory for ${this.package_name} not found`;
      } else {
        [fingerprint, , error] = this.rulesFingerprint(pkg);
      }
      if (version === "UNKNOWN" && proc.error) error = (error ? `${error}; ` : "") + proc.error;
      this.probeCache = makeProbe({
        engine: this.engine,
        display_name: this.display_name,
        executable: resolved(this.executable),
        installed: true,
        version,
        rules_fingerprint: fingerprint,
        error,
        package_dir: pkg ?? "",
        depth: { ...this.depth },
      });
    } catch (error) {
      this.probeCache = makeProbe({
        engine: this.engine,
        display_name: this.display_name,
        executable: this.executable,
        installed: false,
        error: (error as Error).message,
        depth: { ...this.depth },
      });
    }
    return this.probeCache;
  }
}

export class CiscoAdapter extends EngineAdapter {
  readonly engine = "cisco";
  readonly display_name = "Cisco Skill Scanner";
  readonly package_name = "skill_scanner";
  readonly command_name = "skill-scanner";
  readonly depth: Dict = {
    behavioral: true,
    static: true,
    llm: false,
    virustotal: false,
    ai_defense: false,
    osv: false,
    gate_flags: false,
  };

  constructor(executable: string | null = null) {
    super(executable, "skill-scanner");
  }

  buildArgv(skillPath: string, artifactPath: string): string[] {
    if (!this.executable) throw new Error("skill-scanner is not installed");
    return [
      this.executable,
      "scan",
      skillPath,
      "--use-behavioral",
      "--format",
      "json",
      "--output",
      artifactPath,
      "--compact",
    ];
  }

  cacheArgv(): string[] {
    return [this.command_name, "scan", "--use-behavioral", "--format", "json", "--compact"];
  }

  rulesFingerprint(packageDir: string): [string, number, string] {
    return hashFiles(packageDir, [
      "data/*_policy.yaml",
      "data/packs/**/*.yaml",
      "data/packs/**/*.yml",
      "data/packs/**/*.yar",
      "data/taxonomy/**/*",
    ]);
  }

  parse(raw: Uint8Array, exitCode: number | null, opts: ParseOptions = {}): EngineResult {
    return parseCisco(raw, exitCode, opts);
  }
}

export class NvidiaAdapter extends EngineAdapter {
  readonly engine = "nvidia";
  readonly display_name = "NVIDIA SkillSpector";
  readonly package_name = "skillspector";
  readonly command_name = "skillspector";
  readonly depth: Dict = {
    static: true,
    yara: true,
    llm: false,
    transitive: false,
    dependency_inspection: false,
    mcp_registry: false,
    gate_flags: false,
  };

  constructor(executable: string | null = null) {
    super(executable, "skillspector");
  }

  buildArgv(skillPath: string, artifactPath: string): string[] {
    if (!this.executable) throw new Error("skillspector is not installed");
    return [
      this.executable,
      "scan",
      skillPath,
      "--no-llm",
      "--format",
      "json",
      "--output",
      artifactPath,
    ];
  }

  cacheArgv(): string[] {
    return [this.command_name, "scan", "--no-llm", "--format", "json"];
  }

  rulesFingerprint(packageDir: string): [string, number, string] {
    return hashFiles(packageDir, [
      "yara_rules/**/*.yar",
      "yara_rules/**/*.yara",
      "yara_rules/**/*.b64",
      "nodes/analyzers/**/*.py",
      "scan_policy.py",
      "constants.py",
    ]);
  }

  parse(raw: Uint8Array, exitCode: number | null, opts: ParseOptions = {}): EngineResult {
    return parseNvidia(raw, exitCode, opts);
  }
}

export function defaultAdapters(only?: string[] | null): Record<string, EngineAdapter> {
  let adapters: Record<string, EngineAdapter> = {
    cisco: new CiscoAdapter(),
    nvidia: new NvidiaAdapter(),
  };
  if (only && only.length > 0) {
    const wanted = new Set(only);
    adapters = Object.fromEntries(Object.entries(adapters).filter(([key]) => wanted.has(key)));
  }
  return adapters;
}

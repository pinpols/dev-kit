/**
 * Source posture assessment and the impact of touching an asset.
 */

import { getInt, getList, getOpt, getStr } from "./models-coerce.ts";
import { SourceStatus, sourceStatusOf } from "./models-enums.ts";
import type { Dict } from "./models-primitives.ts";

export interface SourceAssessmentInit {
  status?: SourceStatus;
  reasons?: string[];
  advisories?: string[];
  owner_ok?: boolean | null;
  writable_by_others?: boolean;
  special_files?: number;
  symlinks?: number;
  executable_files?: number;
  hidden_files?: number;
  file_count?: number;
  total_bytes?: number;
  declared_name?: string;
  declared_version?: string;
  declared_license?: string;
  external_urls?: number;
  allowed_tools?: string;
  large_asset?: boolean;
  git_head?: string;
  git_remote?: boolean;
  signature?: string;
}

export class SourceAssessment {
  status: SourceStatus;
  reasons: string[];
  advisories: string[];
  owner_ok: boolean | null;
  writable_by_others: boolean;
  special_files: number;
  symlinks: number;
  executable_files: number;
  hidden_files: number;
  file_count: number;
  total_bytes: number;
  declared_name: string;
  declared_version: string;
  declared_license: string;
  external_urls: number;
  allowed_tools: string;
  large_asset: boolean;
  git_head: string;
  git_remote: boolean;
  signature: string;

  constructor(init: SourceAssessmentInit = {}) {
    this.status = init.status ?? SourceStatus.UNKNOWN;
    this.reasons = init.reasons ?? [];
    this.advisories = init.advisories ?? [];
    this.owner_ok = init.owner_ok ?? null;
    this.writable_by_others = init.writable_by_others ?? false;
    this.special_files = init.special_files ?? 0;
    this.symlinks = init.symlinks ?? 0;
    this.executable_files = init.executable_files ?? 0;
    this.hidden_files = init.hidden_files ?? 0;
    this.file_count = init.file_count ?? 0;
    this.total_bytes = init.total_bytes ?? 0;
    this.declared_name = init.declared_name ?? "";
    this.declared_version = init.declared_version ?? "";
    this.declared_license = init.declared_license ?? "";
    this.external_urls = init.external_urls ?? 0;
    this.allowed_tools = init.allowed_tools ?? "";
    this.large_asset = init.large_asset ?? false;
    this.git_head = init.git_head ?? "";
    this.git_remote = init.git_remote ?? false;
    this.signature = init.signature ?? "UNSIGNED_UNVERIFIED";
  }

  toDict(): Dict {
    return {
      status: this.status,
      reasons: this.reasons,
      advisories: this.advisories,
      owner_ok: this.owner_ok,
      writable_by_others: this.writable_by_others,
      special_files: this.special_files,
      symlinks: this.symlinks,
      executable_files: this.executable_files,
      hidden_files: this.hidden_files,
      file_count: this.file_count,
      total_bytes: this.total_bytes,
      declared_name: this.declared_name,
      declared_version: this.declared_version,
      declared_license: this.declared_license,
      external_urls: this.external_urls,
      allowed_tools: this.allowed_tools,
      large_asset: this.large_asset,
      git_head: this.git_head,
      git_remote: this.git_remote,
      signature: this.signature,
    };
  }

  static fromDict(data: Dict): SourceAssessment {
    return new SourceAssessment({
      status: sourceStatusOf(data.status ?? "UNKNOWN"),
      reasons: getList<string>(data, "reasons"),
      advisories: getList<string>(data, "advisories"),
      owner_ok: getOpt<boolean>(data, "owner_ok"),
      writable_by_others: Boolean(data.writable_by_others),
      special_files: getInt(data, "special_files"),
      symlinks: getInt(data, "symlinks"),
      executable_files: getInt(data, "executable_files"),
      hidden_files: getInt(data, "hidden_files"),
      file_count: getInt(data, "file_count"),
      total_bytes: getInt(data, "total_bytes"),
      declared_name: getStr(data, "declared_name", ""),
      declared_version: getStr(data, "declared_version", ""),
      declared_license: getStr(data, "declared_license", ""),
      external_urls: getInt(data, "external_urls"),
      allowed_tools: getStr(data, "allowed_tools", ""),
      large_asset: Boolean(data.large_asset),
      git_head: getStr(data, "git_head", ""),
      git_remote: Boolean(data.git_remote),
      signature: getStr(data, "signature", "UNSIGNED_UNVERIFIED"),
    });
  }
}

export interface ImpactAssessmentInit {
  impacted_agents?: string[];
  aliases?: string[];
  categories?: string[];
  shared?: boolean;
  notes?: string[];
}

export class ImpactAssessment {
  impacted_agents: string[];
  aliases: string[];
  categories: string[];
  shared: boolean;
  notes: string[];

  constructor(init: ImpactAssessmentInit = {}) {
    this.impacted_agents = init.impacted_agents ?? [];
    this.aliases = init.aliases ?? [];
    this.categories = init.categories ?? [];
    this.shared = init.shared ?? false;
    this.notes = init.notes ?? [];
  }

  toDict(): Dict {
    return {
      impacted_agents: this.impacted_agents,
      aliases: this.aliases,
      categories: this.categories,
      shared: this.shared,
      notes: this.notes,
    };
  }

  static fromDict(data: Dict): ImpactAssessment {
    return new ImpactAssessment({
      impacted_agents: getList<string>(data, "impacted_agents"),
      aliases: getList<string>(data, "aliases"),
      categories: getList<string>(data, "categories"),
      shared: Boolean(data.shared),
      notes: getList<string>(data, "notes"),
    });
  }
}

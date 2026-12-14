/**
 * Inventory-only run assembly. Kept separate from scan execution so the
 * "no engine, no verdict" path is visible without reading the worker pipeline.
 */

import type { ScanOptions } from "./audit.ts";
import { DEVKIT_VERSION } from "./cache.ts";
import type { EngineProbe } from "./engines.ts";
import { assessImpact } from "./impact.ts";
import type { Asset } from "./inventory.ts";
import type { SourceAssessment } from "./models.ts";
import { AuditRun, SkillAudit } from "./models.ts";

export interface InventoryRunInput {
  options: ScanOptions;
  id: string;
  started: string;
  finishedAt: string;
  scope: string;
  assets: Asset[];
  sourceAssessments: Map<string, SourceAssessment>;
  coverageDicts: Array<Record<string, any>>;
  engineVersions: Record<string, string>;
  rulesFingerprints: Record<string, string>;
  probes: Record<string, EngineProbe>;
}

export function buildInventoryRun(input: InventoryRunInput): AuditRun {
  const skills = input.assets.map(
    (asset) =>
      new SkillAudit({
        asset_id: asset.asset_id,
        name: asset.name,
        path: asset.canonical_path,
        content_hash: asset.content_hash,
        agents: asset.agents,
        aliases: asset.aliases,
        categories: asset.categories,
        copies: asset.copies,
        source: input.sourceAssessments.get(asset.asset_id)!,
        impact: assessImpact(asset),
        engines: {},
      }),
  );

  return new AuditRun({
    run_id: input.id,
    started_at: input.started,
    finished_at: input.finishedAt,
    scope: input.scope,
    skills,
    engine_versions: input.engineVersions,
    rules_fingerprints: input.rulesFingerprints,
    cache_enabled: false,
    inventory_only: true,
    coverage: input.coverageDicts,
    engine_probes: Object.fromEntries(
      Object.entries(input.probes).map(([name, probe]) => [
        name,
        {
          installed: probe.installed,
          version: probe.version,
          executable: probe.executable,
          rules_fingerprint: probe.rules_fingerprint,
          error: probe.error,
        },
      ]),
    ),
    options: {
      jobs: input.options.jobs,
      timeout: input.options.timeout,
      full: input.options.full,
      inventory_only: true,
      devkit_version: DEVKIT_VERSION,
    },
  });
}

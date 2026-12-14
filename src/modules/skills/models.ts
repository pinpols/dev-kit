/**
 * Normalized audit model shared by parsers, storage, reports and CLI.
 * Port of devkit/modules/skills/models.py. Serialized names stay snake_case.
 *
 * Design rules:
 * - task status, completeness, risk level and human review are independent axes;
 * - INFO is advisory, never a risk count;
 * - an engine summary never silently overrides per-finding evidence;
 * - "malicious" is never inferred automatically.
 */

export * from "./models-audit.ts";
export * from "./models-coerce.ts";
export * from "./models-engine.ts";
export * from "./models-enums.ts";
export * from "./models-finding.ts";
export type { Dict, Json } from "./models-primitives.ts";
export {
  maxSeverity,
  PY_WS,
  pyRepr,
  pySplit,
  pyStr,
  pyStrip,
  pyTruthy,
  RISK_ORDER,
  SEVERITY_ORDER,
  severityFrom,
} from "./models-primitives.ts";
export * from "./models-source.ts";

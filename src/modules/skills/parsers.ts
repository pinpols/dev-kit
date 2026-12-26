/**
 * Dedicated parsers for the two supported scanners (port of parsers.py).
 *
 * Each parser reads bytes plus the real exit code. It never invents findings,
 * never maps an unknown severity to NONE, and keeps parse errors auditable.
 */
export { parseCisco } from "./parser-cisco.ts";
export { parseNvidia } from "./parser-nvidia.ts";
export { cleanText, type ParseOptions } from "./parsers-common.ts";

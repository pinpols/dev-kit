/**
 * Python value coercion used by every `fromDict` round-trip.
 *
 * Kept in one auditable place: `data.get(key) or default`, `str()`, `int()`
 * and `dict()` behave differently from their JS counterparts.
 */
import type { Dict } from "./models-primitives.ts";
import { pyStr } from "./models-primitives.ts";

/** Python repr() of a str. */
export function getStr(data: Dict, key: string, fallback: string): string {
  return pyStr(Object.hasOwn(data, key) ? data[key] : fallback);
}

/** Python `int(data.get(key) or 0)`. */
export function getInt(data: Dict, key: string): number {
  const value = data[key];
  if (!value) return 0;
  return Math.trunc(Number(value));
}

/** Python `list(data.get(key) or [])`. */
export function getList<T = unknown>(data: Dict, key: string): T[] {
  const value = data[key];
  return value ? ([...(value as Iterable<T>)] as T[]) : [];
}

/** Python `dict(data.get(key) or {})`. */
export function getDict(data: Dict, key: string): Dict {
  const value = data[key];
  return value ? { ...(value as Dict) } : {};
}

/** data.get(key) with None for missing. */
export function getOpt<T>(data: Dict, key: string): T | null {
  const value = data[key];
  return value === undefined ? null : (value as T);
}

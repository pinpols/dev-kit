const p2 = (n: number) => String(n).padStart(2, "0");

function offset(d: Date): string {
  const m = -d.getTimezoneOffset();
  const sign = m < 0 ? "-" : "+";
  const a = Math.abs(m);
  return `${sign}${p2(Math.trunc(a / 60))}:${p2(a % 60)}`;
}

/** Python datetime.now().astimezone().isoformat(): local time with offset. */
export function isoLocal(d = new Date()): string {
  const ms = d.getMilliseconds();
  const frac = ms ? `.${String(ms).padStart(3, "0")}000` : "";
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}${frac}${offset(d)}`;
}

/** Python datetime.now(UTC).isoformat(). */
export function isoUtc(d = new Date()): string {
  const ms = d.getUTCMilliseconds();
  const frac = ms ? `.${String(ms).padStart(3, "0")}000` : "";
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}T${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}${frac}+00:00`;
}

/** strftime("%Y%m%d-%H%M%S") in local time. */
export function stampLocal(d = new Date()): string {
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
}

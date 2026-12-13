import { statfsSync } from "node:fs";
import { homedir, machine, release, type } from "node:os";
import type { Check } from "../../core/status.ts";

/** 显示系统架构及 HOME 所在磁盘可用空间。 */
export function machineInfo(): Check[] {
  const sysname = type();
  const fs = statfsSync(homedir());
  const free = Number(fs.bavail) * Number(fs.bsize);
  const total = Number(fs.blocks) * Number(fs.bsize);
  return [
    {
      name: "OS",
      status: sysname === "Darwin" ? "OK" : "SKIP",
      detail: `${sysname} ${release()} ${machine()}`,
    },
    {
      name: "disk",
      status: free < total / 10 ? "WARN" : "OK",
      detail: `${Math.floor(free / 1024 ** 2)} MiB free`,
    },
  ];
}

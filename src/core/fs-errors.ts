/**
 * User-friendly POSIX filesystem error mapper (borrowed from Gemini CLI's
 * `packages/core/src/utils/fsErrorMessages.ts` @ 1ae374f).
 */
const MESSAGES: Readonly<Record<string, (p?: string) => string>> = {
  EACCES: (p) => `${p ? `无权访问 ${p}` : "权限不足"}，请检查文件或目录权限`,
  EPERM: (p) => `${p ? `操作被系统拒绝: ${p}` : "操作不被允许"}，请检查权限或只读保护`,
  ENOENT: (p) => `${p ? `路径不存在: ${p}` : "文件或目录不存在"}`,
  EEXIST: (p) => `${p ? `目标已存在，拒绝覆盖: ${p}` : "目标文件已存在"}`,
  EISDIR: (p) => `${p ? `目标是目录而非文件: ${p}` : "目标是目录而非文件"}`,
  ENOTDIR: (p) => `${p ? `父路径不是目录: ${p}` : "路径前缀不是目录"}`,
  ENOSPC: () => "磁盘空间不足，请先清理空间后重试",
  EROFS: () => "目标位于只读文件系统，无法写入",
  EBUSY: (p) => `${p ? `资源正被占用: ${p}` : "文件或资源正被其他进程占用"}`,
  EXDEV: (p) => `${p ? `跨文件系统移动受限: ${p}` : "源与目标不在同一文件系统"}`,
  EMFILE: () => "进程打开文件句柄过多，请稍后重试",
  ENFILE: () => "系统打开文件句柄达到上限，请关闭部分应用后重试",
};

export function formatFsError(err: unknown, path?: string): string {
  const code =
    typeof err === "object" && err !== null && "code" in err
      ? String((err as { code?: unknown }).code ?? "")
      : "";
  const generator = MESSAGES[code];
  if (generator) return generator(path);
  const msg = err instanceof Error ? err.message : String(err);
  return path ? `${path}: ${msg}` : msg;
}

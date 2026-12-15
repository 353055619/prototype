import type { Cell } from "./types.ts";

/** 单元格的单行文字。界面展示与给 Agent 的文本共用。 */
export function cellText(c: Cell | undefined): string {
  if (!c) return "";
  switch (c.k) {
    case "null":
      return "NULL";
    case "num":
      return String(c.v);
    case "str":
      return c.truncated ? `${c.v}…` : c.v;
    case "bool":
      return c.v ? "true" : "false";
    case "dt":
      return c.v;
    case "bin":
      return `<${c.size} 字节二进制>`;
    case "obj":
      return c.truncated ? `${c.v}…` : c.v;
    default:
      return "";
  }
}

/** 单元格是否为 NULL */
export function isNullCell(c: Cell | undefined): boolean {
  return c?.k === "null";
}

const NULLISH = "—";

export function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return NULLISH;
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB", "PB"];
  let v = n;
  let i = -1;
  do {
    v /= 1024;
    i++;
  } while (v >= 1024 && i < units.length - 1);
  return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[i]}`;
}

export function formatCount(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return NULLISH;
  return n.toLocaleString("en-US");
}

/** 精简的大数：12,345 → "1.23 万" 风格，用于指标卡 */
export function formatCompact(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return NULLISH;
  if (Math.abs(n) < 10_000) return formatCount(n);
  if (Math.abs(n) < 1e8) return `${(n / 1e4).toFixed(n % 1e4 === 0 ? 0 : 1)} 万`;
  return `${(n / 1e8).toFixed(1)} 亿`;
}

/** 路径太长时只留结尾：文件名在后面，比开头有用。完整路径另放在 title 里 */
export function tailPath(path: string, max = 44): string {
  return path.length <= max ? path : `…${path.slice(-max)}`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} 毫秒`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} 秒`;
  return `${Math.round(ms / 60_000)} 分钟`;
}

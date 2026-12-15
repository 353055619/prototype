import type { Cell } from "../shared/types.ts";
import { UserError } from "./errors.ts";

/** 网格里单个文本单元格最多带回的字符数 */
const MAX_CELL_CHARS = 400;
/** 二进制单元格最多带回的字节数 */
const MAX_BIN_BYTES = 48;

export type EncodeMode = "display" | "key";

function clip(text: string): { v: string; truncated?: boolean } {
  if (text.length <= MAX_CELL_CHARS) return { v: text };
  let v = text.slice(0, MAX_CELL_CHARS);
  // 不要把代理对切成两半
  const last = v.charCodeAt(v.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) v = v.slice(0, -1);
  return { v, truncated: true };
}

function stringify(v: object): string {
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}

/** 把驱动返回的值转成可传输的单元格。key 模式不截断，保证能原样还原成 WHERE 条件。 */
export function encodeCell(value: unknown, mode: EncodeMode = "display"): Cell {
  const long = mode === "display";
  if (value === null || value === undefined) return { k: "null" };
  if (typeof value === "bigint") {
    const safe = value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER);
    return { k: "num", v: safe ? Number(value) : value.toString() };
  }
  if (typeof value === "number") {
    // NaN、Infinity 没法当数字传回，按文字处理
    return Number.isFinite(value) ? { k: "num", v: value } : { k: "str", v: String(value) };
  }
  if (typeof value === "boolean") return { k: "bool", v: value };
  if (typeof value === "string") {
    const c = long ? clip(value) : { v: value };
    return c.truncated ? { k: "str", v: c.v, truncated: true } : { k: "str", v: c.v };
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? { k: "null" } : { k: "dt", v: value.toISOString() };
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    const bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    const head = long ? bytes.subarray(0, MAX_BIN_BYTES) : bytes;
    return { k: "bin", v: head.toString("base64"), size: bytes.length };
  }
  const text = stringify(value as object);
  const c = long ? clip(text) : { v: text };
  return c.truncated ? { k: "obj", v: c.v, truncated: true } : { k: "obj", v: c.v };
}

/** 还原成可以直接绑定的参数值。dialect 决定日期怎么传。 */
export function decodeCell(cell: Cell, dialect: string): unknown {
  switch (cell.k) {
    case "null":
      return null;
    case "num":
      return typeof cell.v === "string" ? cell.v : cell.v;
    case "str":
      return cell.v;
    case "bool":
      return cell.v;
    case "dt":
      return dialect === "postgres" ? new Date(cell.v) : cell.v;
    case "bin":
      return Buffer.from(cell.v, "base64");
    case "obj":
      return cell.v;
    default:
      throw new UserError("bad_cell", "单元格数据格式无法识别。");
  }
}

/** 界面传来的定位键必须完整；被截断的值不能用来定位一行。 */
export function assertIntact(cell: Cell, column: string): void {
  if ((cell.k === "str" || cell.k === "obj") && cell.truncated) {
    throw new UserError("key_truncated", `字段「${column}」的值太长，无法用来定位这一行。`);
  }
}

/** 行数组 → 以列名为键的对象。重名列依次加序号。 */
export function zipRow(columns: string[], values: unknown[], mode: EncodeMode = "display"): Record<string, Cell> {
  const out: Record<string, Cell> = {};
  const seen = new Map<string, number>();
  for (let i = 0; i < columns.length; i++) {
    let name = columns[i] || `col_${i + 1}`;
    const n = seen.get(name) ?? 0;
    if (n > 0) name = `${name}_${n + 1}`;
    seen.set(columns[i] ?? "", n + 1);
    out[name] = encodeCell(values[i], mode);
  }
  return out;
}

import type { ChartGranularity, ColumnDef, DbType, GenericType } from "../shared/types.ts";
import { fail } from "./errors.ts";

export type TypeClass = "integer" | "decimal" | "text" | "boolean" | "date" | "json" | "binary" | "other";

export interface Dialect {
  readonly type: DbType;
  quote(name: string): string;
  /** 第 index 个参数的占位符（从 0 开始） */
  ph(index: number): string;
  castText(expr: string): string;
  like(): "LIKE" | "ILIKE";
  dateLabel(expr: string, g: ChartGranularity): string;
  ddlType(c: ColumnDef): string;
  classOf(type: string): TypeClass;
  /** 自增主键：列定义，以及需要单独写在表级的约束（没有则为 null） */
  autoIncrement(column: string): { column: string; tableConstraint: string | null };
  nowDefault(): string;
  uuidDefault(): string | null;
}

const IDENT = /^[\p{L}_][\p{L}\p{N}_$]{0,62}$/u;

/** 校验用户起的名字（新建的表、列、库）。已有的名字走 quote，不经过这里。 */
export function assertIdentifier(name: unknown, label: string): string {
  const s = String(name ?? "").trim();
  if (!s) fail("bad_ident", `${label}不能为空。`);
  if (s.length > 63) fail("bad_ident", `${label}最多 63 个字符。`);
  if (!IDENT.test(s)) fail("bad_ident", `${label}只能包含文字、数字和下划线，且不能以数字开头。`);
  return s;
}

/** 字符串字面量。MySQL 默认把反斜杠当转义符，所以多转一层。 */
export function stringLiteral(d: Dialect, text: string): string {
  const body = d.type === "mysql" ? text.replace(/\\/g, "\\\\").replace(/'/g, "''") : text.replace(/'/g, "''");
  return `'${body}'`;
}

function baseType(type: string): string {
  return type.trim().toLowerCase().replace(/\(.*\)/, "").replace(/\s+unsigned\b/, "").replace(/\s+/g, " ").trim();
}

const dec = (p: number, s: number | null, native: string) => (s === null ? `${native}(${p})` : `${native}(${p},${s})`);
const varcharLen = (n: number | null) => (n === null || n < 1 ? 255 : Math.min(Math.trunc(n), 4000));

const sqlite: Dialect = {
  type: "sqlite",
  quote: (n) => `"${String(n).split('"').join('""')}"`,
  ph: () => "?",
  castText: (e) => `CAST(${e} AS TEXT)`,
  like: () => "LIKE",
  dateLabel: (e, g) => (g === "day" ? `date(${e})` : g === "month" ? `strftime('%Y-%m', ${e})` : `strftime('%Y', ${e})`),
  ddlType: (c) => {
    switch (c.type) {
      case "integer":
      case "bigint":
      case "smallint":
      case "boolean":
        return "INTEGER";
      case "real":
        return "REAL";
      // 用 JSON 作类型名而不是 TEXT：SQLite 接受任意类型名，这样读回来还能认出它是 JSON 并校验输入
      case "json":
        return "JSON";
      case "decimal":
        return c.precision === null ? "NUMERIC" : dec(c.precision, c.scale, "NUMERIC");
      case "blob":
        return "BLOB";
      default:
        return "TEXT";
    }
  },
  classOf: (t) => {
    const s = t.toLowerCase();
    if (!s) return "other";
    if (/^bool/.test(s)) return "boolean";
    if (s === "json") return "json";
    if (/date|time/.test(s)) return "date";
    if (s.includes("int")) return "integer";
    if (s.includes("char") || s.includes("clob") || s.includes("text")) return "text";
    if (s.includes("blob")) return "binary";
    if (/real|floa|doub|num|dec/.test(s)) return "decimal";
    return "text";
  },
  autoIncrement: (column) => ({ column: `${column} INTEGER PRIMARY KEY AUTOINCREMENT`, tableConstraint: null }),
  nowDefault: () => "CURRENT_TIMESTAMP",
  uuidDefault: () => null,
};

const PG_INTEGERS = new Set(["smallint", "integer", "bigint"]);
const PG_DECIMALS = new Set(["real", "double precision", "numeric", "money"]);
const PG_TEXTS = new Set(["text", "varchar", "char", "name", "uuid", "citext", "inet", "bit"]);

const postgres: Dialect = {
  type: "postgres",
  quote: (n) => `"${String(n).split('"').join('""')}"`,
  ph: (i) => `$${i + 1}`,
  castText: (e) => `CAST(${e} AS TEXT)`,
  like: () => "ILIKE",
  dateLabel: (e, g) =>
    g === "day"
      ? `to_char(date_trunc('day', ${e}), 'YYYY-MM-DD')`
      : g === "month"
        ? `to_char(date_trunc('month', ${e}), 'YYYY-MM')`
        : `to_char(date_trunc('year', ${e}), 'YYYY')`,
  ddlType: (c) => {
    switch (c.type) {
      case "integer":
        return "integer";
      case "bigint":
        return "bigint";
      case "smallint":
        return "smallint";
      case "real":
        return "double precision";
      case "decimal":
        return c.precision === null ? "numeric" : dec(c.precision, c.scale, "numeric");
      case "varchar":
        return `character varying(${varcharLen(c.length)})`;
      case "boolean":
        return "boolean";
      case "date":
        return "date";
      case "datetime":
        return "timestamp";
      case "timestamp":
        return "timestamptz";
      case "time":
        return "time";
      case "json":
        return "jsonb";
      case "blob":
        return "bytea";
      case "uuid":
        return "uuid";
      default:
        return "text";
    }
  },
  classOf: (t) => {
    const s = t.toLowerCase();
    if (s.endsWith("[]")) return "json";
    const b = baseType(s);
    if (b === "boolean") return "boolean";
    if (b === "date" || b.startsWith("timestamp")) return "date";
    if (b === "json" || b === "jsonb" || b === "xml") return "json";
    if (b === "bytea") return "binary";
    if (PG_INTEGERS.has(b)) return "integer";
    if (PG_DECIMALS.has(b)) return "decimal";
    if (PG_TEXTS.has(b) || b.startsWith("character")) return "text";
    return "other";
  },
  autoIncrement: (column) => ({
    column: `${column} integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`,
    tableConstraint: null,
  }),
  nowDefault: () => "now()",
  uuidDefault: () => "gen_random_uuid()",
};

const MY_INTEGERS = new Set(["tinyint", "smallint", "mediumint", "int", "integer", "bigint", "year", "bit"]);
const MY_DECIMALS = new Set(["decimal", "numeric", "float", "double"]);
const MY_TEXTS = new Set(["char", "varchar", "text", "tinytext", "mediumtext", "longtext", "enum", "set"]);
const MY_BINARY = new Set(["binary", "varbinary", "blob", "tinyblob", "mediumblob", "longblob"]);

const mysql: Dialect = {
  type: "mysql",
  quote: (n) => "`" + String(n).split("`").join("``") + "`",
  ph: () => "?",
  castText: (e) => `CAST(${e} AS CHAR)`,
  like: () => "LIKE",
  dateLabel: (e, g) =>
    g === "day" ? `DATE_FORMAT(${e}, '%Y-%m-%d')` : g === "month" ? `DATE_FORMAT(${e}, '%Y-%m')` : `DATE_FORMAT(${e}, '%Y')`,
  ddlType: (c) => {
    switch (c.type) {
      case "integer":
        return "INT";
      case "bigint":
        return "BIGINT";
      case "smallint":
        return "SMALLINT";
      case "real":
        return "DOUBLE";
      case "decimal":
        return c.precision === null ? "DECIMAL(10,2)" : dec(c.precision, c.scale, "DECIMAL");
      case "varchar":
        return `VARCHAR(${varcharLen(c.length)})`;
      case "boolean":
        return "TINYINT(1)";
      case "date":
        return "DATE";
      case "datetime":
        return "DATETIME";
      case "timestamp":
        return "TIMESTAMP";
      case "time":
        return "TIME";
      case "json":
        return "JSON";
      case "blob":
        return "BLOB";
      case "uuid":
        return "CHAR(36)";
      default:
        return "TEXT";
    }
  },
  classOf: (t) => {
    const s = t.toLowerCase();
    if (s.replace(/\s/g, "") === "tinyint(1)") return "boolean";
    const b = baseType(s);
    if (b === "boolean") return "boolean";
    if (b === "date" || b === "datetime" || b.startsWith("timestamp")) return "date";
    if (b === "json") return "json";
    if (MY_BINARY.has(b)) return "binary";
    if (MY_INTEGERS.has(b)) return "integer";
    if (MY_DECIMALS.has(b)) return "decimal";
    if (MY_TEXTS.has(b)) return "text";
    return "other";
  },
  autoIncrement: (column) => ({
    column: `${column} INT NOT NULL AUTO_INCREMENT`,
    tableConstraint: `PRIMARY KEY (${column})`,
  }),
  nowDefault: () => "CURRENT_TIMESTAMP",
  uuidDefault: () => "(UUID())",
};

const DIALECTS: Record<DbType, Dialect> = { sqlite, postgres, mysql };

export function dialectOf(type: DbType): Dialect {
  const d = DIALECTS[type];
  if (!d) fail("bad_type", "不支持的数据库类型。");
  return d;
}

export function isNumericClass(c: TypeClass): boolean {
  return c === "integer" || c === "decimal";
}

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** 字面量默认值 → DDL 片段（带前导空格，没有默认值时为空串）。 */
export function renderDefault(d: Dialect, type: string, c: ColumnDef): string {
  if (c.defaultKind === "none") return "";
  if (c.defaultKind === "now") return ` DEFAULT ${d.nowDefault()}`;
  if (c.defaultKind === "uuid") {
    const uuid = d.uuidDefault();
    return uuid ? ` DEFAULT ${uuid}` : "";
  }
  const text = (c.defaultText ?? "").trim();
  if (!text) return "";
  const cls = d.classOf(type);
  let literal: string;
  if (cls === "boolean") {
    if (!/^(true|false|0|1)$/i.test(text)) fail("invalid", "布尔字段的默认值只能填 true 或 false。");
    literal = /^(true|1)$/i.test(text) ? "TRUE" : "FALSE";
  } else if (cls === "integer" || cls === "decimal") {
    if (!NUMBER.test(text)) fail("invalid", `数字字段的默认值必须是数字，收到的是「${text}」。`);
    literal = text;
  } else {
    literal = stringLiteral(d, text);
  }
  // MySQL 8 只允许给 TEXT、JSON 这类字段设"表达式形式"的默认值，字面量也得加括号
  return ` DEFAULT ${d.type === "mysql" ? `(${literal})` : literal}`;
}

/** 按字段类型把界面传来的文本解析成绑定值。 */
export function parseInput(d: Dialect, columnType: string, text: string): unknown {
  const cls = d.classOf(columnType);
  const t = text.trim();
  if (cls === "integer" || cls === "decimal") {
    // SQLite 里布尔就是整数列，用户填 true / false 也照收
    if (cls === "integer" && /^true$/i.test(t)) return 1;
    if (cls === "integer" && /^false$/i.test(t)) return 0;
    if (!NUMBER.test(t)) fail("invalid", `这个字段要填数字，收到的是「${t}」。`);
    const asNumber = Number(t);
    return cls === "decimal" || !Number.isSafeInteger(asNumber) ? t : asNumber;
  }
  if (cls === "boolean") {
    if (/^(true|t|1|yes)$/i.test(t)) return true;
    if (/^(false|f|0|no)$/i.test(t)) return false;
    fail("invalid", `这个字段要填 true 或 false，收到的是「${t}」。`);
  }
  if (cls === "json") {
    try {
      JSON.parse(t);
    } catch {
      fail("invalid", "这个字段要填合法的 JSON。");
    }
    return t;
  }
  if (cls === "binary") {
    if (t.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(t)) {
      fail("invalid", "二进制字段要填 base64 编码的文本。");
    }
    return Buffer.from(t, "base64");
  }
  return t;
}

/** 逐段拼 SQL：标识符一律经 quote，值一律走参数绑定。 */
export class Sql {
  private readonly parts: string[] = [];
  readonly params: unknown[] = [];

  constructor(readonly d: Dialect) {}

  raw(fragment: string): this {
    this.parts.push(fragment);
    return this;
  }

  id(name: string): this {
    return this.raw(this.d.quote(name));
  }

  value(v: unknown): this {
    this.parts.push(this.d.ph(this.params.length));
    this.params.push(v);
    return this;
  }

  /** 依次绑定 values，返回 (?, ?, …) 片段 */
  tuple(values: unknown[]): this {
    const start = this.params.length;
    this.parts.push("(" + values.map((_, i) => this.d.ph(start + i)).join(", ") + ")");
    this.params.push(...values);
    return this;
  }

  /** 依次绑定 values，返回 ?, ?, ? （用于 SET 子句） */
  inline(values: unknown[]): this {
    const start = this.params.length;
    this.parts.push(values.map((_, i) => this.d.ph(start + i)).join(", "));
    this.params.push(...values);
    return this;
  }

  /** "a" = ?, "b" = ? */
  assignments(pairs: Array<readonly [string, unknown]>): this {
    const start = this.params.length;
    this.parts.push(pairs.map(([name], i) => `${this.d.quote(name)} = ${this.d.ph(start + i)}`).join(", "));
    this.params.push(...pairs.map(([, v]) => v));
    return this;
  }

  get text(): string {
    return this.parts.join("");
  }
}

export const GENERIC_TYPES: Record<string, GenericType> = {
  integer: "integer",
  bigint: "bigint",
  smallint: "smallint",
  real: "real",
  decimal: "decimal",
  text: "text",
  varchar: "varchar",
  boolean: "boolean",
  date: "date",
  datetime: "datetime",
  timestamp: "timestamp",
  time: "time",
  json: "json",
  blob: "blob",
  uuid: "uuid",
};

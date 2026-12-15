export type DbType = "sqlite" | "postgres" | "mysql";

export const DB_TYPES: DbType[] = ["sqlite", "postgres", "mysql"];

/** 数据库软件自带的库，不能删 */
export const SYSTEM_DATABASES: Partial<Record<DbType, string[]>> = {
  postgres: ["postgres", "template0", "template1"],
  mysql: ["mysql", "information_schema", "performance_schema", "sys"],
};

export const PLUGIN_NAME = "db-console";
export const PLUGIN_VERSION = "0.1.0";
export const SURFACE_ID = "db-console";
export const PANEL_URI = "ui://db-console/panel.html";

/** 连接配置。密码不在这里，只在系统钥匙串里。 */
export interface ConnectionRecord {
  id: string;
  name: string;
  type: DbType;
  /** SQLite 文件绝对路径 */
  path: string | null;
  host: string | null;
  port: number | null;
  user: string | null;
  database: string | null;
  /** PostgreSQL / MySQL：是否用 TLS 连接（不校验证书） */
  ssl: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectionView extends ConnectionRecord {
  hasPassword: boolean;
}

/**
 * 单元格在两端之间的传输形态：可 JSON 序列化，且能原样还原成绑定参数。
 * 界面只负责展示；解析用户输入、还原主键值都在服务端。
 */
export type Cell =
  | { k: "null" }
  /** 整数超出 JS 安全范围时 v 为字符串 */
  | { k: "num"; v: number | string }
  | { k: "str"; v: string; truncated?: boolean }
  | { k: "bool"; v: boolean }
  /** ISO-8601 */
  | { k: "dt"; v: string }
  /** 二进制：只带前若干字节的 base64 */
  | { k: "bin"; v: string; size: number }
  /** 数组、JSON 等 */
  | { k: "obj"; v: string; truncated?: boolean };

export type TableKind = "table" | "view";

export interface TableInfo {
  schema: string;
  name: string;
  kind: TableKind;
  rows: number | null;
  /** false 表示行数是数据库给出的估算值 */
  rowsExact: boolean;
  sizeBytes: number | null;
  /** 表注释，没有则为 null */
  comment: string | null;
}

export interface Overview {
  database: string;
  schema: string;
  version: string | null;
  databaseSizeBytes: number | null;
  tableCount: number;
  viewCount: number;
  totalRows: number | null;
  rowsExact: boolean;
  tables: TableInfo[];
}

export interface ColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  default: string | null;
  primaryKey: boolean;
  autoIncrement: boolean;
}

export interface ForeignKeyInfo {
  name: string;
  column: string;
  refSchema: string;
  refTable: string;
  refColumn: string;
}

/** 带着引用方表名的外键：table 是定义这个外键的那张表 */
export type OwnedKey = ForeignKeyInfo & { table: string };

/** 没有主键的表靠什么定位一行 */
export type RowAddress = "pk" | "rowid" | "ctid" | "none";

export interface TableDetail {
  schema: string;
  name: string;
  kind: TableKind;
  columns: ColumnInfo[];
  foreignKeys: ForeignKeyInfo[];
  /** 其它表指向本表的外键，带着引用方的表名 */
  incoming: OwnedKey[];
  primaryKey: string[];
  address: RowAddress;
  editable: boolean;
}

export interface PageRequest {
  page: number;
  pageSize: number;
  sort: string | null;
  dir: "asc" | "desc";
  filter: string | null;
}

export interface PageResult {
  columns: { name: string; type: string }[];
  rows: Record<string, Cell>[];
  /** 与 rows 一一对应；改行、删行时原样带回 */
  keys: Record<string, Cell>[];
  total: number;
  page: number;
  pageSize: number;
  address: RowAddress;
}

export type GenericType =
  | "integer"
  | "bigint"
  | "smallint"
  | "real"
  | "decimal"
  | "text"
  | "varchar"
  | "boolean"
  | "date"
  | "datetime"
  | "timestamp"
  | "time"
  | "json"
  | "blob"
  | "uuid";

export type DefaultKind = "none" | "value" | "now" | "uuid";

export interface ColumnDef {
  name: string;
  type: GenericType;
  length: number | null;
  precision: number | null;
  scale: number | null;
  nullable: boolean;
  primaryKey: boolean;
  /** 默认值只接受字面量或两种内置取值，不接收任意表达式 */
  defaultKind: DefaultKind;
  defaultText: string | null;
}

export interface CreateTableDef {
  table: string;
  columns: ColumnDef[];
  autoIncrementPk: boolean;
}

export type ChartAgg = "sum" | "avg" | "min" | "max";
export type ChartGranularity = "day" | "month" | "year";
export type ChartType = "bar" | "line" | "pie";

export interface ChartSpec {
  table: string;
  dimension: string;
  /** 省略 column 表示计数 */
  metric: { column: string | null; agg: ChartAgg };
  granularity: ChartGranularity | null;
  type: ChartType;
  limit: number;
}

export interface ChartPoint {
  label: string;
  value: number | null;
}

export interface ChartResult {
  points: ChartPoint[];
  truncated: boolean;
  others: number | null;
  sql: string;
}

export interface SchemaGraph {
  tables: { name: string; kind: TableKind; primaryKey: string[]; columnCount: number }[];
  /** 全部外键，table 是引用方，refTable 是被引用方 */
  foreignKeys: OwnedKey[];
}

export type Risk = "medium" | "high";

/** 面板发起、需要确认的动作。Agent 发起的写操作走 sql 这一种。 */
export type ApprovalAction =
  | { type: "sql"; sql: string }
  | { type: "dropTable"; table: string }
  | { type: "truncateTable"; table: string }
  | { type: "dropColumn"; table: string; column: string }
  | { type: "dropDatabase"; database: string };

export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired" | "failed";

export interface ApprovalView {
  token: string;
  connectionId: string;
  connectionName: string;
  database: string | null;
  origin: "agent" | "panel";
  title: string;
  risk: Risk;
  /** 将要执行（或已经执行）的语句，已去掉注释 */
  statements: string[];
  /** 对应的动作：执行完之后界面据此知道该刷新或退回哪里 */
  action: ApprovalAction;
  /** 需要手动输入才能确认的文字，例如要删的库名 */
  confirmText: string | null;
  createdAt: string;
  expiresAt: number;
  status: ApprovalStatus;
  /** status 为 approved 时的执行结果 */
  result: { affected: number; detail: string } | null;
  /** status 为 failed 时的失败原因 */
  error: string | null;
}

export interface StatementOutcome {
  affected: number;
  detail: string;
}

export type ToolErrorBody = { error: { code: string; message: string; detail?: string } };
